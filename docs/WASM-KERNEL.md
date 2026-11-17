# WASM 内核（软解兜底）

## 状态：✅ 已实现——自建内核（FFmpeg 7.1）+ 全链路 E2E 通过；✅ 多线程内核（decoder-mt）

`fallback: { allowQualityFallback: true }` 开启（默认），或 `?tech=wasm` 强制。
E2E 实测：`state=playing [wasm]`，H.264 软解出帧，WebGL 渲染画面 98.7% 像素点亮。

**内核**：`wasm-kernel-build/`（Docker emsdk 构建）——FFmpeg 7.1 仅含 h264+hevc 解码器，
SIMD（-msimd128），wasm 1.87MB。胶水 `glue.c` 采用 avcodec send/receive 新 API，
对个别坏包容忍（跳帧继续），仅"持续报错且零输出"判定致命。

## 多线程内核（decoder-mt，pthread + slice threading）

双内核策略：`decoder.{js,wasm}`（单线程，兼容兜底）+ `decoder-mt.{js,wasm}`（多线程）。
kernel-worker 在首次 configure 时按 `threads>1 && SharedArrayBuffer 可用` 选择加载，
SAB 不可用自动回退单线程并打日志。线程数经 `FFMpegSetThreads(n)`（Create 前设置），
`thread_type = FF_THREAD_SLICE`——单帧内按 CTB 行/切片并行，**不引入 frame threading
的 N-1 帧延迟**（直播低延迟优先）。`PTHREAD_POOL_SIZE=6` 是硬上界（FFmpeg open 时
同步 spawn，池不足死锁），client 侧线程数封顶 4。

前置条件：页面跨域隔离（COOP/COEP 响应头，playground 的 vite/后端已配），
`crossOriginIsolated && SharedArrayBuffer` 由 kernel-client 自动探测；宿主可经
`wasm: { threads }` 覆盖（0=强制单线程）。

基准（headless Chrome 跨域隔离，1080p，3 轮取最优，49/46 AU）：

| 流 | ST | MT(4线程) | 提速 |
|---|---|---|---|
| H.264 4 切片 | 188ms | 102ms | 1.84x |
| H.265 单切片（BBB） | 284ms | 131ms | 2.17x |

H.265 单切片流同样显著受益（slice threading 按 CTB 行切分而非仅显式 slice）——
Hailo 系单 NAL/帧的流形适用。基准工具：`apps/playground/backend/.runtime/bench-mt.cjs`
（CDP 驱动 headless Chrome，页面内跑真实 kernel-worker）。

### 实现要点（踩坑记录）

1. **EM_JS 命名冲突（栈溢出根因）**：pthread 构建把 `EM_JS` 发射为顶层
   `function <name>(){...}` 声明挂到 worker 全局，会覆盖 JS 侧同名 handler——
   函数体内 `self.<name>(...)` 解析到自身 = 无限自递归（RangeError 栈溢出）。
   ST 构建则发射为 imports 对象的匿名方法，无此问题。**C 侧 EM_JS 名与
   JS 侧全局 handler 名必须不同**（现为 `thread_callback` → `self.kernel_frame_out`）。
2. **pthread 池 worker 委派**：胶水以 `new Worker(<本worker脚本URL>, {name:'em-pthread'})`
   再入 kernel-worker.js 充当池 worker——顶部 `self.name==='em-pthread'` 守卫
   只 importScripts 同一份 decoder-mt 胶水（其 pthread 分支接管 onmessage），
   绝不能安装命令协议（池握手 cmd:1/3 永不完成 = 死锁）。
3. **IIFE 遮蔽**：worker 协议包进 IIFE 后，内部不得再声明 `var Module/HEAPU8`
   遮蔽胶水经 importScripts 挂到全局的同名 var——统一经 `self.Module/self.HEAPU8` 访问。
4. 独立源码树：pthread 编译标志与 ST 树互斥（`ffmpeg`/`ffmpeg-mt` 各一棵），
   混用会缓存对象混链。link-only 变体实验用 `wasm-kernel-build/link-mt-variant.sh`。
5. Node 无法验证 MT（pthread 池依赖浏览器 Worker）；`smoke.cjs KERNEL=decoder` 验 ST，
   MT 验证走浏览器（bench-mt.cjs）。smoke 的内核选择经 `KERNEL` 环境变量。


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

