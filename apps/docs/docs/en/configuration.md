# Configuration and protocols

## Player options

```ts
const player = createPlayer({
  latency: 'balanced',
  fallback: { allowStreamFallback: true, allowQualityFallback: true, maxInternalRestarts: 3 },
  logLevel: 'warn',
  // wasm: { kernelBaseUrl: '/wasm-kernel/' },
});
```

| Option | Description |
| --- | --- |
| `latency` | `raw`, `ultra`, `balanced` (default), or `stable`. `raw` has no startup or jitter buffer, so network jitter is more visible; the other presets trade latency for stability. |
| `fallback.techChain` | Optional ordered decoder list, e.g. `['webcodecs', 'mse', 'wasm']`; otherwise chosen from capabilities. |
| `fallback.allowStreamFallback` | Allow the host to be asked to change streams; default `true`. |
| `fallback.allowQualityFallback` | Controls automatic WASM fallback; default `true`. An explicit technology chain controls this separately. |
| `fallback.maxInternalRestarts` | Same-technology restart limit, default 3. |
| `logLevel` | `debug`, `info`, `warn` (default), or `silent`. |
| `wasm.kernelBaseUrl` | Decoder asset directory, ending in `/`; the WASM Worker still needs to be available at its module-relative path. |
| `wasm.threads` | WASM decoder thread count. `0` selects single-threaded decoding; values above 1 require cross-origin isolation and multithreaded assets. When omitted, the player selects automatically in a supported isolated environment, otherwise it uses one thread. |

For WASM video with valid output-picture PTS and no audio-clock synchronization, `ultra`, `balanced`, and `stable` pace presentation with 50, 100, and 200 ms of jitter buffering respectively. `raw` presents frames immediately. Frames without output PTS are also presented immediately. Timestamped audio synchronization, when enabled, takes precedence.

## Source and reconnects

```ts
await player.play({
  transport: {
    type: 'ws', url: 'wss://example.com/video',
    reconnect: { maxAttempts: 5, reconnectOnNormalClose: true },
  },
  adapter: { name: 'annexb', options: { framing: 'message' } },
  codec: 'auto',
  mode: 'live',
});
```

The transport type is currently `ws`. `codec` is `auto` (default), `h264`, or `h265`; `mode` is `live` (default) or `playback`. Reconnect defaults are a 1-second initial delay, 10-second maximum delay, up to 300 ms jitter, and 10 attempts per 5-minute window. Codes 1000–1005 do not reconnect by default. Code 1008 or reason `Connection replaced` indicates a superseded connection. A successful connection resets the retry count.

## Adapters

When `adapter` is omitted, `auto` is used by default. Select an adapter explicitly for a known format to skip startup detection, or when detection fails or is ambiguous.

| Name | Input |
| --- | --- |
| `annexb` | H.264/H.265 Annex B, reassembled across messages by default; `framing: 'message'` parses per message. |
| `avcc` | NALU sequences with four-byte big-endian lengths, complete within each message. |
| `auto` | Detects Annex B and complete-message AVCC. |

For a fixed-size header on each binary WebSocket message, set `headerBytes`:

```ts
adapter: { name: 'avcc', options: { headerBytes: 18 } }
```

`headerBytes` defaults to 0 and accepts integers from 0 to 65536. The player skips that many bytes on each message before parsing. For AVCC with one access unit per message, optional `ptsOffset` reads a 4-byte big-endian, 90 kHz PTS within the header; for example `{ name: 'avcc', options: { headerBytes: 18, ptsOffset: 6 } }`. It also works with automatic AVCC detection. Use a custom adapter for variable-length headers or other protocols.

For example, `adapter: { name: 'auto', options: { maxBytes: 8388608, maxMessages: 120 } }`. Auto detection buffers and replays messages and reports `PROTOCOL_PARSE_ERROR` on failure or limits. A custom adapter implements `SourceAdapter` with `name`, `push(chunk)` and `reset()` and is supplied by an async factory, e.g. `adapter: () => import('./my-adapter')`; the default export is an adapter **instance**. Custom adapters use the main-thread path.

## Timestamped audio/video synchronization

For live WASM playback, the host can provide a `parsePacket` function for timestamped mono S16LE PCM audio. It must return the PCM bytes and the **first sample's** unsigned 32-bit 90 kHz PTS. The video adapter must supply each access unit's PTS on the same clock and epoch. This example assumes a four-byte big-endian PTS at the beginning of each audio message; use the actual device protocol instead.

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

The example video format assumes one complete AVCC access unit per message and a timestamp at header offset 6. Use a custom video adapter when the actual protocol differs. The WASM decoder propagates the output picture's PTS through B-frame reordering, and video presentation follows the estimated audio output clock. `sync: false` disables this scheduling. `getStats().avSync` reports `waiting`, `active`, or `unavailable`, estimated video-minus-audio drift, dropped late frames and queued frames. If the audio clock is unavailable for one second, or the apparent difference exceeds 10 seconds, video falls back to normal presentation. These checks cannot reliably detect different timestamp epochs; the host must supply timestamps from the same source clock. With no `parsePacket`, existing raw PCM playback continues without timestamp synchronization. MSE and WebCodecs do not yet use this audio clock.

## Deployment assets

After building, `packages/player/dist/` contains `ws-worker.js` and the `wasm-kernel/` directory. Preserve the Workers and their module-relative paths in the application build. `kernelBaseUrl` changes the decoder asset directory, not the `kernel-worker.js` URL; a failed Worker or asset request can make that playback path unavailable.

For example, in a Vite application, run `pnpm build` at the workspace root, copy the complete `packages/player/dist/wasm-kernel` directory to the app's `public/wasm-kernel`, and configure:

```ts
const player = createPlayer({ wasm: { kernelBaseUrl: '/wasm-kernel/' } });
```

This only configures the decoder directory: also verify that the bundler serves `kernel-worker.js` and `ws-worker.js` successfully. Keep the complete `wasm-kernel/` directory so the multithreaded assets and Worker can load each other. Check the actual URLs and response statuses in the browser Network panel, and serve `.wasm` as `application/wasm`. Adjust the example URL if the app is deployed under a subpath.

Multithreaded decoding requires a secure context, `SharedArrayBuffer`, and cross-origin isolation. Servers commonly set `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`; cross-origin resources must also satisfy those policies. Check `window.crossOriginIsolated`; the player uses single-threaded decoding when the requirements are not met.
