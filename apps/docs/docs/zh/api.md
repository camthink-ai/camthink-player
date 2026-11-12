# API 与事件

## 库版本

从 `player` 导入 `VERSION` 可读取当前播放器库的版本字符串；其值与包的 `package.json` 一致，与 WASM 内核资产版本独立。

```ts
import { VERSION } from 'player';
console.log(VERSION);
```

## 实例方法

`createPlayer(options)` 返回 `CKPlayer`；也可以使用 `new CKPlayer(options)`。

| 方法 | 说明 |
| --- | --- |
| `attach(elementOrSelector)` | 绑定容器并返回实例；必须在播放前调用。 |
| `play(source)` | 异步启动源；会替换当前会话。 |
| `pause()` / `resume()` | 暂停或恢复当前解码管道。 |
| `setLatency(preset)` | 修改延迟预设，在下一次 `play()` 时生效。 |
| `snapshot()` | 返回当前画面的 `Promise<Blob>`；先绑定容器。 |
| `getStats()` | 读取当前统计快照。 |
| `on(event, handler)` | 订阅事件，返回取消订阅函数。 |
| `respondStreamChange(response)` | 对 `request-stream` 事件回复 `{ accepted, url? }`。 |
| `seek(seconds)` / `setSpeed(rate)` | 仅用于回放；倍速范围 0.25–4。 |
| `getTimeline()` | 返回 `{ durationMs, positionMs, ranges }`；`durationMs`、`positionMs` 为毫秒，`ranges` 区间为秒。 |
| `startTalk(url, options?)` / `stopTalk()` | 启动或停止麦克风 PCM 上行；选项为 `sampleRate` 和 `chunkMs`。 |
| `destroy()` | 停止会话、释放渲染与监听器。 |

## 事件

| 事件 | 内容 |
| --- | --- |
| `state` | `{ state, tech, detail? }`；状态包括 `idle`、`connecting`、`buffering`、`playing`、`paused`、`degraded`、`ended`、`error`。 |
| `stats` | 每秒一次的 `CKStats`。 |
| `fallback` | `{ from, to, level, reason }`，记录技术、码流或质量降级。 |
| `error` | `{ code, fatal, tech?, detail?, recovery? }`；`fatal: false` 表示错误已交由恢复流程处理。 |
| `request-stream` | 请求宿主切换码流，包含目标 `codec`、`reason` 和 `current`。 |

`CKStats` 包括 `state`、`tech`、`codec`、`fps`、`renderedFps`、`pps`、`bitrateKBps`、`bytes`、`latencyMs`、`bufferedMs`、`droppedFrames`、`fallbacks` 和 `reconnects`；WASM 可能额外提供 `wasmDrops`。`latencyMs` 是 MSE 缓冲末尾与播放位置的差，不是端到端延迟；非 MSE 为 `null`。`renderedFps` 在 MSE 管道为 `null`。

## 处理码流降级

```ts
player.on('request-stream', async (request) => {
  try {
    // 应用自行通知服务端切换，并取得新地址。
    const url = await switchStreamOnServer(request.codec);
    player.respondStreamChange({ accepted: true, url });
  } catch {
    player.respondStreamChange({ accepted: false });
  }
});
```

`switchStreamOnServer` 是宿主应用提供的函数。保持同一 URL 时可省略 `url`；服务端仍需提供切换后的码流。无监听器、拒绝或约 5 秒内未响应时，播放器继续执行降级策略。
