#!/usr/bin/env bash
# Player self-built WASM kernel build (run inside the emscripten/emsdk container).
# Artifacts: ../packages/player/src/wasm-kernel/decoder.{js,wasm} (single-threaded, compatibility fallback)
#       BUILD_MT=1 (default) additionally produces decoder-mt.{js,wasm} (pthread + slice threading)
#       (remember to bump ASSET_VER / KERNEL_VERSION after replacing)
set -euo pipefail

FF_BRANCH="${FF_BRANCH:-n7.1}"
JOBS="$(nproc 2>/dev/null || echo 8)"
BUILD_MT="${BUILD_MT:-1}"

# ─────────────────────────────────────────────────────────────────────────────
# Common configure arguments (minimal: only the h264/hevc decoders)
# SIMD must take effect at library compile time: link-time -msimd128 only applies
# to glue.c, leaving the libraries scalar
# ─────────────────────────────────────────────────────────────────────────────
build_ffmpeg() { # $1=source directory  $2..=extra configure arguments
  local src="$1"; shift
  if [ ! -d "$src" ]; then
    git clone --depth 1 --branch "$FF_BRANCH" https://github.com/FFmpeg/FFmpeg.git "$src"
  fi
  cd "$src"
  if [ ! -f config.mak ] || [ "${FORCE_CONFIG:-0}" = "1" ]; then
    [ -f config.mak ] && make distclean >/dev/null 2>&1 || true
    emconfigure ./configure \
      --cc=emcc --cxx=em++ --ar=emar --ranlib=emranlib --nm=llvm-nm \
      --target-os=none \
      --arch=x86_32 \
      --cpu=generic \
      --enable-cross-compile \
      --disable-asm --disable-x86asm --disable-inline-asm \
      --disable-everything \
      --enable-decoder=h264 --enable-decoder=hevc \
      --enable-parser=h264 --enable-parser=hevc \
      --disable-programs --disable-doc --disable-network \
      --disable-iconv --disable-zlib --disable-bzlib --disable-lzma \
      --disable-sdl2 --disable-vaapi --disable-vdpau --disable-libdrm \
      --disable-cuda --disable-nvenc --disable-ffnvcodec \
      --disable-avdevice --disable-avformat --disable-swscale --disable-postproc \
      --disable-swresample \
      --disable-debug --disable-logging \
      --enable-pic \
      "$@" \
      2>&1 | tail -5
    # Toolchain self-check: cc in config.mak must be emcc, otherwise abort
    grep -E "^CC=emcc" ffbuild/config.mak >/dev/null || { echo "configure 未使用 emcc！"; grep "^CC=" ffbuild/config.mak; exit 1; }
  fi
  emmake make -j"$JOBS" libavcodec/libavcodec.a libavutil/libavutil.a
  cd ..
}

link_kernel() { # $1=artifact name (without extension) $2..=extra emcc flags
  local name="$1"; shift
  emcc glue.c \
    -I"$FF_SRC" \
    -Wl,--whole-archive "$FF_SRC/libavcodec/libavcodec.a" "$FF_SRC/libavutil/libavutil.a" -Wl,--no-whole-archive \
    -O3 \
    -msimd128 \
    -std=c11 \
    -s ENVIRONMENT=worker \
    -s ALLOW_MEMORY_GROWTH=1 \
    -s INVOKE_RUN=0 \
    -s EXIT_RUNTIME=0 \
    -s FILESYSTEM=0 \
    -s EXPORTED_FUNCTIONS=_FFMpegContextCreate,_FFMpegContextDestroy,_Decode,_DecodeTimed,_av_malloc,_av_free \
    -s EXPORTED_RUNTIME_METHODS=cwrap \
    "$@" \
    -o "out/$name.js"
}

mkdir -p out

echo "=== [1/2] 单线程内核（decoder，兼容兜底） ==="
FF_SRC=ffmpeg
build_ffmpeg ffmpeg --extra-cflags="-msimd128"
link_kernel decoder -s INITIAL_MEMORY=67108864
cp out/decoder.js ../packages/player/src/wasm-kernel/decoder.js
cp out/decoder.wasm ../packages/player/src/wasm-kernel/decoder.wasm

if [ "$BUILD_MT" = "1" ]; then
  echo "=== [2/2] 多线程内核（decoder-mt：pthread + slice threading） ==="
  # Separate source tree: the pthread compile flags are mutually exclusive with
  # the ST tree, and reuse would mix cached objects into the link.
  # PTHREAD_POOL_SIZE must be ≥ the worker-side maximum thread count (FFmpeg
  # spawns synchronously at open; an undersized pool deadlocks); thread stacks
  # default to 64KB per thread, so INITIAL_MEMORY is raised to 128MB.
  FF_SRC=ffmpeg-mt
  build_ffmpeg ffmpeg-mt --enable-pthreads --extra-cflags="-msimd128 -pthread"
  link_kernel decoder-mt \
    -DKERNEL_MT \
    -pthread \
    -s USE_PTHREADS=1 \
    -s PTHREAD_POOL_SIZE=6 \
    -s INITIAL_MEMORY=134217728 \
    -s EXPORTED_FUNCTIONS=_FFMpegContextCreate,_FFMpegContextDestroy,_Decode,_DecodeTimed,_av_malloc,_av_free,_FFMpegSetThreads
  cp out/decoder-mt.js ../packages/player/src/wasm-kernel/decoder-mt.js
  cp out/decoder-mt.wasm ../packages/player/src/wasm-kernel/decoder-mt.wasm
fi

echo "=== 完成：已写入 packages/player/src/wasm-kernel/（升 ASSET_VER 与 KERNEL_VERSION 后 pnpm build） ==="
ls -la ../packages/player/src/wasm-kernel/
