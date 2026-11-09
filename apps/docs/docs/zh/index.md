# Player 使用文档

Player 是一个无 UI、框架无关的浏览器 H.264/H.265 裸流播放引擎。它通过 WebSocket 接收数据，按浏览器能力选择 WebCodecs、MSE 或 WASM 解码路径；界面由应用自行实现。

当前包仍是工作区内的私有包，包名和品牌名称均可能变化。示例使用源码中的实际包名 `player`，不代表已经发布到 npm。

## 从这里开始

1. [快速开始](./guide.md)：在工作区接入并播放。
2. [配置与流协议](./configuration.md)：选择适配器、延迟和重连策略。
3. [API 与事件](./api.md)：控制播放、监听状态和处理降级。
4. [框架与进阶功能](./integration.md)：React、Vue、回放、音频与排查。

## 技术参考

- [架构设计](./architecture.md)
- [服务端协议](./server-contract.md)
- [WASM 内核](./wasm-kernel.md)

技术参考保留原始设计资料，若与当前实现冲突，以使用文档和源码为准。
