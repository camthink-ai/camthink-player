# Player documentation

Player is a headless, framework-independent browser engine for H.264/H.265 raw video streams. It receives data over WebSocket and selects a WebCodecs, MSE, or WASM decoding path according to browser capabilities. The host application provides the UI.

The package is currently private to the workspace; its package and brand names may change. Examples use the current source package name, `player`, and do not imply an npm release.

## Start here

1. [Getting started](./guide.md): set up and play a stream.
2. [Configuration and protocols](./configuration.md): adapters, latency, and reconnects.
3. [API and events](./api.md): control playback and handle fallback.
4. [Frameworks and advanced usage](./integration.md): React, Vue, playback, audio, and troubleshooting.

## Technical references

- [Architecture (Chinese)](../zh/architecture.md)
- [Server contract (Chinese)](../zh/server-contract.md)
- [WASM kernel (Chinese)](../zh/wasm-kernel.md)

These historical design references may differ from the implementation; consult the usage guides and source for current behavior.
