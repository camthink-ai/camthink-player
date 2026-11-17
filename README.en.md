# Camthink Player SDK

English | [简体中文](README.md)

Camthink Player SDK integrates H.264/H.265 video streams into browser applications. It provides a headless, framework-independent playback core, WebSocket streaming, pluggable stream adapters, and WebCodecs, MSE, and WASM decoding paths. Support depends on the browser, device, and stream.

## Getting started

Requirements: Node.js 22.18+ (Node.js 24 recommended) and pnpm 10.12.1.

```bash
pnpm install
pnpm build
pnpm dev:playground
```

The playground runs at [http://127.0.0.1:5173](http://127.0.0.1:5173) by default. The SDK package is named `@camthink/player` and is currently private; applications in the same pnpm workspace can reference it with `workspace:*`. See the [getting started guide](apps/docs/docs/en/guide.md) for integration examples and requirements.

## Documentation

- [Online documentation](https://camthink-ai.github.io/camthink-player/en/) · [中文文档](https://camthink-ai.github.io/camthink-player/)
- [English guide](apps/docs/docs/en/guide.md) · [API](apps/docs/docs/en/api.md) · [Configuration](apps/docs/docs/en/configuration.md)
- [Architecture](docs/ARCHITECTURE.md) · [Server contract](docs/SERVER-CONTRACT.md) · [WASM kernel](docs/WASM-KERNEL.md)

Run `pnpm dev:docs` for a local preview or `pnpm build:docs` to build the static site. GitHub Actions builds and deploys the documentation on pushes to the default branch. For the first deployment, set the repository's Settings → Pages → Source to **GitHub Actions**. The workflow can also be run manually from Actions.

## Development

```bash
pnpm test                 # Run SDK tests
pnpm typecheck            # Type-check the SDK
pnpm build:playground     # Build the playground
pnpm build:docs           # Build the documentation
```

```text
packages/player/    SDK source and build output
apps/playground/    Playback and diagnostics workspace
apps/docs/          Documentation site in Chinese and English
docs/               Architecture and technical notes
wasm-kernel-build/  WASM kernel build tools
```
