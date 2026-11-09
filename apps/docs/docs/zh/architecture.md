# player 架构设计（v0.1 草案）

> 状态：设计草案，供评审。本文的目录结构属于早期设想；当前仓库使用 pnpm workspace，播放工作台位于 `apps/playground`。基于 2026-10 对三份现有资产的分析：
> - `neoruntime/web/src/lib/videoStream`（WebCodecs+MSE 双路径引擎，H.265 fMP4 封装，三层降级）
> - `ne301/Web/src/lib/MSE`（iOS WebKit 策略、看门狗恢复体系）
> - `Milesight-webassembly`（WASM 解码集成模式验证，FFmpeg 3.x 内核，待重编）

---

## 1. 定位与设计原则

**定位**：无 UI、框架无关的 H.264/H.265 裸流浏览器播放引擎。硬解优先、软解兜底、多维降级、跨平台稳定。

**设计原则**（每条都对应旧资产的教训）：

| # | 原则 | 来源教训 |
|---|---|---|
| P1 | 解析一次，处处复用：NALU 在适配层解析一次，下游不再重复扫描 start code | 旧代码在协议层/MSE 层/WebCodecs 层各扫一遍 |
| P2 | 降级决策集中在一个状态机，不散落在各模块 | neoruntime 的降级逻辑分布在 player/media/hooks 三处 |
| P3 | 所有模块间通信走显式接口与事件总线，禁止 window 全局 CustomEvent | ne301 用 window 事件做模块通信 |
| P4 | 单一职责小模块，禁止千行大类 | msePlayer.ts 1246 行 |
| P5 | WASM/LGPL 资产动态加载、可整体剥离，不污染核心 | 开源与否保留决策空间 |
| P6 | 时钟与时间戳策略全库唯一（Clock 服务） | 两项目各自实现帧率估计，WebCodecs 路径还写死 30fps |
| P7 | 服务端契约显式文档化，客户端对 close code 的反应可预测 | 两项目都踩过"单流槽位互踢→重连风暴" |

---

## 2. 总体架构

### 2.1 分层图

```
┌────────────────────────────────────────────────────────────────┐
│ L6 接入层   @player/react · @player/vue · vanilla (各<100行)│
├────────────────────────────────────────────────────────────────┤
│ L5 公开API  CKPlayer 类 · 事件总线 · 类型定义 · presets            │
├────────────────────────────────────────────────────────────────┤
│ L4 编排层   CapabilityDetector · HealthMonitor · FallbackController│
│            (技术×码流×清晰度 三维降级状态机)      Policy/Presets   │
├────────────────────────────────────────────────────────────────┤
│ L3 管道层   Pipeline 组合：                                      │
│            WebCodecsPipeline · MsePipeline · WasmPipeline        │
│            (WhepPipeline 三期)      LatencyController(追帧/丢帧) │
├────────────────────────────────────────────────────────────────┤
│ L2 媒体处理 NaluParser · Fmp4Remuxer(h264+hevc) · Clock          │
│            · WebGLRenderer · RenderTargetManager · JitterBuffer  │
├────────────────────────────────────────────────────────────────┤
│ L1 数据源   Transport(ws/whep/http) + SourceAdapter(帧头协议解析) │
│            —— 两者都在 Worker 内运行 ——                           │
└────────────────────────────────────────────────────────────────┘
```

### 2.2 数据流（单向）

```
设备/服务器
  │ WebSocket (二进制)
  ▼
[Transport Worker] WS连接·重连退避 ──► raw chunk (transferable)
  ▼
[SourceAdapter Worker内] 剥私有帧头·AnnexB/AVCC归一化·按AU重组
  ▼  EncodedFrame (transferable, 含NALU索引, 解析一次 P1)
[主线程] Clock(时间戳策略) ─► LatencyController(水位/丢帧)
  ▼
[Pipeline.submit] ──┬─ WebCodecsPipeline: VideoDecoder → Canvas
                    ├─ MsePipeline:        Fmp4Remuxer → MediaSource → <video>
                    └─ WasmPipeline(Worker): wasm解码 → WebGL YUV
  ▼
RenderTargetManager (video/canvas 双元素共存, 切换显示)
  │
  ├──► HealthMonitor (fps/延迟/错误率采样, 只读旁路)
  └──► 事件总线 → 宿主 (stats / state / fallback / requestStream)
```

