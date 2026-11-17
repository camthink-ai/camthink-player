# WASM 内核（软解兜底）

## 状态：✅ 已实现——自建内核（FFmpeg 7.1）+ 全链路 E2E 通过

`fallback: { allowQualityFallback: true }` 开启（默认），或 `?tech=wasm` 强制。
E2E 实测：`state=playing [wasm]`，H.264 软解出帧，WebGL 渲染画面 98.7% 像素点亮。

**内核**：`wasm-kernel-build/`（Docker emsdk 构建）——FFmpeg 7.1 仅含 h264+hevc 解码器，
SIMD（-msimd128），wasm 1.87MB。胶水 `glue.c` 采用 avcodec send/receive 新 API，
对个别坏包容忍（跳帧继续），仅"持续报错且零输出"判定致命。

## 内核 ABI（当前实现）

```
FFMpegContextCreate(宽, 高, codetype)  codetype: 0=h264, 3=h265
Decode(ch, ptr, size) / DecodeTimed(ch, ptr, size, pts90k)
                       输入 [可选 88B 厂商头(33 22 11 xx)|]AnnexB AU；
                       出帧同步回调 thread_callback(yPtr, uPtr, vPtr, w, h, strideY, strideC, pts90k)
                       （最后一项是解码器输出画面的 PTS；-1 表示不可用）
                       （AVFrame 三平面指针 + stride，平面数据仅回调期间有效；
                       worker 单次行拷贝直出 transfer 缓冲，无中间打包拷贝。
                       旧内核 3 参打包 ABI (dataPtr, w, h) 由 worker 自动兼容）
FFMpegContextDestroy(ch) / av_malloc / av_free
```

## 构建

```bash
# 首次（需要 Docker；ffmpeg 源码缓存在 wasm-kernel-build/ffmpeg）
docker run --rm -v "<仓库绝对路径>:/workspace" -w /workspace/wasm-kernel-build emscripten/emsdk:latest bash build.sh
# 增量：FORCE_CONFIG=1 环境变量强制重 configure
# 产物自动写入 packages/player/src/wasm-kernel/decoder.{js,wasm} → 升 ASSET_VER/KERNEL_VERSION → pnpm build
```

构建要点（已固化在 build.sh）：显式 `--cc=emcc --ar=emar` 工具链、最小组件
（h264/hevc 解码器+parser）、`--extra-cflags="-msimd128"`（SIMD 必须在库编译期生效——
链接期的 `-msimd128` 只作用于 glue.c，libavcodec 仍是标量）、`-Wl,--whole-archive`
绕过 wasm-ld 归档索引问题、`git clean -xfd` 防原生目标文件混入。
改 configure 参数后需 `FORCE_CONFIG=1` 重跑（config.mak 已存在时默认跳过 configure）。

## 冒烟测试（Node，无需浏览器）

```bash
cd wasm-kernel-build
# 参数：内核目录 AnnexB 测试流 预期帧数（末尾 B 帧重排滞留 ≤8 帧属正常）
node smoke.cjs ../packages/player/src/wasm-kernel <测试流路径> <预期帧数>
```

实测（Node 24 / 本机）：1080p singleslice BBB，SIMD 内核 ~156fps vs 旧标量内核 ~105fps
（提速 1.49x，Y 方差逐位一致）。脚本按访问单元切分 AnnexB（first_slice_segment_in_pic_flag
+ 参数集边界），并兼容新旧两种 thread_callback ABI，可用来对新旧内核做 A/B 对比。

## worker 集成层要点（kernel-worker.js，任何 Emscripten 内核适用）

1. 胶水异步初始化 → 轮询 `Module._av_malloc` 判就绪，fetch 窗口期到达的命令进活跃队列、就绪后冲刷
2. 新版胶水 HEAPU8 为全局（importScripts 同作用域）而非 Module 属性——不得用 undefined 覆盖
3. worker 脚本与资产 URL 均带版本参数（?v=）防浏览器缓存旧内核
4. Emscripten 胶水需 classic worker（importScripts）；服务器需为 .wasm 提供 application/wasm
5. 混用 wasmBinary 注入与新版胶水的流式加载路径有坑——用 locateFile 指向内核目录由胶水自载

## 历史逆向结论（OEM 二进制，已被自建内核替代）

88 字节帧头布局（magic `33 22 11 xx` @0、strm_type @4、payload 大小 @40/@52、
类型 @48、codetype @56、pts ms @60、宽高 @64/68、usec @80）由 wasm 反汇编与设备前端
双向确认；kernel-worker 的头合成逻辑保留（自建 Decode 兼容两种输入格式）。
OEM 二进制因其内部会话状态机无法还原而弃用。

