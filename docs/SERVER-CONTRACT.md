# player 服务端接入契约

## 视频流（WebSocket 二进制）

| 契约项 | 要求 |
|---|---|
| 连接起步 | 客户端接入后**必须立刻发 IDR**（首帧与恢复速度依赖随机访问点） |
| 编码重配 | SPS 变化时服务端需断开重连，客户端会整链路重建 |
| close code | 1000–1005 不重连（`reconnectOnNormalClose: true` 可改，电池设备会话制）；1008 / `Connection replaced` = 槽位顶替不重连；其余指数退避 1s→10s、5 分钟窗口 10 次 |
| 时间戳 | 帧头携带 90kHz 单调 PTS；同秒多帧（秒级粒度）时客户端自动切换到达节奏合成 |
| 帧边界 | 尽量按 AU 边界发消息；不保证也可（适配器重组） |
| GOP | 建议 ≤ 2s |

## 帧头协议（内置适配器）

| 适配器 | 格式 |
|---|---|
| `neoruntime` | 10/18B：magic 0xffd8ff00 + 帧类型 + PTS(90kHz) [+ DTS] |
| `ne301` / WSFS 族 | 64B：@12 秒级时间戳，@88 起 AnnexB |
| `annexb` | 无头裸流（跨消息重组） |
| `avcc` | 4B 大端长度前缀序列 |

自定义：实现 `SourceAdapter`（`push(chunk) → EncodedFrame[]`）工厂传入 `adapter`。

## 音频（下行，PCM 裸流 WS）

- 格式：**S16LE interleaved**，默认 48kHz 单声道（`sampleRate`/`channels` 可配）
- 通道：独立 WS（`source.audio.url`）；配置即开启，`enabled: false` 临时关
- 抖动：客户端起播预缓冲 300ms、欠载重缓冲、上限 1.2s 丢最旧
- A/V 同步：音频主时钟，视频落后超阈值（默认 150ms）自动跳 live edge

## 对讲（上行）

- `player.startTalk(url)`：麦克风 → 单声道重采样 → **S16LE** → WS 二进制上行
- 服务端只需接收并转发到设备音频输出；`stopTalk()` 关闭

## 回放

- `mode: 'playback'`：客户端全量缓冲、禁追帧，支持 `seek(sec)`（已缓冲范围内）与
  `setSpeed(0.25–4x)`
- 服务端建议：按真实媒体时间轴（PTS = AU 序号 × 帧间隔）快速整段推送，推完
  close(1000)；分段拉取（seek 未缓冲区）为后续扩展