关键点：**数据单向向前流动**；HealthMonitor 与事件总线是只读旁路；控制命令（降级/重启/暂停）由 FallbackController 发给管道端点，不穿透数据面。

---

## 3. 核心抽象与接口

> 完整类型见 `packages/core/src/types.ts`，此处为契约草案。

### 3.1 内部规范帧（EncodedFrame）——全库数据契约

```ts
interface EncodedFrame {
  codec: 'h264' | 'h265';
  /** 规范化为 AnnexB 的完整访问单元（一个 AU 可含多条 NALU），transferable */
  data: Uint8Array;
  /** NALU 索引：起始码偏移+类型，适配层解析一次，下游复用（P1） */
  nalus: Array<{ offset: number; type: number; size: number }>;
  keyframe: boolean;
  /** 设备时间戳（90kHz），存在且通过可信性校验时才有值 */
  pts90k?: number;
  dts90k?: number;
  /** 单调递增序号：丢帧/乱序/乱序恢复检测 */
  seq: number;
}
```

### 3.2 L1：Transport 与 SourceAdapter

```ts
interface Transport {
  open(): void;
  close(code?: number, reason?: string): void;
  onChunk(cb: (chunk: Uint8Array) => void): Unsubscribe;   // 原始二进制（含协议头）
  onEvent(cb: (e: TransportEvent) => void): Unsubscribe;   // 连接状态/语义化事件
}

type TransportEvent =
  | { type: 'open' }
  | { type: 'closed'; code: number; reason: string; recoverable: boolean }
  | { type: 'superseded' }        // 单流槽位被顶替，不自动重连
  | { type: 'reconnecting'; attempt: number; delayMs: number };

interface TransportOptions {
  /** 重连策略：指数退避 1s→10s + 抖动，窗口内上限 N 次（移植自旧资产） */
  reconnect?: ReconnectPolicy;
  /** 服务器抢占语义 close code，如 1008/'Connection replaced' */
  supersededCodes?: number[];
}

/** 流适配器：把私有帧头协议翻译成 EncodedFrame。运行在 Worker 内。 */
interface SourceAdapter {
  readonly name: string;
  push(chunk: Uint8Array): void;
  onFrame(cb: (f: EncodedFrame) => void): Unsubscribe;
  /** 重连后调用：清状态、等待下一个 IDR */
  reset(): void;
}

/** 内置适配器（一期）：'annexb' | 'avcc' | 'neoruntime' | 'ne301'
 *  自定义：宿主传 factory（在 worker 内动态 import） */
type SourceAdapterRef = string | (() => Promise<SourceAdapter>);
```

### 3.3 L3：Pipeline（技术栈封装）

```ts
interface Pipeline {
  readonly tech: 'webcodecs' | 'mse' | 'wasm' | 'whep';
  init(ctx: PipelineContext): Promise<void>;
  /** SPS/VPS/PPS 变化时重配置（分辨率变更整链路重建） */
  configureStream(meta: StreamMeta): Promise<void>;
  submit(f: EncodedFrame): void;
  /** 致命错误 → 触发 FallbackController 决策 */
  onFatal(cb: (e: PipelineError) => void): Unsubscribe;
  /** 首帧渲染 / 恢复健康 */
  onReady(cb: () => void): Unsubscribe;
  suspend(): void;   // 页面后台：停渲染、丢非关键帧
  resume(): void;
  stats(): PipelineStats;
  destroy(): void;
}

interface PipelineContext {
  render: RenderTargetManager;
  clock: Clock;
  latency: LatencyPreset;
}
```

### 3.4 L2：RenderTargetManager

```
宿主给容器 div → 内部创建 <video>(muted,playsinline) + <canvas> 双元素
MSE 管道显示 video，WebCodecs/WASM 管道显示 canvas
技术切换时保留两个元素只切显示（旧资产验证过的做法，避免黑屏 1-2s）
职责：objectFit/镜像/截图(snapshot)/后台可见性/autoplay 解锁
```

### 3.5 L2：Clock（唯一时间源，P6）

```ts
interface Clock {
  /** 喂入 EncodedFrame，输出统一 ms 时间轴的展示时间 */
  timeline(f: EncodedFrame): { ptsMs: number; dtsMs: number };
  reset(): void;
}
```

