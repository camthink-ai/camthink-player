> For AI agents: the complete documentation index is available at /camthink-player/llms.txt, the full documentation bundle is available at /camthink-player/llms-full.txt.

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

| 选项                              | 说明                                                                                |
| ------------------------------- | --------------------------------------------------------------------------------- |
| `latency`                       | `raw`、`ultra`、`balanced`（默认）或 `stable`；`raw` 不设置起播和抖动缓冲，网络波动会更明显。其余预设由低延迟逐步偏向抗抖动。 |
| `fallback.techChain`            | 可选的解码技术优先序，如 `['webcodecs', 'mse', 'wasm']`；不指定时按能力选择。                            |
| `fallback.allowStreamFallback`  | 默认 `true`，允许请求宿主切换编码。                                                             |
| `fallback.allowQualityFallback` | 默认 `true`，控制自动使用 WASM 的策略；显式技术链单独控制。                                              |
| `fallback.maxInternalRestarts`  | 同一技术内部重启上限，默认 3。                                                                  |
| `logLevel`                      | `debug`、`info`、`warn`（默认）或 `silent`。                                              |
| `wasm.kernelBaseUrl`            | 自定义解码器资源目录，应以 `/` 结尾；WASM Worker 仍需在模块相对路径下可访问。                                   |
| `wasm.threads`                  | WASM 解码线程数，`0` 使用单线程；大于 1 时需要跨源隔离及多线程资源。未指定时在支持的隔离环境自动选择，否则使用单线程。                 |

WASM 画面有有效 PTS 时，`ultra`、`balanced`、`stable` 分别缓冲 50、100、200 毫秒；`raw` 或无 PTS 时立即显示。启用时间戳音频同步后，画面优先跟随音频时钟。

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

`transport.type` 目前只支持 `ws`；`codec` 支持 `auto`（默认）、`h264`、`h265`；`mode` 支持 `live`（默认）和 `playback`。

`reconnect` 可覆盖默认重连策略：初始延迟 1 秒，最大 10 秒，抖动 300 毫秒，5 分钟内最多重试 10 次。连接成功后重置计数。关闭码 1000–1005 默认不重连；1008 或 `Connection replaced` 表示连接被顶替。

## 适配器

`adapter` 默认为 `auto`。已知格式时可指定适配器，跳过启动探测；识别失败或格式有歧义时应手动指定。

| 名称       | 输入                                                        |
| -------- | --------------------------------------------------------- |
| `annexb` | H.264/H.265 Annex B，默认支持跨消息重组；`framing: 'message'` 按消息解析。 |
| `avcc`   | 每条消息内的 4 字节大端长度前缀 NALU 序列。                                |
| `auto`   | 尝试识别 Annex B 和完整消息 AVCC。                                  |

如果每条 WebSocket 二进制消息都有固定长度的帧头，可配置 `headerBytes`：

```ts
adapter: { name: 'avcc', options: { headerBytes: 18 } }
```

`headerBytes` 指定每条消息要跳过的帧头字节数，默认为 0，范围为 0–65536。AVCC 每条消息为一个访问单元时，可用 `ptsOffset` 指定帧头中 4 字节大端 90 kHz PTS 的偏移；`auto` 识别 AVCC 时也支持此选项。帧头长度不固定或协议不同时，请使用自定义适配器。

可通过 `auto` 的 `maxBytes` 和 `maxMessages` 限制探测缓存；识别失败或超过上限时会报 `PROTOCOL_PARSE_ERROR`。自定义适配器需实现 `SourceAdapter` 的 `name`、`push(chunk)` 和 `reset()`，并通过异步工厂提供，例如 `adapter: () => import('./my-adapter')`。模块默认导出适配器实例；自定义适配器在主线程运行。

## 带时间戳的音视频同步

WASM 直播可通过 `parsePacket` 为单声道 S16LE PCM 音频提供时间戳。函数需返回 PCM 字节和首个采样的无符号 32 位、90 kHz PTS；视频每个访问单元的 PTS 必须与音频使用同一时钟和起点。以下示例假设音频消息前 4 字节是大端 PTS，实际使用时请按设备协议解析。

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

示例假设每条视频消息是完整的 AVCC 访问单元，PTS 位于帧头偏移 6 字节；协议不同时需使用自定义适配器。视频按音频输出时钟显示，`sync: false` 可关闭同步。

`getStats().avSync` 提供同步状态、估计偏差、迟到丢帧数和队列长度。音频时钟不可用超过 1 秒或表观偏差超过 10 秒时，视频回退到普通播放；这些检查不能保证识别不同的时间戳起点。不提供 `parsePacket` 时仍可播放裸 PCM，但不会使用时间戳同步。MSE 和 WebCodecs 暂不支持此音频时钟。

## 资源部署

构建后的 `packages/player/dist/` 包含 `ws-worker.js` 和 `wasm-kernel/`。部署时需保留 Worker 与播放器模块的相对路径。`kernelBaseUrl` 只改变解码器资源目录，不改变 `kernel-worker.js` 的加载路径。

例如，使用 Vite 的应用可以将内核资源复制到应用的 `public` 目录，并指定资源地址（在仓库根目录执行）：

```bash
pnpm build
# 将 packages/player/dist/wasm-kernel 目录复制到应用的 public/wasm-kernel
```

```ts
const player = createPlayer({ wasm: { kernelBaseUrl: '/wasm-kernel/' } });
```

保留完整的 `wasm-kernel/` 目录，并在浏览器 Network 面板确认 `kernel-worker.js`、`ws-worker.js` 和解码器资源请求成功；`.wasm` 的 MIME 类型应为 `application/wasm`。部署到子路径时，请调整上例地址。

多线程解码需要安全上下文、`SharedArrayBuffer` 和跨源隔离。服务端通常需设置 `Cross-Origin-Opener-Policy: same-origin`、`Cross-Origin-Embedder-Policy: require-corp`，并确保跨源资源符合策略。可通过 `window.crossOriginIsolated` 检查；条件不满足时使用单线程。
