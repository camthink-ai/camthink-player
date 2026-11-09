# CK Player

CK Player 是无 UI、框架无关的 H.264/H.265 浏览器播放引擎，支持 WebCodecs、MSE 和 WASM 播放路径。

## 开发

在仓库根目录安装依赖并构建播放器：

```bash
pnpm install
pnpm build
```

启动播放与诊断工作台：

```bash
pnpm --filter ck-player-playground dev
```

文档站通过 `pnpm --filter ck-player-docs dev` 启动，通过 `pnpm --filter ck-player-docs build` 构建。
以下页面从现有 Markdown 文档复制而来；后续修改时请同步维护原文和文档站副本。

## 文档

- [快速上手与 API](./guide.md)
- [架构设计](./ARCHITECTURE.md)
- [服务端协议](./SERVER-CONTRACT.md)
- [WASM 内核](./WASM-KERNEL.md)