策略：设备 PTS 通过可信性校验（单调、帧率合理）→ 直接采用；否则本地合成——自适应帧率估计（EWMA 平滑，5–60fps 夹紧，移植自旧资产）。B 帧 CTO 负值允许（fMP4 trun v1 有符号）。

---

## 4. 编排层（库的核心价值）

### 4.1 CapabilityDetector（静态，会话内缓存）

```
探测项：
  webcodecs.h264 / webcodecs.h265   ← VideoDecoder.isConfigSupported (真实代表性配置)
  mse.h264 / mse.h265               ← isTypeSupported + 候选串遍历(hvc1.x 多候选, 移植 hevcSupport)
  wasm.simd / wasm.threads          ← WebAssembly.validate / crossOriginIsolated
  platform                          ← iOS-WebKit / Safari / Firefox / Android / Desktop-Chromium
结果：CapabilityProfile（只做一次，供决策矩阵与平台策略用）
```

### 4.2 HealthMonitor（运行时，只读旁路）

```
采样(1Hz)：fpsDecode / fpsRender / latencyMs / bufferMs / pps / decodeErrors
信号：
  stall      — 连续 N 秒无有效帧（页面隐藏豁免）
  freeze     — currentTime 2s 变化 <0.05s 且仍有数据输入
  errorBurst — 解码错误 10s 窗口内 ≥3 次
恢复防抖：recoveryInFlight 重入锁、恢复代数(generation)防旧回调（移植 ne301）
```

### 4.3 FallbackController（三维降级状态机，P2）

```mermaid
stateDiagram-v2
    [*] --> Probing: play()
    Probing --> Running: 选定技术(决策矩阵)
    Running --> TechSwitch: 解码器致命错误/错误风暴
    TechSwitch --> Running: 新技术管道就绪
    Running --> StreamFallback: codecMismatch(真实SPS探测失败)
    StreamFallback --> WaitingStream: 发 requestStream 事件(宿主切流)
    WaitingStream --> Running: 新流到达(等IDR)
    WaitingStream --> QualityFallback: 宿主拒绝/无备选流
    QualityFallback --> Running: wasm低清 或 宿主降分辨率重连
    Running --> InternalRestart: stall/freeze(≤N次)
    InternalRestart --> Running: 同技术重建
    InternalRestart --> TechSwitch: 重启超限
    Running --> Terminal: 全链路耗尽 → error事件(不可恢复)
```

**决策矩阵**（FallbackController 的初始技术选择）：

| 场景 | 首选 | 降级链 |
|---|---|---|
| H.264 + WebCodecs 可用 | WebCodecs | → MSE → WASM |
| H.264 + WebCodecs 不可用 | MSE | → WASM |
| H.265 + 硬解可用(探测通过) | WebCodecs | → MSE(hvc1) → 码流级 |
| H.265 + 硬解不可用 | (见 ADR-03) 码流级请求 H.264 → WASM 软解(720p 封顶) | — |
| iOS ≤16.3 | MSE | → 码流级 → HLS(四期) |
| 弱网/公网(后端具备) | WHEP | → WS+WebCodecs |

降级链次序、是否允许 WASM、清晰度上限均可由 `fallbackPolicy` 配置覆盖。

### 4.4 LatencyController（并入各 Pipeline 的缓冲策略）

三个预设（`latency: 'ultra' | 'balanced' | 'stable'`）：

| 参数 | ultra | balanced | stable |
|---|---|---|---|
| 起播缓冲 | 0.3s | 0.5s | 1.0s |
| 追帧死区 | 0.3–0.8s | 0.6–1.5s | 1.0–2.5s |
| 温和追帧 | 1.05x | 1.05–1.1x | 1.1x |
| 硬 seek 阈值 | 1.0s | 3.0s | 5.0s |

平台覆写自动生效：iOS-WebKit 放弃 playbackRate 追帧 → 低频 seek（1s 冷却）；后台标签丢非关键帧 + 回前台 lag>阈值才 seek（全部移植自旧资产，参数化为 preset）。

---

## 5. Worker 与线程模型

