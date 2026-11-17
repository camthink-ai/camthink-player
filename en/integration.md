> For AI agents: the complete documentation index is available at /camthink-player/en/llms.txt, the full documentation bundle is available at /camthink-player/en/llms-full.txt.

# Frameworks and advanced usage

## React

```tsx
import { useMemo } from 'react';
import { useCTPlayer } from '@camthink/player/react';

function Video({ url }: { url: string }) {
  const source = useMemo(() => ({
    transport: { type: 'ws' as const, url }, adapter: 'annexb',
  }), [url]);
  const { setContainer, state, stats, error } = useCTPlayer({ source });
  return <><div ref={setContainer} style={{ width: 640, height: 360 }} />
    <p>{error?.code ?? state?.state} · {stats?.fps ?? 0} fps</p></>;
}
```

The hook creates and destroys the instance with the container. A new `source` object reference starts playback again, so keep it stable. Passing `null` does not stop an existing session. Constructor options are read when the instance is created; changing them does not recreate it. Use `playerRef.current` for instance methods.

## Vue 3

```vue
<script setup lang="ts">
import { onMounted, shallowRef } from 'vue';
import { useCTPlayer } from '@camthink/player/vue';
import type { CTSource } from '@camthink/player';

const source = shallowRef<CTSource | null>(null);
const { container, state, error } = useCTPlayer({ source });
onMounted(() => {
  source.value = { transport: { type: 'ws', url: 'wss://example.com/video' }, adapter: 'annexb' };
});
</script>
<template>
  <div ref="container" style="width: 640px; height: 360px" />
  <p>{{ error?.code ?? state?.state }}</p>
</template>
```

Set the source after mounting: the current Vue wrapper starts on source changes and does not retry when a source arrives before the container. Setting it to `null` does not stop an existing session. The instance is destroyed on scope disposal and is accessible through `player`.

## Playback

`mode: 'playback'` uses MSE, retains the buffer, and supports seek and speed where the browser and stream support MSE:

```ts
await player.play({ transport: { type: 'ws', url: playbackUrl }, adapter: 'annexb', mode: 'playback' });
player.seek(10);       // seconds; seek within buffered ranges
player.setSpeed(1.5);  // 0.25–4x
console.log(player.getTimeline()); // time fields in milliseconds; ranges in seconds
```

Wait for the pipeline to be ready before operating it. `seek` and `setSpeed` do nothing in live mode.

## Audio and talkback

Set `audio` on the source to enable a separate PCM S16LE WebSocket channel, for example `audio: { url: audioUrl, sampleRate: 16000, channels: 1 }`. Raw PCM without timestamps cannot provide precise A/V synchronization; see [timestamped synchronization](/camthink-player/en/configuration.md#timestamped-audiovideo-synchronization) for the WASM path and its requirements. Use `await player.startTalk(talkUrl, { sampleRate: 16000, chunkMs: 20 })` and `player.stopTalk()` for microphone uplink. The host must handle browser permissions, secure-context requirements, and autoplay policies.

## Troubleshooting

- **Stuck buffering:** check the WebSocket, adapter, and whether the server sends parameter sets and a keyframe after connection.
- **Protocol parse error:** check the binary message format. Select `annexb` or `avcc` for a known format; use a custom adapter for other protocols. `auto` cannot identify every protocol.
- **No picture or decode errors:** inspect `error` and `fallback`, browser/stream compatibility, and Worker/WASM network requests.
- **Stream switch fails:** handle `request-stream`, reply in time, and verify the server switched the encoding.
- **No reconnect:** check the close code and `transport.reconnect`; normal close and superseded connections do not reconnect by default.

See the [server integration requirements](/camthink-player/en/server-contract.md).
