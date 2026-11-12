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
});

// 不再使用时释放资源
player.destroy();
```

页面需提供 `id="player"` 的容器。未指定 `adapter` 时默认使用 `auto` 自动识别；已知流格式时可显式选择 `annexb` 或 `avcc`。设备私有协议可通过自定义适配器工厂接入。React 和 Vue 集成分别通过 `player/react` 和 `player/vue` 引入。

## 版本

播放器库的版本以本目录 `package.json` 的 `version` 为准，也可在运行时读取：

```ts
import { VERSION } from 'player';
console.log(VERSION); // 例如：0.1.0
```

版本采用语义化版本号 `主版本.次版本.修订号`。当前处于 `0.x` 初始开发阶段，次版本可能包含不兼容变更；兼容的修复递增修订号。发布版本时更新 `package.json` 和 [CHANGELOG](CHANGELOG.md)，重新构建并验证；WASM 内核的资产版本独立维护，不等同于库版本。当前包仍为私有包。

## 开发与文档

在仓库根目录运行 `pnpm install`，然后使用 `pnpm build`、`pnpm test` 和 `pnpm typecheck`。工作台通过 `pnpm dev:playground` 启动。当前包为私有包。

更多用法见[文档站指南](../../apps/docs/docs/zh/guide.md)，架构和服务端要求见[架构文档](../../docs/ARCHITECTURE.md)与[服务端契约](../../docs/SERVER-CONTRACT.md)。
