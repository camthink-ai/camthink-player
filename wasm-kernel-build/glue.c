/**
 * ct-player WASM decode-kernel glue layer (self-built, replacing the OEM binary).
 *
 * The exported ABI aligns strictly with the kernel-worker.js message protocol:
 *   FFMpegContextCreate(width, height, codetype)  codetype: 0=h264, 3=h265
 *   Decode(ch, ptr, size) / DecodeTimed(ch, ptr, size, pts90k)
 *                          ptr points to [optional 88B vendor header |] AnnexB AU;
 *                          on frame output, synchronously calls the JS global
 *                          thread_callback(yPtr, uPtr, vPtr, w, h, strideY, strideC, pts90k)
 *                          (AVFrame three-plane pointers + strides; plane data is valid only during the callback)
 *   FFMpegContextDestroy(ch)
 *   av_malloc / av_free (native libavutil symbols, used directly by the worker)
 *
 * Compatibility: if the input starts with the vendor magic (33 22 11 xx), the
 * 88-byte header is skipped, so kernel-worker.js works whether or not it
 * synthesizes the header.
 */

#include <libavcodec/avcodec.h>
#include <emscripten.h>
#include <stdint.h>

/* Frame-output callback: embedded JS forwarding to the worker global
 * (kernel-worker.js defines self.kernel_frame_out).
 * Naming caution: it must not share a name with the C-side EM_JS! The pthread
 * build (decoder-mt) emits EM_JS as a top-level function declaration attached
 * to the worker global — if the JS-side handler has the same name, that
 * declaration overwrites it with EM_JS itself, and the self.<name>(...) call
 * inside its body becomes self-recursion (RangeError stack overflow).
 * The ST build instead emits it as an anonymous method on the imports object,
 * which has no such problem — renamed uniformly so both variants stay compatible. */
EM_JS(void, thread_callback, (int yPtr, int uPtr, int vPtr, int width, int height,
                              int strideY, int strideC, double pts), {
  if (typeof self !== 'undefined' && self.kernel_frame_out) {
    self.kernel_frame_out(yPtr, uPtr, vPtr, width, height, strideY, strideC, pts);
  }
});

static AVCodecContext *g_ctx = NULL;
static AVFrame *g_frame = NULL;
static AVPacket *g_pkt = NULL;

/*
 * Multithreaded build (build.sh passes -DKERNEL_MT to link out decoder-mt):
 * FFmpeg slice threading — parallelizes over CTB rows within a single frame
 * and avoids the N-1 frame latency of frame threading. The thread count is
 * set via FFMpegSetThreads before Create (0 = single-threaded; handing that
 * case to the ST kernel is the better fit). The pthread pool comes from the
 * link-time PTHREAD_POOL_SIZE: FFmpeg spawns threads synchronously in
 * avcodec_open2, an undersized pool deadlocks, and the pool depth must be
 * ≥ the maximum thread count.
 */
#ifdef KERNEL_MT
static int g_threads = 0;

EMSCRIPTEN_KEEPALIVE
int FFMpegSetThreads(int n)
{
    g_threads = n < 0 ? 0 : n;
    return g_threads;
}
#endif

/* Hand the decoder's planes straight to JS. The frame buffers stay valid for
 * the duration of this synchronous callback (av_frame_unref happens after it
 * returns), letting the worker copy each plane row once straight into its
 * transfer buffer — no intermediate packed copy and no per-frame heap churn. */
static void output_frame(void)
{
    if (g_frame->format != AV_PIX_FMT_YUV420P ||
        g_frame->width <= 0 || g_frame->height <= 0) {
        return;
    }

    thread_callback((int)(intptr_t)g_frame->data[0],
                    (int)(intptr_t)g_frame->data[1],
                    (int)(intptr_t)g_frame->data[2],
                    g_frame->width, g_frame->height,
                    g_frame->linesize[0], g_frame->linesize[1],
                    g_frame->pts == AV_NOPTS_VALUE ? -1.0 : (double)g_frame->pts);
}

