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
| `latency` | `ultra`、`balanced`（默认）或 `stable`；由低延迟逐步偏向抗抖动。 |
| `fallback.techChain` | 可选的解码技术优先序，如 `['webcodecs', 'mse', 'wasm']`；不指定时按能力选择。 |
| `fallback.allowStreamFallback` | 默认 `true`，允许请求宿主切换编码。 |
| `fallback.allowQualityFallback` | 默认 `true`，控制自动使用 WASM 的策略；显式技术链单独控制。 |
| `fallback.maxInternalRestarts` | 同一技术内部重启上限，默认 3。 |
| `logLevel` | `debug`、`info`、`warn`（默认）或 `silent`。 |
| `wasm.kernelBaseUrl` | 自定义 `decoder.js` 和 `decoder.wasm` 所在目录，应以 `/` 结尾；还需确保打包部署后的 WASM Worker 资源可访问。 |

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

`headerBytes` 默认为 0，范围为 0–65536。播放器对每条消息跳过指定字节后再解析码流，不会读取帧头中的时间戳或其他信息；帧头长度变化或需要解析帧头时应使用自定义适配器。

例如 `adapter: { name: 'auto', options: { maxBytes: 8388608, maxMessages: 120 } }`。自动识别会缓存并重放消息，识别失败或超过上限会报 `PROTOCOL_PARSE_ERROR`。自定义适配器实现 `SourceAdapter` 的 `name`、`push(chunk)` 和 `reset()`，通过异步工厂提供，例如 `adapter: () => import('./my-adapter')`；模块默认导出为适配器**实例**。自定义适配器在主线程路径运行。

## 资源部署

构建时 `dist/wasm-kernel/` 包含 WASM 内核资源，传输还使用 `ws-worker.js`。将应用部署到服务器时，确认打包器保留并正确提供这些资源，尤其是自定义 `kernelBaseUrl` 的场景。
