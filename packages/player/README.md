# player

无 UI、框架无关的 H.264/H.265 浏览器播放器，支持 WebCodecs、MSE 和 WASM 解码，以及可插拔的流适配器。浏览器和设备对具体码流的支持情况需要在目标环境验证。

## 快速使用

在支持模块打包的项目中：

```ts
import { createPlayer } from 'player';

const player = createPlayer({ latency: 'balanced' }).attach('#player');
player.on('stats', (stats) => console.log(stats.fps));
await player.play({
  transport: { type: 'ws', url: 'wss://example.com/stream' },
  adapter: 'annexb',
});

// 不再使用时释放资源
player.destroy();
```

页面需提供 `id="player"` 的容器。根据实际流格式选择 `annexb`、`avcc`、`neoruntime`、`ne301` 或 `auto` 适配器；React 和 Vue 集成分别通过 `player/react` 和 `player/vue` 引入。

## 开发与文档

在仓库根目录运行 `pnpm install`，然后使用 `pnpm build`、`pnpm test` 和 `pnpm typecheck`。工作台通过 `pnpm dev:playground` 启动。当前包为私有包。

更多用法见[文档站指南](../../apps/docs/docs/zh/guide.md)，架构和服务端要求见[架构文档](../../docs/ARCHITECTURE.md)与[服务端契约](../../docs/SERVER-CONTRACT.md)。