/* A packet may release several pictures. Always drain until EAGAIN/EOF. */
static int drain_decoder(void)
{
    for (;;) {
        int ret = avcodec_receive_frame(g_ctx, g_frame);
        if (ret == AVERROR(EAGAIN) || ret == AVERROR_EOF) {
            return 0;
        }
        if (ret < 0) {
            return ret;
        }
        output_frame();
        av_frame_unref(g_frame);
    }
}

EMSCRIPTEN_KEEPALIVE
int FFMpegContextCreate(int width, int height, int codetype)
{
    (void)width;
    (void)height;
    enum AVCodecID id = (codetype == 3) ? AV_CODEC_ID_HEVC : AV_CODEC_ID_H264;
    const AVCodec *codec = avcodec_find_decoder(id);
    if (!codec) {
        return -1;
    }
    if (g_ctx) {
        avcodec_free_context(&g_ctx);
    }
    g_ctx = avcodec_alloc_context3(codec);
    if (!g_ctx) {
        return -1;
    }
    /* Low latency: AnnexB parameter sets are carried in-band, no extradata needed */
    g_ctx->flags |= AV_CODEC_FLAG_LOW_DELAY;
#ifdef KERNEL_MT
    if (g_threads > 1) {
        g_ctx->thread_count = g_threads;
        g_ctx->thread_type = FF_THREAD_SLICE;
    }
#endif
    if (avcodec_open2(g_ctx, codec, NULL) < 0) {
        avcodec_free_context(&g_ctx);
        return -1;
    }
    if (!g_frame) g_frame = av_frame_alloc();
    if (!g_pkt) g_pkt = av_packet_alloc();
    return 0;
}

/* 88B vendor header field: @52 LE int32 = payload length */
static int vendor_header_len(const uint8_t *buf, int size)
{
    if (size > 92 &&
        buf[0] == 0x33 && buf[1] == 0x22 && buf[2] == 0x11 && buf[3] != 0) {
        int plen = (int)((uint32_t)buf[52] |
                         ((uint32_t)buf[53] << 8) |
                         ((uint32_t)buf[54] << 16) |
                         ((uint32_t)buf[55] << 24));
        if (plen > 0 && 88 + plen <= size) {
            return 88;
        }
    }
    return 0;
}

EMSCRIPTEN_KEEPALIVE
int DecodeTimed(int ch, uint8_t *buf, int size, double pts)
{
    (void)ch;
    if (!g_ctx || !g_frame || !g_pkt) {
        return -1;
    }
    int hdrlen = vendor_header_len(buf, size);
    const uint8_t *payload = buf + hdrlen;
    int len = size - hdrlen;
    if (len <= 0) {
        return -1;
    }

    /* The packet references this Decode() call's input buffer only. */
    av_packet_unref(g_pkt);
    g_pkt->data = (uint8_t *)payload;
    g_pkt->size = len;
    g_pkt->pts = pts < 0 ? AV_NOPTS_VALUE : (int64_t)pts;
    g_pkt->dts = AV_NOPTS_VALUE;

    int ret = avcodec_send_packet(g_ctx, g_pkt);
    if (ret == AVERROR(EAGAIN)) {
        /*
         * FFmpeg requires output to be drained before retrying the same input
         * packet. Ignoring EAGAIN here silently drops reference pictures.
         */
        if (drain_decoder() < 0) {
            av_packet_unref(g_pkt);
            return -1;
        }
        ret = avcodec_send_packet(g_ctx, g_pkt);
    }
    if (ret < 0) {
        av_packet_unref(g_pkt);
        return -1;
    }

    av_packet_unref(g_pkt);
    /*
     * Receiving exactly once loses output when packets release multiple
     * reordered pictures. Keep draining all currently available output.
     */
    return drain_decoder() < 0 ? -1 : 0;
}

EMSCRIPTEN_KEEPALIVE
int Decode(int ch, uint8_t *buf, int size)
{
    return DecodeTimed(ch, buf, size, -1.0);
}

EMSCRIPTEN_KEEPALIVE
int FFMpegContextDestroy(int ch)
{
    (void)ch;
    if (g_ctx) {
        avcodec_free_context(&g_ctx);
    }
    if (g_frame) {
        av_frame_free(&g_frame);
    }
    if (g_pkt) {
        av_packet_free(&g_pkt);
    }
    return 0;
}
