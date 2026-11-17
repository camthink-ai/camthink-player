> For AI agents: the complete documentation index is available at /camthink-player/llms.txt, the full documentation bundle is available at /camthink-player/llms-full.txt.

# 简介

Camthink Player SDK 是一个面向浏览器的视频播放器 SDK，用于接入 H.264 和 H.265 视频流。其核心播放器库通过 WebSocket 接收二进制数据，不内置界面，由应用自行实现播放界面和交互。

## 可以做什么

- **接入视频流**：使用内置的 Annex B、AVCC 和自动识别适配器，或通过自定义适配器接入其他协议。
- **播放与回放**：支持直播播放；回放模式可在已缓冲范围内定位和调整倍速。
- **处理播放状态**：通过事件获取状态、错误、统计信息和降级请求，按需处理重连与切流。
- **集成应用**：支持原生 JavaScript 和 TypeScript，并提供 React、Vue 接口。可选的独立音频通道和对讲功能适用于需要音频的场景。

播放器根据环境选择 WebCodecs、MSE 或 WASM 解码路径。具体支持情况取决于浏览器、设备、编码格式和实际码流；回放模式需要 MSE 支持。

## 开始之前

播放源需要提供与所选适配器匹配的 WebSocket 二进制视频流。播放器不提供现成的控制栏，应用需要自行创建容器、控制界面，并在不再使用时释放实例。

当前 `@camthink/player` 包是仓库内的私有包。有关环境要求和工作区接入步骤，请继续阅读[快速开始](/camthink-player/guide.md)；有关服务端消息格式，请参阅[服务端接入要求](/camthink-player/server-contract.md)。
