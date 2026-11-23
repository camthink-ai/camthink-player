# Camthink Player SDK

[简体中文](README.zh-CN.md) | English

Camthink Player SDK integrates H.264/H.265 video streams into browser applications. Its headless, framework-independent core leaves the playback interface and interactions to your application.

[Documentation](https://camthink-ai.github.io/camthink-player/en/) · [Getting started](apps/docs/content/en/guide.md) · [API](apps/docs/content/en/api.md) · [Report an issue](https://github.com/camthink-ai/camthink-player/issues)

## Features

- Receive binary video streams over WebSocket with pluggable stream adapters.
- Use WebCodecs, MSE, and WASM decoding paths, subject to browser, device, and stream support.
- Build your own interface with a framework-independent core and React and Vue integration entry points.
- Test and diagnose streams locally in the Playground.

## Getting started

Requirements: Node.js 22.18+ (Node.js 24 recommended) and pnpm 10.12.1.

```bash
git clone https://github.com/camthink-ai/camthink-player.git
cd camthink-player
pnpm install
pnpm build
pnpm dev:playground
```

Open [http://127.0.0.1:5173](http://127.0.0.1:5173) to use the Playground. The SDK package, `@camthink/player`, is currently private and not published. Apps in the same pnpm workspace can reference it with `"@camthink/player": "workspace:*"`.

Attach the SDK to a container with explicit dimensions:

```html
<div id="player" style="width: 640px; height: 360px"></div>
```

```ts
import { createPlayer } from '@camthink/player';

const player = createPlayer({ latency: 'balanced' }).attach('#player');
player.on('error', (error) => console.error(error.code, error.detail));
await player.play({
  transport: { type: 'ws', url: 'wss://example.com/video' },
  adapter: 'annexb', // Match the adapter to the server stream.
});

// Call player.destroy() when finished to release resources.
```

Replace the example URL with a WebSocket endpoint that supplies a supported binary stream. See the [getting started](apps/docs/content/en/guide.md) and [integration](apps/docs/content/en/integration.md) guides for requirements, events, and framework integrations.

## Documentation

- [Online documentation](https://camthink-ai.github.io/camthink-player/en/) · [Configuration](apps/docs/content/en/configuration.md) · [API and events](apps/docs/content/en/api.md)
- [Architecture](apps/docs/reference/ARCHITECTURE.md) · [Server contract](apps/docs/reference/SERVER-CONTRACT.md) · [WASM kernel](apps/docs/reference/WASM-KERNEL.md)

Run `pnpm dev:docs` to preview the docs locally or `pnpm build:docs` to build the static site. GitHub Actions deploys the documentation to Pages; for the first deployment, set the repository's Settings → Pages → Source to **GitHub Actions**.

## Development

```bash
pnpm test                 # Run SDK tests
pnpm typecheck            # Type-check the SDK
pnpm build:playground     # Build the Playground
pnpm build:docs           # Build the documentation
```

| Directory | Contents |
| --- | --- |
| `packages/player/` | SDK source |
| `apps/playground/` | Playback and diagnostics workspace |
| `apps/docs/` | Documentation in Chinese and English |
| `wasm-kernel-build/` | WASM decoder build tools |

## Contributing

Bug reports and suggestions are welcome through [Issues](https://github.com/camthink-ai/camthink-player/issues), as are pull requests. Please see the [contribution guide](CONTRIBUTING.md) and run the relevant checks before submitting.

## License

Project-authored code is licensed under the [Apache License 2.0](LICENSE). Third-party components retain their own licenses. The WASM decoder uses FFmpeg; check the applicable license and distribution obligations for the exact build before distributing it. See the [WASM build notes](wasm-kernel-build/README.md#third-party-code).
