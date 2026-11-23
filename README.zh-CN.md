# Camthink Player SDK

简体中文 | [English](README.md)

Camthink Player SDK 是面向浏览器的 H.264/H.265 视频流接入工具包。它提供无界面、框架无关的播放核心，由应用自行实现播放界面和交互。

[文档](https://camthink-ai.github.io/camthink-player/) · [快速开始](apps/docs/content/zh/guide.md) · [API](apps/docs/content/zh/api.md) · [反馈问题](https://github.com/camthink-ai/camthink-player/issues)

## 特性

- 通过 WebSocket 接收二进制视频流，支持可插拔的码流适配器。
- 提供 WebCodecs、MSE 和 WASM 解码路径，实际支持情况取决于浏览器、设备和码流。
- 核心不绑定 UI 或框架，提供 React 和 Vue 集成入口。
- 提供 Playground，用于本地播放与诊断。

## 快速开始

需要 Node.js 22.18+（推荐 Node.js 24）和 pnpm 10.12.1。

```bash
git clone https://github.com/camthink-ai/camthink-player.git
cd camthink-player
pnpm install
pnpm build
pnpm dev:playground
```

打开 [http://127.0.0.1:5173](http://127.0.0.1:5173) 使用 Playground。SDK 包名为 `@camthink/player`，当前尚未公开发布；同一 pnpm 工作区的应用可通过 `"@camthink/player": "workspace:*"` 引用。

在具有明确尺寸的容器中接入 SDK：

```html
<div id="player" style="width: 640px; height: 360px"></div>
```

```ts
import { createPlayer } from '@camthink/player';

const player = createPlayer({ latency: 'balanced' }).attach('#player');
player.on('error', (error) => console.error(error.code, error.detail));
await player.play({
  transport: { type: 'ws', url: 'wss://example.com/video' },
  adapter: 'annexb', // 根据服务端码流选择适配器
});

// 不再使用时调用 player.destroy() 释放资源
```

将示例地址替换为提供受支持二进制码流的 WebSocket 服务。详细要求、事件和框架集成请参阅[快速开始](apps/docs/content/zh/guide.md)与[集成指南](apps/docs/content/zh/integration.md)。

## 文档

- [在线文档](https://camthink-ai.github.io/camthink-player/) · [配置](apps/docs/content/zh/configuration.md) · [API 与事件](apps/docs/content/zh/api.md)
- [架构](apps/docs/reference/ARCHITECTURE.md) · [服务端协议](apps/docs/reference/SERVER-CONTRACT.md) · [WASM 内核](apps/docs/reference/WASM-KERNEL.md)

运行 `pnpm dev:docs` 可在本地预览文档，`pnpm build:docs` 构建静态站点。文档通过 GitHub Actions 发布到 Pages；首次部署需在仓库 Settings → Pages 中将 Source 设置为 **GitHub Actions**。

## 开发

```bash
pnpm test                 # 运行 SDK 测试
pnpm typecheck            # 检查 SDK 类型
pnpm build:playground     # 构建 Playground
pnpm build:docs           # 构建文档站
```

| 目录 | 内容 |
| --- | --- |
| `packages/player/` | SDK 源码 |
| `apps/playground/` | 播放与诊断工作台 |
| `apps/docs/` | 中英文文档站 |
| `wasm-kernel-build/` | WASM 解码器构建工具 |

## 参与贡献

欢迎通过 [Issues](https://github.com/camthink-ai/camthink-player/issues) 反馈问题和提出建议，也欢迎提交 Pull Request。请参考[贡献指南](CONTRIBUTING.md)，并在提交前运行适用的检查。

## 许可证

项目原创代码采用 [Apache License 2.0](LICENSE)。第三方组件使用其各自的许可证；仓库中的 WASM 解码器使用 FFmpeg，分发前需根据实际构建确认其许可和相应义务，详见 [WASM 构建说明](wasm-kernel-build/README.md#third-party-code)。
