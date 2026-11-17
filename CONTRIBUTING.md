# 贡献指南

## 提交信息

使用 Conventional Commits，例如 `feat: add playback controls` 或 `fix(player): handle reconnect`。

允许的类型：`feat`、`fix`、`docs`、`style`、`refactor`、`perf`、`test`、`chore`、`ci`、`build`、`revert`。类型使用小写；主题不能为空、不以句号结尾，首行不超过 72 个字符。英文主题以小写开头，可以包含缩写。正文不限制每行长度。

## 本地检查

在仓库根目录运行 `pnpm install` 安装依赖并启用 Husky。提交时，`commit-msg` 检查提交信息；`pre-commit` 对暂存的 JS/TS 文件运行 ESLint，播放器或工作台源码暂存时还会检查类型。只有文档的提交不运行代码类型检查。

- `pnpm lint`：检查全部适用代码。
- `pnpm lint:fix`：自动修复 ESLint 能处理的问题。
- `pnpm lint:check`：检查全部适用代码，并将警告视为失败。

规则参考 neoruntime 的 Airbnb 与 TypeScript 配置。生成文件、依赖、WASM 内核生成资源和历史报告不参与检查。现有代码尚有历史问题；修改这些文件时，暂存检查会要求相关文件符合规则。
