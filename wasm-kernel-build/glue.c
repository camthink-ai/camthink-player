/**
 * ct-player WASM 解码内核胶水层（自建，替代 OEM 二进制）。
 *
 * 导出 ABI 与 kernel-worker.js 消息协议严格对齐：
 *   FFMpegContextCreate(width, height, codetype)  codetype: 0=h264, 3=h265
 *   Decode(ch, ptr, size) / DecodeTimed(ch, ptr, size, pts90k)
 *                          ptr 指向 [可选 88B 厂商头 |] AnnexB AU；
 *                          出帧时同步回调 JS 全局
 *                          thread_callback(yPtr, uPtr, vPtr, w, h, strideY, strideC, pts90k)
 *                          （AVFrame 三平面指针 + stride；平面数据仅在回调期间有效）
 *   FFMpegContextDestroy(ch)
 *   av_malloc / av_free（libavutil 原生符号，worker 直接使用）
 *
 * 兼容说明：输入若以厂商 magic（33 22 11 xx）开头则跳过 88 字节头，
 * 因此 kernel-worker.js 无论是否合成头均可工作。
 */

#include <libavcodec/avcodec.h>
#include <emscripten.h>
#include <stdint.h>

/* 出帧回调：内嵌 JS 转发到 worker 全局（kernel-worker.js 定义 self.kernel_frame_out）。
 * 命名注意：不能与 C 侧 EM_JS 同名！pthread 构建（decoder-mt）会把 EM_JS 发射成
 * 顶层 function 声明挂到 worker 全局——若 JS 侧 handler 同名，会被声明覆盖成
 * EM_JS 自身，函数体内 self.<name>(...) 即自递归（RangeError 栈溢出）。
 * ST 构建则发射为 imports 对象的匿名方法，无此问题——统一改名两端兼容。 */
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
 * 多线程构建（build.sh 传 -DKERNEL_MT 链接出 decoder-mt）：FFmpeg slice
 * threading——单帧内按 CTB 行并行，不引入 frame threading 的 N-1 帧延迟。
 * 线程数在 Create 之前由 FFMpegSetThreads 设置（0 = 单线程，交给 ST 内核
 * 更合适）。pthread 池由链接期 PTHREAD_POOL_SIZE 提供：FFmpeg 在
 * avcodec_open2 时同步 spawn，池不足会死锁，池深必须 ≥ 最大线程数。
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
    /* 低延迟：AnnexB 参数集在带内传递，无需 extradata */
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

/* 88B 厂商头字段：@52 LE int32 = payload 长度 */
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