| 组件 | 线程 | 说明 |
|---|---|---|
| WS Transport + SourceAdapter | Dedicated Worker | 收流+协议解析+NALU 索引全在 worker，主线程只收 EncodedFrame（transferable 零拷贝）。适配器代码 worker 内动态 import |
| WebCodecs 解码 | 主线程（一期） | 硬解开销小；二期可迁 worker（VideoDecoder 可用，VideoFrame 可 transfer） |
| MSE | 主线程 | MediaSource/SourceBuffer 仅主线程 |
| WASM 解码 | Dedicated Worker | 二期；OffscreenCanvas+WebGL 可整体留在 worker（Safari 16.4+），否则 YUV transferable 回主线程渲染 |
| Milesight 模式修正 | — | 消除双拷贝：wasm 堆 → 合并单缓冲 → postMessage transferable（旧实现每帧 ~2 次 6MB memcpy） |

---

## 6. WASM 内核（二期）

```
wasm/                     # 独立构建管线，与 TS 包解耦（P5）
├── build/                # emscripten 构建脚本(FFmpeg 新版,裁剪到 h264+hevc)
├── kernel/               # C 胶水层，固定 ABI:
│                         #   ckCreate(codec) → handle
│                         #   ckDecode(handle, ptr, len) → 状态
│                         #   ckGetFrame(handle) → YUV420P 平面指针/尺寸
│                         #   ckDestroy(handle)
├── dist/                 # ck-wasm-{simd,baseline}.wasm + 兼容清单(manifest)
└── compat.md             # kernelVersion ↔ core 版本兼容表
```

要点：
- **自建内核**替换 Milesight 二进制（FFmpeg 3.x 老 API、无 SIMD、无线程、许可不明）——ABI 形状沿用其已验证的 Create/Decode/Destroy 模式
- 构建目标：baseline（无 SIMD 兜底）+ SIMD（默认）；`crossOriginIsolated` 时启用线程版
- 性能承诺边界：单线程无 SIMD → **H.265 720p 实时**为目标，1080p 不承诺（联动 QualityFallback 降子码流）
- LGPL 隔离：wasm 资产独立目录、独立版本、动态加载，核心包不含；开源与否都不影响核心（P5）
- 渲染：WebGL shader YUV→RGB（禁止 Canvas2D 逐像素，Milesight demo 的做法不可用）

---

## 7. 包结构与工程化

```
player/                        # pnpm monorepo
├── packages/
│   ├── core/                     # L2-L5：编排/管道/媒体处理/API（不含 wasm）
│   ├── transport-ws/             # L1 WS worker（含 worker 内适配器运行时）
│   ├── adapters/                 # 内置 SourceAdapter 集(annexb/avcc/neoruntime/ne301)
│   ├── wasm-loader/              # L1 wasm 内核加载器(懒加载+版本协商)
│   ├── react/                    # useCKPlayer
│   ├── vue/                      # useCKPlayer composable
│   └── shared/                   # 类型/日志/探测(零依赖)
├── wasm/                         # §6 的构建管线（产物不进 git）
├── testbed/                      # 测试场：Node 假设备服务器(可配帧头协议的推流器) + 演示页
├── docs/                         # ARCHITECTURE.md / SERVER-CONTRACT.md / 决策记录
└── 顶层: tsconfig(base) · vitest.workspace · changesets · size-limit · eslint(flat)
```

- **构建**：TS strict；tsup 产出 ESM+CJS+d.ts；`exports` 子路径：`player`、`player/react`、`player/vue`、`player/adapters/*`
- **体积预算（CI size-limit 强制）**：core ≤ 80KB gz；全部静态模块合计 ≤ 120KB gz；wasm/适配器 worker 动态加载不计入
- **目标环境**：ES2020；浏览器矩阵见 §12
- **包名**：`player`（npm 未占用，已核）。⚠️ `ckplayer`（无连字符）为老牌播放器（v3.1.2 活跃），存在品牌混淆，发布名待定（ADR-06）

---

## 8. 对外 API（"零门槛"契约）

### 8.1 Vanilla（3 行起步）

```html
<div id="player"></div>
<script type="module">
  import { createPlayer } from 'player';
  const p = createPlayer({ latency: 'balanced' }).attach('#player');
  p.play({
    transport: { type: 'ws', url: 'wss://dev/api/v1/h264/main?token=...' },
    adapter: 'neoruntime',          // 内置适配器名，或自定义 factory
  });
</script>
```

### 8.2 React

```tsx
const { attach, state, stats, error } = useCKPlayer({
  latency: 'balanced',
  source: { transport: { type: 'ws', url: wsUrl }, adapter: 'neoruntime' },
});
return <div ref={attach} />;
```

### 8.3 码流级降级钩子（宿主实现切流）

