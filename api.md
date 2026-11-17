> For AI agents: the complete documentation index is available at /camthink-player/llms.txt, the full documentation bundle is available at /camthink-player/llms-full.txt.

# API 与事件

## 实例方法

`createPlayer(options)` 返回 `CTPlayer`；也可以使用 `new CTPlayer(options)`。

| 方法                                        | 说明                                                                                   |
| ----------------------------------------- | ------------------------------------------------------------------------------------ |
| `attach(elementOrSelector)`               | 绑定容器并返回实例；必须在播放前调用。                                                                  |
| `play(source)`                            | 异步启动源；会替换当前会话。                                                                       |
| `pause()` / `resume()`                    | 暂停或恢复当前解码管道。                                                                         |
| `setLatency(preset)`                      | 修改延迟预设，在下一次 `play()` 时生效。                                                            |
| `snapshot()`                              | 返回当前画面的 `Promise<Blob>`；先绑定容器。                                                       |
| `getStats()`                              | 读取当前统计快照。                                                                            |
| `on(event, handler)`                      | 订阅事件，返回取消订阅函数。                                                                       |
| `respondStreamChange(response)`           | 对 `request-stream` 事件回复 `{ accepted, url? }`。                                        |
| `seek(seconds)` / `setSpeed(rate)`        | 仅用于回放；倍速范围 0.25–4。                                                                   |
| `getTimeline()`                           | 返回 `{ durationMs, positionMs, ranges }`；`durationMs`、`positionMs` 为毫秒，`ranges` 区间为秒。 |
| `startTalk(url, options?)` / `stopTalk()` | 启动或停止麦克风 PCM 上行；选项为 `sampleRate` 和 `chunkMs`。                                        |
| `destroy()`                               | 停止会话、释放渲染与监听器。                                                                       |

## 事件

| 事件               | 内容                                                                                                             |
| ---------------- | -------------------------------------------------------------------------------------------------------------- |
| `state`          | `{ state, tech, detail? }`；状态包括 `idle`、`connecting`、`buffering`、`playing`、`paused`、`degraded`、`ended`、`error`。 |
| `stats`          | 每秒一次的 `CTStats`。                                                                                               |
| `fallback`       | `{ from, to, level, reason }`，记录技术、码流或质量降级。                                                                    |
| `error`          | `{ code, fatal, tech?, detail?, recovery? }`；`fatal: false` 表示错误已交由恢复流程处理。                                     |
| `request-stream` | 请求宿主切换码流，包含目标 `codec`、`reason` 和 `current`。                                                                    |

`CTStats` 包括 `state`、`tech`、`codec`、`fps`、`renderedFps`、`pps`、`bitrateKBps`、`bytes`、`latencyMs`、`bufferedMs`、`droppedFrames`、`fallbacks` 和 `reconnects`；管道存在时提供 `pipelineFramesIn`，WASM 可能额外提供 `wasmDrops`。`pipelineFramesIn` 和 `droppedFrames` 是当前管道的累计计数，管道重建时重置，不包含传输途中丢失的帧。`latencyMs` 是 MSE 缓冲末尾与播放位置的差，不是端到端延迟；非 MSE 为 `null`。`renderedFps` 在 MSE 管道为 `null`。

Canvas 管道还提供 `drawTiming`：距上次绘制调用的时间、最近 5 秒绘制间隔的 P95，以及超过 200ms 的已完成间隔数；暂停时不累计间隔。它不表示 GPU 完成或屏幕呈现时间，低帧率流可能自然超过阈值。WASM 管道提供 `decodeErrors`，表示解码错误次数，不等同于丢帧数。这些统计在管道重建时重置。

WASM 管道还可能提供 `wasmPerf`：`decodeMs`、`roundTripMs` 和 `renderMs` 为累计平均耗时（毫秒），`queue` 和 `peakQueue` 是当前及峰值待处理数量，`samples` 是计入解码耗时的样本数，`initMs` 是初始化耗时；暂无数据时对应耗时为 `null`。这些数据随管道重建重置。

`wasmPerf.recentDecodeMs` 和 `recentDecodeP95Ms` 分别为最近 60 个已完成解码请求的平均耗时和 P95；`threads` 是实际配置的线程数（`0` 表示单线程）。`wasmDrops.presentation` 统计呈现调度丢弃的画面；可用时，`wasmPresentation` 提供待呈现画面数、距下一帧的时间和时间轴重置次数。呈现队列超限时会丢弃旧画面并将时间轴重新对齐到最新画面，避免持续等待。这些计数与解码队列积压及等待关键帧分别统计。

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
