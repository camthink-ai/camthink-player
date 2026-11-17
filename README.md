# Camthink Player SDK

[English](README.en.md) | 简体中文

Camthink Player SDK 是一个面向浏览器的 H.264/H.265 视频流接入 SDK。它提供无界面、框架无关的播放核心，支持 WebSocket 码流接入、可插拔的码流适配器，以及 WebCodecs、MSE 和 WASM 解码路径。实际支持情况取决于浏览器、设备和码流。

## 快速开始

环境要求：Node.js 22.18+（推荐 Node.js 24）和 pnpm 10.12.1。

```bash
pnpm install
pnpm build
pnpm dev:playground
```

工作台默认地址为 [http://127.0.0.1:5173](http://127.0.0.1:5173)。SDK 包名为 `@camthink/player`，目前尚未公开发布；在同一 pnpm 工作区中可使用 `workspace:*` 引用。接入示例及使用条件见 [快速开始](apps/docs/docs/zh/guide.md)。

## 文档

- [在线文档](https://camthink-ai.github.io/camthink-player/) · [English documentation](https://camthink-ai.github.io/camthink-player/en/)
- [中文指南](apps/docs/docs/zh/guide.md) · [API](apps/docs/docs/zh/api.md) · [配置](apps/docs/docs/zh/configuration.md)
- [架构](docs/ARCHITECTURE.md) · [服务端协议](docs/SERVER-CONTRACT.md) · [WASM 内核](docs/WASM-KERNEL.md)

本地运行 `pnpm dev:docs` 预览文档，运行 `pnpm build:docs` 构建静态站点。推送到默认分支后，GitHub Actions 会构建并发布文档；首次使用需要在仓库 Settings → Pages 中将 Source 设置为 **GitHub Actions**。也可在 Actions 页面手动触发部署。

## 开发

```bash
pnpm test                 # SDK 测试
pnpm typecheck            # SDK 类型检查
pnpm build:playground     # 构建工作台
pnpm build:docs           # 构建文档
```

```text
packages/player/    SDK 源码与构建产物
apps/playground/    播放与诊断工作台
apps/docs/          中英文文档站
docs/               架构与技术资料
wasm-kernel-build/  WASM 内核构建工具
```

