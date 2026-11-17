#!/usr/bin/env bash
# player 自建 WASM 内核构建（在 emscripten/emsdk 容器内执行）。
# 产物：../packages/player/src/wasm-kernel/decoder.{js,wasm}（单线程，兼容兜底）
#       BUILD_MT=1（默认）时额外产出 decoder-mt.{js,wasm}（pthread + slice threading）
#       （替换后记得升 ASSET_VER / KERNEL_VERSION）
set -euo pipefail

FF_BRANCH="${FF_BRANCH:-n7.1}"
JOBS="$(nproc 2>/dev/null || echo 8)"
BUILD_MT="${BUILD_MT:-1}"

# ─────────────────────────────────────────────────────────────────────────────
# 公共 configure 参数（最小化：仅 h264/hevc 解码器）
# SIMD 必须在库编译期生效：链接期的 -msimd128 只作用于 glue.c，库仍是标量
# ─────────────────────────────────────────────────────────────────────────────
build_ffmpeg() { # $1=源码目录  $2..=追加 configure 参数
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
    # 工具链自检：config.mak 中 cc 必须是 emcc，否则中止
    grep -E "^CC=emcc" ffbuild/config.mak >/dev/null || { echo "configure 未使用 emcc！"; grep "^CC=" ffbuild/config.mak; exit 1; }
  fi
  emmake make -j"$JOBS" libavcodec/libavcodec.a libavutil/libavutil.a
  cd ..
}

link_kernel() { # $1=产物名（不含扩展名） $2..=追加 emcc 参数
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
  # 独立源码树：pthread 编译标志与 ST 树互斥，复用会导致缓存对象混链
  # PTHREAD_POOL_SIZE 必须 ≥ worker 侧最大线程数（FFmpeg open 时同步 spawn，
  # 池不足死锁）；线程栈默认 64KB/线程，INITIAL_MEMORY 提高到 128MB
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
