# @camthink/player

A headless, framework-independent H.264/H.265 browser player with WebCodecs, MSE and WASM decoding and pluggable stream adapters. Verify support for your streams in the target browsers and devices.

## Quick start

In a project with a module bundler:

```ts
import { createPlayer } from '@camthink/player';

const player = createPlayer({ latency: 'balanced' }).attach('#player');
player.on('stats', (stats) => console.log(stats.fps));
await player.play({
  transport: { type: 'ws', url: 'wss://example.com/stream' },
});

// Release resources when finished.
player.destroy();
```

Provide a container with `id="player"`. The adapter defaults to `auto`; select `annexb` or `avcc` explicitly when the format is known. Device-specific protocols can use a custom adapter factory. React and Vue integrations are available via `@camthink/player/react` and `@camthink/player/vue`.

Vite includes the Workers and decoder assets in production builds. When serving the SDK directly, publish the complete `dist` directory with its directory structure. Serve `.wasm` files as `application/wasm`. See the [asset deployment guide](../../apps/docs/content/en/configuration.md#asset-deployment) to host the decoder assets separately.

## Versioning

The library version is defined by `version` in this directory's `package.json` and is available at runtime:

```ts
import { VERSION } from '@camthink/player';
console.log(VERSION); // For example: 0.1.0
```

Versions follow semantic versioning (`major.minor.patch`). During `0.x` development, minor versions may introduce breaking changes; backward-compatible fixes increment the patch version. When releasing, update `package.json` and the [changelog](CHANGELOG.md), then rebuild and verify. WASM kernel assets have a separate version. The package is currently private.

## Development and documentation

Run `pnpm install` at the repository root, followed by `pnpm build`, `pnpm test`, and `pnpm typecheck`. Start the playground with `pnpm dev:playground`.

See the [English guide](../../apps/docs/content/en/guide.md) for usage, and the [architecture](../../apps/docs/reference/ARCHITECTURE.md) and [server contract](../../apps/docs/reference/SERVER-CONTRACT.md) for further details.