```ts
p.on('requestStream', async (req) => {
  // req: { codec?: 'h264', reason: 'codec-mismatch', current: {...} }
  await api.switchEncoder({ codec: 'h264' });   // 宿主切后端编码
  return { accepted: true };                      // 拒绝则走 WASM 软解兜底
});
```

### 8.4 其余 API

```
play(source) · pause() · resume() · destroy() · snapshot(): Promise<Blob>
setLatency(preset) · setFallbackPolicy(policy) · getStats(): CKStats
unmute()   // iOS 手势解锁音频（四期音频）
事件: state / stats(1Hz) / fallback(from,to,reason) / requestStream / error / superseded
```

---

## 9. 事件与错误体系

```ts
type CKErrorCode =
  // 网络/传输
  | 'NETWORK_ERROR' | 'AUTH_FAILED' | 'SUPERSEDED' | 'RETRY_EXHAUSTED'
  // 协议/流
  | 'PROTOCOL_PARSE_ERROR' | 'STREAM_FORMAT_ERROR' | 'NO_KEYFRAME_TIMEOUT'
  // 编解码
  | 'CODEC_UNSUPPORTED' | 'CODEC_MISMATCH' | 'DECODE_ERROR' | 'CONFIGURE_FAILED'
  // 资源
  | 'WORKER_CRASHED' | 'WASM_LOAD_FAILED' | 'RENDER_INIT_FAILED';

interface CKError {
  code: CKErrorCode;
  fatal: boolean;          // fatal=false: 已被降级链处理，仅通知
  tech?: TechKind;         // 发生在哪条管道
  detail?: unknown;        // 原始错误(VideoDecoder error / MediaError code 等)
  recovery?: string;       // 人读: 采取了什么恢复动作
}
```

原则：**一切错误先经降级链，处理不了才冒泡为 fatal**；宿主永远能通过事件知道"发生了什么→库做了什么→现在用什么技术在播"。

---

## 10. 服务端契约（docs/SERVER-CONTRACT.md，随库发布）

| 契约项 | 要求 |
|---|---|
| 连接起步 | 客户端接入后**必须立刻发 IDR**（AddClient 强制关键帧，旧资产已有实践） |
| 编码重配 | 重配导致 SPS 变化时服务端需断开重连或可识别通知，客户端会整链路重建 |
| close code | 1000–1005 不重连；1008/'Connection replaced' = 槽位顶替不重连；4xxx 自定义码表 |
| 时间戳 | 有则放帧头（90kHz），必须单调；无则客户端本地合成（可运行） |
| 帧边界 | 尽量按 AU 边界发 WS 消息；不保证也可（适配器做重组） |
| GOP | 建议 ≤2s（首帧时间与恢复速度依赖关键帧间隔） |

---

## 11. 测试架构

| 层 | 工具 | 内容 |
|---|---|---|
| 单元 | vitest | NALU/SPS 解析、各适配器帧头解码（录制真实流做 fixture）、fMP4 remuxer 黄金文件对比（与 libavformat 产物比对 box 级一致性）、Clock 帧率估计、Fallback 状态机全转移 |
| 集成 | vitest + testbed 假服务器 | Node WS 推流器（可配：帧头协议/丢包/乱序/延迟/码率曲线/SPS 变更/槽位顶替），跑完整 pipeline |
| E2E | Playwright | 演示页冒烟：三种技术路径、降级触发、后台标签恢复 |
| 真机 | 人工 checklist | iPhone Safari(≤16.3/新版)、iPadOS 伪装识别、Android Chrome、桌面 Chrome/Edge/Firefox/Safari、Windows 无 HEVC 扩展环境 |

---

## 12. 阶段规划

| 阶段 | 范围 | 验收 |
|---|---|---|
| **一期 MVP** | core 编排 + WS transport + 4 内置适配器 + WebCodecs/MSE 管道 + 技术级/码流级降级 + Latency 预设 + react/vue/vanilla + testbed | 对接 neoruntime/ne301 设备实测：Chrome/iOS Safari 稳定播放 H.264+H.265，降级链全路径可演示 |
| **二期** | wasm-loader + 自建内核 + WebGL 渲染 + 清晰度级降级 | 无硬解环境(Windows 裸机)播 H.265 720p 实时 |
| **三期** | WhepPipeline(WHEP 标准) | 对接 SRS/go2rtc 实测 |
| **四期** | 回放模式(seek/倍速/滑动窗口缓存) + 音频管道与 A/V 同步 + HLS 兜底 | 回放seek精度±0.5s；对讲延迟<300ms |

