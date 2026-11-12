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
| `latency` | `ultra`, `balanced` (default), or `stable`: a trade-off between latency and jitter tolerance. |
| `fallback.techChain` | Optional ordered decoder list, e.g. `['webcodecs', 'mse', 'wasm']`; otherwise chosen from capabilities. |
| `fallback.allowStreamFallback` | Allow the host to be asked to change streams; default `true`. |
| `fallback.allowQualityFallback` | Controls automatic WASM fallback; default `true`. An explicit technology chain controls this separately. |
| `fallback.maxInternalRestarts` | Same-technology restart limit, default 3. |
| `logLevel` | `debug`, `info`, `warn` (default), or `silent`. |
| `wasm.kernelBaseUrl` | Directory for `decoder.js` and `decoder.wasm`, ending in `/`; ensure the separate WASM Worker asset is also served. |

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

`headerBytes` defaults to 0 and accepts integers from 0 to 65536. The player skips that many bytes on each message before parsing the stream; it does not read timestamps or other header fields. Use a custom adapter for variable-length headers or when header metadata is needed.

For example, `adapter: { name: 'auto', options: { maxBytes: 8388608, maxMessages: 120 } }`. Auto detection buffers and replays messages and reports `PROTOCOL_PARSE_ERROR` on failure or limits. A custom adapter implements `SourceAdapter` with `name`, `push(chunk)` and `reset()` and is supplied by an async factory, e.g. `adapter: () => import('./my-adapter')`; the default export is an adapter **instance**. Custom adapters use the main-thread path.

## Deployment assets

The build includes `dist/wasm-kernel/`, and transport uses `ws-worker.js`. Make sure your bundler and web server preserve and serve Worker and WASM assets, including when using a custom `kernelBaseUrl`.
