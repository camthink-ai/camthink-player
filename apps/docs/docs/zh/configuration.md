# 配置与流协议

## 创建播放器

```ts
const player = createPlayer({
  latency: 'balanced',
  fallback: { allowStreamFallback: true, allowQualityFallback: true, maxInternalRestarts: 3 },
  logLevel: 'warn',
  // wasm: { kernelBaseUrl: '/wasm-kernel/' },
});
```

| 选项 | 说明 |
| --- | --- |
| `latency` | `raw`、`ultra`、`balanced`（默认）或 `stable`；`raw` 不设置起播和抖动缓冲，网络波动会更明显。其余预设由低延迟逐步偏向抗抖动。 |
| `fallback.techChain` | 可选的解码技术优先序，如 `['webcodecs', 'mse', 'wasm']`；不指定时按能力选择。 |
| `fallback.allowStreamFallback` | 默认 `true`，允许请求宿主切换编码。 |
| `fallback.allowQualityFallback` | 默认 `true`，控制自动使用 WASM 的策略；显式技术链单独控制。 |
| `fallback.maxInternalRestarts` | 同一技术内部重启上限，默认 3。 |
| `logLevel` | `debug`、`info`、`warn`（默认）或 `silent`。 |
| `wasm.kernelBaseUrl` | 自定义解码器资源目录，应以 `/` 结尾；WASM Worker 仍需在模块相对路径下可访问。 |
| `wasm.threads` | WASM 解码线程数，`0` 使用单线程；大于 1 时需要跨源隔离及多线程资源。未指定时在支持的隔离环境自动选择，否则使用单线程。 |

WASM 视频的输出画面带有效 PTS 且未启用音频时钟同步时，`ultra`、`balanced`、`stable` 分别使用 50、100、200 毫秒抖动缓冲，按 PTS 调度显示；`raw` 立即显示。输出画面没有 PTS 时也立即显示。启用带时间戳的音频同步时，优先跟随音频时钟。

## 播放源

```ts
await player.play({
  transport: {
    type: 'ws',
    url: 'wss://example.com/video',
    reconnect: { maxAttempts: 5, reconnectOnNormalClose: true },
  },
  adapter: { name: 'annexb', options: { framing: 'message' } },
  codec: 'auto',
  mode: 'live',
});
```

`transport.type` 当前为 `ws`；`codec` 可为 `auto`（默认）、`h264` 或 `h265`；`mode` 为 `live`（默认）或 `playback`。`reconnect` 覆盖默认策略：初始延迟 1 秒、最大 10 秒、抖动 300 毫秒、5 分钟窗口最多 10 次；1000–1005 默认不重连，1008 或 `Connection replaced` 默认表示连接被顶替。成功连接会重置重试计数。

## 适配器

不指定 `adapter` 时默认使用 `auto`。已知码流格式时可以显式指定适配器，避免启动时探测；无法识别或格式有歧义时也应显式指定。

| 名称 | 输入 |
| --- | --- |
| `annexb` | H.264/H.265 Annex B，默认支持跨消息重组；`framing: 'message'` 按消息解析。 |
| `avcc` | 每条消息内的 4 字节大端长度前缀 NALU 序列。 |
| `auto` | 尝试识别 Annex B 和完整消息 AVCC。 |

如果每条 WebSocket 二进制消息都有固定长度的帧头，可配置 `headerBytes`：

```ts
adapter: { name: 'avcc', options: { headerBytes: 18 } }
```

`headerBytes` 默认为 0，范围为 0–65536。播放器对每条消息跳过指定字节后再解析码流。AVCC 每条消息为一个访问单元时，可选 `ptsOffset` 指定帧头内 4 字节大端、90 kHz PTS 的偏移；例如 `{ name: 'avcc', options: { headerBytes: 18, ptsOffset: 6 } }`，也可用于自动识别 AVCC。帧头长度变化或需要其他协议解析时应使用自定义适配器。