一期先行的原因：三份资产覆盖了它 80% 的代码，最快形成"可实测的闭环"验证架构。

---

## 13. 资产移植地图

| 来源 | 移植内容 | 去向 |
|---|---|---|
| neoruntime | h264ToMp4 / hevcMp4 (hvcC+SPS PTL) | `Fmp4Remuxer` |
| neoruntime | hevcSupport 候选串探测 | CapabilityDetector |
| neoruntime | webcodecsPlayer / media.ts 状态机 | WebCodecsPipeline / MsePipeline |
| neoruntime | ws.ts worker(退避/顶替语义/强关防漏) | transport-ws |
| neoruntime | H.265→H.264 流降级(hooks 逻辑) | FallbackController + requestStream 事件 |
| ne301 | iOS-WebKit 追帧策略 / ManagedMediaSource 优先 | LatencyController 平台覆写 |
| ne301 | generation 防竞态 / recoveryInFlight / 看门狗 | HealthMonitor |
| ne301 | 批量 appendBuffer(生产消费平衡) | MsePipeline |
| Milesight | Worker+cwrap 集成模式、Create/Decode/Destroy ABI | wasm-loader（内核重编） |
| Milesight | demo 的 AnnexB/AVCC 自适应重组思路 | adapters/annexb+avcc（用规范 NALU 解析重写） |

**不移植**：两项目的 JitterBuffer（死代码，按本架构在 LatencyController 重新实现）、ne301 的 jmuxer 整条路线、window CustomEvent 通信、Milesight 的 Canvas2D 渲染与 wasm 二进制本体。

---

## 14. 决策记录（ADR）

| # | 决策 | 状态 | 理由/备注 |
|---|---|---|---|
| ADR-01 | 以 neoruntime 为引擎底座，ne301 只移植策略 | ✅ 已定 | 自研 remuxer 支持 H.265，jmuxer 路线不支持 |
| ADR-02 | WASM 内核自建（FFmpeg 新版裁剪），不复用 Milesight 二进制 | ✅ 已定 | 老 API/无 SIMD/许可不明；ABI 模式沿用 |
| ADR-03 | H.265 无硬解时**默认码流级降级**(请求 H.264)，WASM 仅在宿主拒绝切流后启用，720p 封顶 | ✅ 默认(可配) | "切流"的观感代价低于"卡顿"；policy 可反转为 wasm 优先 |
| ADR-04 | WebRTC 仅支持 WHEP 标准，三期 | ✅ 已定 | 依赖后端媒体面建设 |
| ADR-05 | 回放/音频不进一期 | ✅ 已定 | 直播链路先闭环 |
| ADR-06 | 发布包名 `player` vs 换名规避 ckplayer 混淆 | ⚠️ 待定 | npm `player` 未占用、`ckplayer` 被占；换名候选在启动前定 |
| ADR-07 | 开源与否 / license | ⚠️ 待定 | 架构已保证 LGPL wasm 可剥离，两条路都通 |
| ADR-08 | 时间戳策略：设备 PTS 可信则用，否则本地合成 | ✅ 已定 | 移植可信性校验 + EWMA 估计 |

---

## 15. 风险登记册

| 风险 | 概率/影响 | 缓解 |
|---|---|---|
| Windows 无 HEVC 扩展 → H.265 硬解探测失败率高 | 高/中 | 本就是设计前提：ADR-03 降级链覆盖；SERVER-CONTRACT 建议设备双码流 |
| WASM 720p H.265 达不到实时 | 中/中 | 二期前先用 Milesight 现成 wasm 做实测 benchmark；不达标则承诺降到 sub-stream |
| iOS 真机长尾(≤16.3、低电量模式、WebView) | 中/高 | 真机 checklist 进 CI 流程(人工门槛)；平台覆写框架已预留 |
| fMP4 remuxer 移植引入回归 | 中/中 | 黄金文件测试先行：先用真实流固化 neoruntime 现有输出为 fixture |
| 三维降级状态机复杂度失控 | 中/高 | 状态机独立模块 + 全转移单测 + testbed 可注入故障场景 |
| 包名/品牌混淆 | 低/中 | ADR-06 启动前拍板 |
