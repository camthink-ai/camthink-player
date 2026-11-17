> For AI agents: the complete documentation index is available at /camthink-player/en/llms.txt, the full documentation bundle is available at /camthink-player/en/llms-full.txt.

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

| Option                          | Description                                                                                                                                                                                                                                                |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `latency`                       | `raw`, `ultra`, `balanced` (default), or `stable`. `raw` has no startup or jitter buffer, so network jitter is more visible; the other presets trade latency for stability.                                                                                |
| `fallback.techChain`            | Optional ordered decoder list, e.g. `['webcodecs', 'mse', 'wasm']`; otherwise chosen from capabilities.                                                                                                                                                    |
| `fallback.allowStreamFallback`  | Allow the host to be asked to change streams; default `true`.                                                                                                                                                                                              |
| `fallback.allowQualityFallback` | Controls automatic WASM fallback; default `true`. An explicit technology chain controls this separately.                                                                                                                                                   |
| `fallback.maxInternalRestarts`  | Same-technology restart limit, default 3.                                                                                                                                                                                                                  |
| `logLevel`                      | `debug`, `info`, `warn` (default), or `silent`.                                                                                                                                                                                                            |
| `wasm.kernelBaseUrl`            | Decoder asset directory, ending in `/`; the WASM Worker still needs to be available at its module-relative path.                                                                                                                                           |
| `wasm.threads`                  | WASM decoder thread count. `0` selects single-threaded decoding; values above 1 require cross-origin isolation and multithreaded assets. When omitted, the player selects automatically in a supported isolated environment, otherwise it uses one thread. |

For WASM video with valid output PTS, `ultra`, `balanced`, and `stable` buffer 50, 100, and 200 ms respectively. `raw` or missing PTS presents immediately. Timestamped audio synchronization takes precedence when enabled.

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

`transport.type` currently supports `ws`; `codec` accepts `auto` (default), `h264`, or `h265`; `mode` is `live` (default) or `playback`.

Use `reconnect` to override the defaults: 1-second initial delay, 10-second maximum, up to 300 ms jitter, and 10 attempts per 5-minute window. A successful connection resets the count. Codes 1000–1005 do not reconnect by default; code 1008 or reason `Connection replaced` marks a superseded connection.

## Adapters

`adapter` defaults to `auto`. Specify an adapter to skip detection for a known format, or when detection fails or is ambiguous.

| Name     | Input                                                                                                 |
| -------- | ----------------------------------------------------------------------------------------------------- |
| `annexb` | H.264/H.265 Annex B, reassembled across messages by default; `framing: 'message'` parses per message. |
| `avcc`   | NALU sequences with four-byte big-endian lengths, complete within each message.                       |
| `auto`   | Detects Annex B and complete-message AVCC.                                                            |

For a fixed-size header on each binary WebSocket message, set `headerBytes`:

```ts
adapter: { name: 'avcc', options: { headerBytes: 18 } }
```

`headerBytes` skips a fixed number of header bytes per message; it defaults to 0 and accepts integers from 0 to 65536. For AVCC with one access unit per message, `ptsOffset` specifies the offset of a 4-byte big-endian 90 kHz PTS. This also works when `auto` detects AVCC. Use a custom adapter for variable-length headers or other protocols.

Set `maxBytes` and `maxMessages` on `auto` to limit detection buffering. Failed detection or exceeded limits produce `PROTOCOL_PARSE_ERROR`. A custom adapter implements `SourceAdapter` with `name`, `push(chunk)`, and `reset()`, and is supplied by an async factory such as `adapter: () => import('./my-adapter')`. Its default export is an adapter instance; custom adapters run on the main thread.

## Timestamped audio/video synchronization

For live WASM playback, use `parsePacket` to provide timestamps for mono S16LE PCM audio. Return the PCM bytes and the first sample's unsigned 32-bit 90 kHz PTS; video access-unit timestamps must use the same clock and epoch. This example assumes the first four audio bytes contain a big-endian PTS. Parse the actual device protocol in your application.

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

The example assumes one complete AVCC access unit per video message and a PTS at header offset 6; use a custom adapter for a different protocol. Video follows the audio output clock; `sync: false` disables synchronization.

`getStats().avSync` reports sync status, estimated drift, late dropped frames, and queue length. Video returns to normal playback if the audio clock is unavailable for over one second or apparent drift exceeds 10 seconds. These checks cannot reliably identify different timestamp epochs. Without `parsePacket`, raw PCM still plays without timestamp synchronization. MSE and WebCodecs do not yet use this audio clock.

## Deployment assets

The build produces `ws-worker.js` and `wasm-kernel/` in `packages/player/dist/`. Preserve the Workers' paths relative to the player module. `kernelBaseUrl` changes the decoder asset directory, not the `kernel-worker.js` URL.

For example, in a Vite application, run `pnpm build` at the workspace root, copy the complete `packages/player/dist/wasm-kernel` directory to the app's `public/wasm-kernel`, and configure:

```ts
const player = createPlayer({ wasm: { kernelBaseUrl: '/wasm-kernel/' } });
```

Keep the complete `wasm-kernel/` directory. In the browser Network panel, confirm that `kernel-worker.js`, `ws-worker.js`, and decoder assets load successfully; serve `.wasm` as `application/wasm`. Adjust the example URL if the app uses a subpath.

Multithreaded decoding requires a secure context, `SharedArrayBuffer`, and cross-origin isolation. Servers commonly set `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`; cross-origin resources must satisfy these policies. Check `window.crossOriginIsolated`. The player uses single-threaded decoding when the requirements are not met.
