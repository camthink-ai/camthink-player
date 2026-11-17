# player

无 UI、框架无关的 H.264/H.265 裸流浏览器播放引擎。WebCodecs/MSE 硬解优先、WASM 软解兜底（二期）、技术×码流×清晰度三维降级编排，覆盖 iOS / Android / Windows / macOS。

- **零 UI**：只提供引擎与事件，界面完全由宿主掌控
- **零门槛**：vanilla 3 行起步；`@camthink/player/react`、`@camthink/player/vue` 子路径按需引入（optional peerDependencies）
- **私有协议可插拔**：内置可选 `auto` 识别，以及 `annexb` / `avcc` / `neoruntime` / `ne301` 流适配器，自定义帧头协议只需实现 `SourceAdapter`
- **降级链集中**：解码器级（WebCodecs→MSE）、码流级（H.265→请求宿主切 H.264）、清晰度级（WASM 封顶，二期）

架构设计见 [docs/ARCHITECTURE.md](./ARCHITECTURE.md)。

## 快速上手

### Vanilla

```html
<div id="player" style="width:640px;height:360px"></div>
<script type="module">
  import { createPlayer } from '@camthink/player';

  const player = createPlayer({ latency: 'balanced' }).attach('#player');
  player.play({
    transport: { type: 'ws', url: 'wss://device/api/v1/h264/main?token=...' },
    adapter: 'neoruntime', // 内置适配器名，或 () => import('./my-adapter.js')
  });

  player.on('stats', (s) => console.log(s.fps, s.latencyMs));
  player.on('request-stream', async (req) => {
    await api.switchEncoder({ codec: req.codec }); // 宿主切后端编码
    player.respondStreamChange({ accepted: true });
  });
</script>
```

### React

```tsx
import { useCTPlayer } from '@camthink/player/react';

const { setContainer, state, stats } = useCTPlayer({
  latency: 'balanced',
  source: { transport: { type: 'ws', url: wsUrl }, adapter: 'neoruntime' },
});
return <div ref={setContainer} style={{ width: 640, height: 360 }} />;
```

### Vue

```vue
<script setup>
import { useCTPlayer } from '@camthink/player/vue';
const { container, stats, state } = useCTPlayer({
  source: { transport: { type: 'ws', url: wsUrl }, adapter: 'neoruntime' },
});
</script>
<template><div ref="container" style="width:640px;height:360px" /></template>
```

## 事件

| 事件 | 载荷 | 说明 |
|---|---|---|
| `state` | `{ state, tech, detail? }` | idle/connecting/buffering/playing/paused/degraded/ended/error |
| `stats` | `CTStats`（1Hz） | fps/pps/带宽/延迟/缓冲/丢帧/降级次数/重连次数 |
| `fallback` | `{ from, to, level, reason }` | level = tech / stream / quality |
| `error` | `CTError` | `fatal=false` 表示已被降级链处理 |
| `request-stream` | `{ codec, reason, current }` | 码流级降级请求，宿主处理后调用 `respondStreamChange` |

## H.265 WebCodecs

WebCodecs 管道支持 H.265 Annex B 视频帧。播放器从 SPS 提取 profile、兼容标志和 level，在收到 VPS/SPS/PPS 后检测实际 codec 配置；探测通过后将等待期间的帧重新送入解码器。随机访问帧会携带所需参数集。浏览器不支持该配置时，自动选择模式会按配置尝试其他技术或请求切流；强制 WebCodecs 不保证浏览器一定支持。`webcodecsH265` 表示 WebCodecs 可作为候选，实际支持与否需以码流配置探测为准。

当前参数集更新允许 profile/level 不变的带内变更；profile/level 变化会触发 `CODEC_MISMATCH`，交由降级链处理。能力与性能取决于浏览器、设备和具体码流，需在目标环境验证。

## 内置流适配器

| 名称 | 协议 |
|---|---|
| `auto` | 可选自动识别 neoruntime、Annex B、完整消息 AVCC；ne301 需手动选择 |
| `annexb` | 通用 H.264/H.265 AnnexB 裸流（跨消息重组，`{framing:'message'}` 可选逐消息模式） |
| `avcc` | 4 字节大端长度前缀 NALU 序列（逐消息） |
| `neoruntime` | 10/18 字节帧头（magic 0xffd8ff00，PTS/DTS 90kHz，帧类型标记） |
| `ne301` | 64 字节帧头（偏移 12 秒级时间戳） |

使用 `adapter: 'auto'` 启用自动识别，也可配置缓冲上限：

```ts
adapter: { name: 'auto', options: { maxBytes: 8 * 1024 * 1024, maxMessages: 120 } }
```

`maxBytes` 可设为 1024–33554432，`maxMessages` 可设为 2–1000；无效值使用默认值。识别期间保留并重放原始消息，默认连接后 10 秒未识别、超出上限时报告 `PROTOCOL_PARSE_ERROR`，建议手动选择。自动识别依赖特征并非通用私有协议探测：ne301 及其他不具备可靠签名的帧头需要手动配置。重连后重新识别。Annex B 需以起始码开头，AVCC 需在单个消息内包含完整 NALU 序列及参数集；不同协议共享特征的码流可能有歧义，应手动指定。

自定义适配器：实现 `SourceAdapter`（`push(chunk) → EncodedFrame[]`、`reset()`）并以工厂函数传入 `adapter` 字段（将运行于主线程回退路径；内置适配器运行于 Worker）。

## 开发

```bash
pnpm install
pnpm build        # tsup → dist/
pnpm test         # vitest（NALU/framer/协议/时钟/封装器/状态机/重连）
pnpm typecheck
```

### 独立测试平台

工作台位于 `apps/playground`，前端和后端分别位于其 `frontend/` 与 `backend/`。在仓库根目录执行 `pnpm build` 后，使用 `pnpm dev:playground` 启动；可通过后端环境变量 `CT_PLAYER_ROOT` 指定其他播放器包目录。

## 服务端契约（摘要，全文见 docs/SERVER-CONTRACT.md）

- 客户端接入后**必须立即发 IDR**（首帧与恢复速度依赖随机访问点）
- WS close：1000–1005 不重连；1008 / `Connection replaced` = 槽位顶替不重连；其余按指数退避（1s→10s，5 分钟窗口内最多 10 次）
- 编码重配导致 SPS 变化时断开重连；帧头携带单调 PTS（90kHz），没有则客户端本地合成

## 状态与路线

- **一期 ✅**：WS Worker 传输 + 四适配器 + WebCodecs(H.264)/MSE(H.264/H.265) 双管道 + 技术/码流级降级 + 三档延迟预设
- **二期 ✅**：WASM 软解全链路（自建 FFmpeg 7.1 内核：h264+hevc+SIMD，Docker emsdk 可复现构建，见 wasm-kernel-build/ 与 docs/WASM-KERNEL.md；E2E 实测出帧）
- **三期**：WHEP (WebRTC) 接入
- **四期 ✅**：回放模式（mode=playback 全量缓冲 + seek/0.25–4x 倍速）与音频/对讲（PCM WS + AudioWorklet + A/V 同步 + 麦克风上行）

工作区包名为 `@camthink/player`；发布前需确认 npm 作用域权限。


