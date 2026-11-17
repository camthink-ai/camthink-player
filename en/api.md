> For AI agents: the complete documentation index is available at /camthink-player/en/llms.txt, the full documentation bundle is available at /camthink-player/en/llms-full.txt.

# API and events

`createPlayer(options)` returns a `CTPlayer`; `new CTPlayer(options)` is also available.

| Method                                    | Description                                                                                                       |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `attach(elementOrSelector)`               | Bind a container and return the instance; call before playback.                                                   |
| `play(source)`                            | Start a source asynchronously, replacing the current session.                                                     |
| `pause()` / `resume()`                    | Suspend or resume the current decoding pipeline.                                                                  |
| `setLatency(preset)`                      | Set the latency preset for the next `play()`.                                                                     |
| `snapshot()`                              | Return a `Promise<Blob>` of the current frame; attach first.                                                      |
| `getStats()`                              | Return a statistics snapshot.                                                                                     |
| `on(event, handler)`                      | Subscribe and return an unsubscribe function.                                                                     |
| `respondStreamChange(response)`           | Reply to `request-stream` with `{ accepted, url? }`.                                                              |
| `seek(seconds)` / `setSpeed(rate)`        | Playback mode only; speed range 0.25–4.                                                                           |
| `getTimeline()`                           | Return `{ durationMs, positionMs, ranges }`; duration and position are milliseconds, range endpoints are seconds. |
| `startTalk(url, options?)` / `stopTalk()` | Start or stop microphone PCM uplink; options include `sampleRate` and `chunkMs`.                                  |
| `destroy()`                               | Stop the session and release rendering and listeners.                                                             |

## Events and stats

| Event            | Payload                                                                                                              |
| ---------------- | -------------------------------------------------------------------------------------------------------------------- |
| `state`          | `{ state, tech, detail? }`: `idle`, `connecting`, `buffering`, `playing`, `paused`, `degraded`, `ended`, or `error`. |
| `stats`          | `CTStats`, emitted once per second.                                                                                  |
| `fallback`       | `{ from, to, level, reason }`, describing a technology, stream, or quality fallback.                                 |
| `error`          | `{ code, fatal, tech?, detail?, recovery? }`; `fatal: false` means recovery is being handled.                        |
| `request-stream` | Host stream-switch request with target `codec`, `reason`, and `current`.                                             |

`CTStats` includes `state`, `tech`, `codec`, `fps`, `renderedFps`, `pps`, `bitrateKBps`, `bytes`, `latencyMs`, `bufferedMs`, `droppedFrames`, `fallbacks`, and `reconnects`; `pipelineFramesIn` is available while a pipeline exists, and WASM may also include `wasmDrops`. `pipelineFramesIn` and `droppedFrames` are current-pipeline counts that reset when the pipeline is rebuilt; they exclude frames lost in transit. `latencyMs` measures MSE buffer end minus playback position, not end-to-end latency, and is `null` outside MSE. `renderedFps` is `null` for MSE.

Canvas pipelines also provide `drawTiming`: time since the last draw call, the P95 completed draw interval over the last five seconds, and the number of completed intervals over 200 ms. Pauses are excluded. These describe drawing calls, not GPU completion or screen presentation; low-frame-rate streams may naturally exceed the threshold. WASM also reports `decodeErrors`, a count of decode errors, not dropped frames. These counters reset when the pipeline is rebuilt.

WASM may also expose `wasmPerf`: `decodeMs`, `roundTripMs`, and `renderMs` are cumulative average durations in milliseconds; `queue` and `peakQueue` describe outstanding work, `samples` counts decode timing samples, and `initMs` is initialization time. Durations without data are `null`. These values reset when the pipeline is rebuilt.

`wasmPerf.recentDecodeMs` and `recentDecodeP95Ms` describe the last 60 completed decode requests, while `threads` reports the actual configured thread count (`0` means single-threaded). `wasmDrops.presentation` counts pictures discarded by presentation scheduling. `wasmPresentation`, when available, reports the number of queued pictures, time until the next scheduled picture, and timestamp timeline resets. When the live presentation queue overflows, the timeline is re-anchored to the newest frame to avoid prolonged stalls. These counts are separate from decode-queue overflow and keyframe-wait drops.

## Stream fallback

```ts
player.on('request-stream', async (request) => {
  try {
    // Implement this function in the host application.
    const url = await switchStreamOnServer(request.codec);
    player.respondStreamChange({ accepted: true, url });
  } catch {
    player.respondStreamChange({ accepted: false });
  }
});
```

Omit `url` if the server switches the existing stream in place. Without a listener, on rejection, or after about five seconds without a response, the player continues its fallback policy.