例如 `adapter: { name: 'auto', options: { maxBytes: 8388608, maxMessages: 120 } }`。自动识别会缓存并重放消息，识别失败或超过上限会报 `PROTOCOL_PARSE_ERROR`。自定义适配器实现 `SourceAdapter` 的 `name`、`push(chunk)` 和 `reset()`，通过异步工厂提供，例如 `adapter: () => import('./my-adapter')`；模块默认导出为适配器**实例**。自定义适配器在主线程路径运行。

## 带时间戳的音视频同步

WASM 直播路径支持由宿主为单声道 S16LE PCM 消息提供 `parsePacket`。该函数返回 PCM 字节和**首个采样**对应的无符号 32 位、90 kHz PTS；视频适配器必须提供同一时钟和起点上的每个访问单元 PTS。下面只是假设音频消息的前 4 字节为大端 PTS，实际使用时需按设备协议解析。

```ts
const player = createPlayer({ fallback: { techChain: ['wasm'] }, wasm: { threads: 0 } }).attach('#player');
await player.play({
  transport: { type: 'ws', url: 'wss://example.com/video' },
  adapter: { name: 'avcc', options: { headerBytes: 18, ptsOffset: 6 } },
  audio: {
    url: 'wss://example.com/audio',
    sampleRate: 48000,
    parsePacket(message) {
      if (message.byteLength < 4) return null;
      const pts90k = new DataView(message.buffer, message.byteOffset, 4).getUint32(0, false);
      return { pcm: message.subarray(4), pts90k };
    },
    sync: { maxDriftMs: 150 },
  },
});
```

示例假设视频每条消息是一个完整 AVCC 访问单元，PTS 位于帧头第 6 字节；实际协议不同时应使用自定义视频适配器。WASM 内核会把重排后实际输出画面的 PTS 传给播放层，视频按估算的音频输出时钟调度。`sync: false` 可关闭该调度。`getStats().avSync` 提供 `waiting`、`active` 或 `unavailable` 状态，以及视频相对音频的估计偏差、因迟到丢弃的帧数和队列长度。音频时钟不可用超过一秒，或表观时间差超过 10 秒时回退普通视频播放。这些检查不能可靠识别不同的时间戳起点；宿主必须确保音视频使用同源时钟。不提供 `parsePacket` 时，原有裸 PCM 播放继续使用，但不具备基于时间戳的同步。MSE 和 WebCodecs 暂未接入该音频时钟。

## 资源部署

构建播放器后，`packages/player/dist/` 包含 `ws-worker.js` 和 `wasm-kernel/` 目录。应用打包时需要保留播放器模块与它们之间的相对关系；`kernelBaseUrl` 只指定解码器资源目录，不会改变 `kernel-worker.js` 的加载路径。Worker 或资源加载失败可能导致对应播放路径不可用。

例如，使用 Vite 的应用可以将内核资源复制到应用的 `public` 目录，并指定资源地址（在仓库根目录执行）：

```bash
pnpm build
# 将 packages/player/dist/wasm-kernel 目录复制到应用的 public/wasm-kernel
```

```ts
const player = createPlayer({ wasm: { kernelBaseUrl: '/wasm-kernel/' } });
```

这只解决解码器资源目录；还需检查打包器生成的 `kernel-worker.js` 与 `ws-worker.js` 请求是否成功。保留完整 `wasm-kernel/` 目录，确保多线程资源与 Worker 可以相互加载。部署后在浏览器 Network 面板检查实际 URL、响应状态和 `.wasm` 的 `application/wasm` MIME 类型。若应用部署在子路径，应将上例替换为该子路径下的实际地址。

多线程解码需要安全上下文、`SharedArrayBuffer` 和跨源隔离；服务端通常需要设置 `Cross-Origin-Opener-Policy: same-origin` 和 `Cross-Origin-Embedder-Policy: require-corp`，并确保跨源资源符合相应策略。检查 `window.crossOriginIsolated`；不满足条件时使用单线程。
