#!/usr/bin/env bash
# MT 内核链接变体实验：link-only（ffmpeg-mt 库缓存复用），参数透传
# 用法：bash link-mt-variant.sh <variant-name> [emcc 额外参数...]
set -euo pipefail
VARIANT="$1"; shift
emcc glue.c \
  -Iffmpeg-mt \
  -Wl,--whole-archive ffmpeg-mt/libavcodec/libavcodec.a ffmpeg-mt/libavutil/libavutil.a -Wl,--no-whole-archive \
  -O3 -msimd128 -std=c11 \
  -s ENVIRONMENT=worker \
  -s ALLOW_MEMORY_GROWTH=1 \
  -s INVOKE_RUN=0 -s EXIT_RUNTIME=0 -s FILESYSTEM=0 \
  -DKERNEL_MT \
  -pthread -s USE_PTHREADS=1 -s PTHREAD_POOL_SIZE=6 \
  -s INITIAL_MEMORY=134217728 \
  -s EXPORTED_FUNCTIONS=_FFMpegContextCreate,_FFMpegContextDestroy,_Decode,_DecodeTimed,_av_malloc,_av_free,_FFMpegSetThreads \
  -s EXPORTED_RUNTIME_METHODS=cwrap \
  "$@" \
  -o /workspace/apps/playground/frontend/public/decoder-mt.js
cp /workspace/apps/playground/frontend/public/decoder-mt.js /workspace/packages/player/src/wasm-kernel/decoder-mt.js
cp /workspace/apps/playground/frontend/public/decoder-mt.wasm /workspace/packages/player/src/wasm-kernel/decoder-mt.wasm
mkdir -p /workspace/packages/player/dist/wasm-kernel
cp /workspace/apps/playground/frontend/public/decoder-mt.js /workspace/packages/player/dist/wasm-kernel/decoder-mt.js
cp /workspace/apps/playground/frontend/public/decoder-mt.wasm /workspace/packages/player/dist/wasm-kernel/decoder-mt.wasm
echo "VARIANT $VARIANT BUILT"
