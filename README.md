# CK Player

基于 pnpm workspace 的 H.264/H.265 浏览器播放器及配套工具。

```text
packages/player/   播放器库与构建产物
apps/playground/      播放与诊断工作台（前端和后端）
apps/docs/            Rspress 文档站
docs/                 架构和技术资料
wasm-kernel-build/    WASM 内核构建工具
```

要求 Node.js 22.18+（推荐 Node.js 24）和 pnpm 10.12.1。首次使用：

```bash
pnpm install
pnpm build                 # 构建播放器
pnpm dev:playground        # 启动工作台
pnpm dev:docs              # 启动文档站
```

`pnpm test` 和 `pnpm typecheck` 检查播放器；`pnpm build:playground` 和 `pnpm build:docs` 分别构建工作台和文档站。工作台默认访问地址为 http://127.0.0.1:5173，开发日志位于 `apps/playground/logs/`。

播放器快速接入见 [播放器 README](packages/player/README.md)，更多 API 与集成示例见 [文档站指南](apps/docs/docs/zh/guide.md)。

