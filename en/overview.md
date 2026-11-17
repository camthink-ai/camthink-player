> For AI agents: the complete documentation index is available at /camthink-player/en/llms.txt, the full documentation bundle is available at /camthink-player/en/llms-full.txt.

# Introduction

Camthink Player SDK is a browser video playback SDK for H.264 and H.265 streams. Its headless player library receives binary data over WebSocket, while your application provides the playback interface and interactions.

## What it does

- **Connect streams:** use the built-in Annex B, AVCC, or automatic detection adapters, or supply a custom adapter for another protocol.
- **Play live and recorded streams:** play live video or seek within buffered ranges and adjust speed in playback mode.
- **Handle playback state:** use events for state, errors, statistics, and fallback requests, and configure reconnection or stream switching as needed.
- **Integrate with an application:** use JavaScript or TypeScript directly, or the provided React and Vue interfaces. An optional separate audio channel and talkback support audio-enabled scenarios.

The player selects a WebCodecs, MSE, or WASM decoding path according to the environment. Actual support depends on the browser, device, codec, and stream; playback mode requires MSE support.

## Before you begin

The source must provide a binary WebSocket video stream compatible with the selected adapter. The library does not provide playback controls: your application creates the container and interface and destroys the instance when it is no longer needed.

The `@camthink/player` package is currently private to this workspace. See [Getting started](/camthink-player/en/guide.md) for setup and integration, and [Server integration requirements](/camthink-player/en/server-contract.md) for message formats.
