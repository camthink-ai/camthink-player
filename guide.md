> For AI agents: the complete documentation index is available at /camthink-player/llms.txt, the full documentation bundle is available at /camthink-player/llms-full.txt.

# 快速开始

## 前提与安装

需要浏览器支持 WebSocket 和对应的解码技术；实际 H.264/H.265 支持取决于设备、浏览器和码流。播放地址必须提供库支持的二进制视频流，普通网页或任意视频文件 URL 不能直接作为 WebSocket 源。

当前 `packages/player/package.json` 的包名为 `@camthink/player`，且设置了 `private: true`。在本仓库根目录执行：

```bash
pnpm install
pnpm build
pnpm dev:playground
```

启动后访问 [Playground 工作台](http://127.0.0.1:5173/)，可以在本地调试播放。

在同一 pnpm 工作区的应用中，可在应用的 `package.json` 加入 `"@camthink/player": "workspace:*"`，然后在根目录运行 `pnpm install`。React/Vue 集成还需应用提供对应框架。包尚未公开发布，不要直接假定可从 npm 安装。仓库要求 Node.js 22.18+ 和 pnpm 10.12.1。

## 播放视频

容器需要明确的尺寸；地址、协议适配器必须与实际服务端一致：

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
  adapter: 'annexb', // 按服务端协议修改
});

// 页面或组件卸载时：
// offError();
// player.destroy();
```

`play()` 启动连接，但其 Promise 完成不表示已出画；监听 `state` 事件中的 `playing`。重新调用 `play()` 会停止当前会话并启动新源。`destroy()` 后实例不可复用。浏览器混合内容策略可能阻止 HTTPS 页面连接 `ws://`。

接下来参阅[配置与流协议](/camthink-player/configuration.md)、[API 与事件](/camthink-player/api.md)和[框架与进阶功能](/camthink-player/integration.md)。
