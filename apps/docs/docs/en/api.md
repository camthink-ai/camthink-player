# API and events

## Library version

Import `VERSION` from `player` to read the library version at runtime. It matches the package's `package.json` version and is independent of the WASM kernel asset version.

```ts
import { VERSION } from 'player';
console.log(VERSION);
```

`createPlayer(options)` returns a `CKPlayer`; `new CKPlayer(options)` is also available.

| Method | Description |
| --- | --- |
| `attach(elementOrSelector)` | Bind a container and return the instance; call before playback. |
| `play(source)` | Start a source asynchronously, replacing the current session. |
| `pause()` / `resume()` | Suspend or resume the current decoding pipeline. |
| `setLatency(preset)` | Set the latency preset for the next `play()`. |
| `snapshot()` | Return a `Promise<Blob>` of the current frame; attach first. |
| `getStats()` | Return a statistics snapshot. |
| `on(event, handler)` | Subscribe and return an unsubscribe function. |
| `respondStreamChange(response)` | Reply to `request-stream` with `{ accepted, url? }`. |
| `seek(seconds)` / `setSpeed(rate)` | Playback mode only; speed range 0.25–4. |
| `getTimeline()` | Return `{ durationMs, positionMs, ranges }`; duration and position are milliseconds, range endpoints are seconds. |
| `startTalk(url, options?)` / `stopTalk()` | Start or stop microphone PCM uplink; options include `sampleRate` and `chunkMs`. |
| `destroy()` | Stop the session and release rendering and listeners. |

## Events and stats

| Event | Payload |
| --- | --- |
| `state` | `{ state, tech, detail? }`: `idle`, `connecting`, `buffering`, `playing`, `paused`, `degraded`, `ended`, or `error`. |
| `stats` | `CKStats`, emitted once per second. |
| `fallback` | `{ from, to, level, reason }`, describing a technology, stream, or quality fallback. |
| `error` | `{ code, fatal, tech?, detail?, recovery? }`; `fatal: false` means recovery is being handled. |
| `request-stream` | Host stream-switch request with target `codec`, `reason`, and `current`. |

`CKStats` includes `state`, `tech`, `codec`, `fps`, `renderedFps`, `pps`, `bitrateKBps`, `bytes`, `latencyMs`, `bufferedMs`, `droppedFrames`, `fallbacks`, and `reconnects`; WASM may also include `wasmDrops`. `latencyMs` measures MSE buffer end minus playback position, not end-to-end latency, and is `null` outside MSE. `renderedFps` is `null` for MSE.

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
