> For AI agents: the complete documentation index is available at /camthink-player/en/llms.txt, the full documentation bundle is available at /camthink-player/en/llms-full.txt.

# Getting started

## Prerequisites and setup

The browser needs WebSocket and a supported decoding path. Actual H.264/H.265 support depends on the browser, device, and stream. The WebSocket endpoint must provide a supported binary video stream; an ordinary webpage or video file URL is not a WebSocket source.

The package in `packages/player` is currently named `@camthink/player` and marked `private: true`. From the repository root:

```bash
pnpm install
pnpm build
pnpm dev:playground
```

Once started, open the local [Playground](http://127.0.0.1:5173/) to test playback.

To use it from another app in the same pnpm workspace, add `"@camthink/player": "workspace:*"` to the app's `package.json`, then run `pnpm install` at the root. React and Vue integrations also need the respective framework installed in the app. Do not assume the package is published on npm. The workspace requires Node.js 22.18+ and pnpm 10.12.1.

## Play a stream

Give the container dimensions and choose the adapter for your server's format:

```html
<div id="player" style="width: 640px; height: 360px"></div>
```

```ts
import { createPlayer } from '@camthink/player';

const player = createPlayer({ latency: 'balanced' }).attach('#player');
const offError = player.on('error', (error) => console.error(error.code, error.detail));
player.on('state', ({ state }) => console.log('state:', state));

await player.play({
  transport: { type: 'ws', url: 'wss://example.com/video' },
  adapter: 'annexb', // Match the server protocol.
});

// On teardown:
// offError();
// player.destroy();
```

`play()` starts the connection; its Promise resolving does not mean a frame has appeared. Listen for the `playing` state. Calling `play()` again replaces the current session. A destroyed instance cannot be reused. Browser mixed-content rules may block `ws://` from an HTTPS page.

Continue with [configuration](/camthink-player/en/configuration.md), [API and events](/camthink-player/en/api.md), and [integrations](/camthink-player/en/integration.md).
