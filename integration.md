> For AI agents: the complete documentation index is available at /camthink-player/llms.txt, the full documentation bundle is available at /camthink-player/llms-full.txt.

# 框架与进阶功能

## React

```tsx
import { useMemo } from 'react';
import { useCTPlayer } from '@camthink/player/react';

function Video({ url }: { url: string }) {
  const source = useMemo(() => ({
    transport: { type: 'ws' as const, url },
    adapter: 'annexb',
  }), [url]);
  const { setContainer, state, stats, error } = useCTPlayer({ source });
  return <><div ref={setContainer} style={{ width: 640, height: 360 }} />
    <p>{error?.code ?? state?.state} · {stats?.fps ?? 0} fps</p></>;
}
```

Hook 随容器创建/销毁实例。`source` 对象引用变化会触发重新播放，因此请保持引用稳定；传入 `null` 不会自动停止现有播放。构造选项在实例创建时读取，修改后不会自动重建。可通过 `playerRef.current` 使用实例 API。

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

此示例在容器挂载后设置源：当前 Vue 封装在源变化时启动，源先于容器就绪时不会自动重试。设为 `null` 不会停止现有播放；卸载时会销毁实例。需要直接操作可使用返回的 `player`。

## 回放

`mode: 'playback'` 固定使用 MSE，保留缓冲并启用定位和倍速，浏览器及码流需支持 MSE：

```ts
await player.play({ transport: { type: 'ws', url: playbackUrl }, adapter: 'annexb', mode: 'playback' });
player.seek(10);       // 秒，仅对已缓冲位置有效
player.setSpeed(1.5);  // 0.25–4 倍
console.log(player.getTimeline()); // 时间字段为毫秒，ranges 为秒
```

等待管道就绪后再操作；直播模式下 `seek` 和 `setSpeed` 不生效。

## 音频与对讲

`play` 的 `audio` 块启用独立 WebSocket PCM S16LE 音频通道，例如 `audio: { url: audioUrl, sampleRate: 16000, channels: 1 }`。没有时间戳的裸 PCM 无法提供精确音画同步；WASM 路径的时间戳要求见[配置文档](/camthink-player/configuration.md)。`await player.startTalk(talkUrl, { sampleRate: 16000, chunkMs: 20 })` 开始麦克风上行，`player.stopTalk()` 停止。音频设备权限、安全上下文和浏览器自动播放策略由宿主处理。

## 排查

- **一直缓冲**：确认 WebSocket 已连接、选对适配器，服务端在连接后发送参数集和关键帧。
- **协议解析失败**：核对二进制消息格式；根据码流显式选择 `annexb` 或 `avcc`，私有协议需使用自定义适配器。`auto` 不能识别所有协议。
- **无画面或解码失败**：监听 `error`/`fallback`，确认浏览器、设备与实际码流支持对应技术；检查 Worker 和 WASM 资源请求。
- **切流无效**：处理 `request-stream` 并及时调用 `respondStreamChange`，检查服务端是否确实切换编码。
- **重连未发生**：检查关闭码及 `transport.reconnect`；正常关闭和连接被顶替默认不会重连。

参见[服务端协议](/camthink-player/server-contract.md)。
