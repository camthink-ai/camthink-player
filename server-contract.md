> For AI agents: the complete documentation index is available at /camthink-player/llms.txt, the full documentation bundle is available at /camthink-player/llms-full.txt.

# 服务端接入要求

播放器通过 WebSocket 接收二进制视频消息。服务端的消息格式必须与所选适配器一致；普通视频文件地址或网页地址不能直接作为 WebSocket 视频源。

## 视频流格式

| 适配器      | 服务端消息格式                                                                |
| -------- | ---------------------------------------------------------------------- |
| `annexb` | H.264/H.265 Annex B 裸流。默认可跨消息重组；使用 `framing: 'message'` 时，每条消息按独立消息解析。 |
| `avcc`   | 每条消息内包含完整的 4 字节大端长度前缀 NALU 序列。                                         |
| `auto`   | 尝试识别 Annex B 或完整消息 AVCC；其他格式应使用自定义适配器。                                 |

如果每条消息有固定长度的私有帧头，可使用 `headerBytes` 跳过。对于 AVCC 中每条消息对应一个访问单元的情况，还可用 `ptsOffset` 从帧头读取 4 字节大端、90 kHz PTS。时间戳并非所有输入都必须提供。更多配置见[适配器说明](/camthink-player/configuration.md#适配器)。

连接和重连后，服务端应提供解码所需的参数集与可供随机访问的关键帧；起播需要等待这些数据。参数集或编码发生变化时，应在目标浏览器和码流上验证播放行为。不要假定所有服务端的切流方式相同。

## 连接关闭与重连

默认情况下，关闭码 1000–1005 不触发重连；1008 或原因 `Connection replaced` 视为连接被顶替。其他关闭按默认重试策略处理。服务端使用正常关闭表示一个短会话结束时，可配置 `reconnectOnNormalClose: true`；完整选项见[播放源](/camthink-player/configuration.md#播放源)。

## 音频与回放

- **音频下行**：可使用独立 WebSocket 发送 PCM S16LE 数据，通过播放源的 `audio` 配置启用。采样率须与服务端一致。
- **对讲上行**：`startTalk(url)` 向独立 WebSocket 发送单声道 PCM S16LE 数据；服务端负责接收并交给目标设备。
- **回放**：`mode: 'playback'` 使用 MSE，定位仅限已缓冲范围，浏览器和实际码流须支持该播放路径。

示例和限制见[框架与进阶功能](/camthink-player/integration.md)。
