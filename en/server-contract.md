> For AI agents: the complete documentation index is available at /camthink-player/en/llms.txt, the full documentation bundle is available at /camthink-player/en/llms-full.txt.

# Server integration requirements

The player receives binary video messages over WebSocket. The message format must match the selected adapter; a normal webpage or video-file URL is not a WebSocket video source.

## Video stream formats

| Adapter  | Server message format                                                                                                    |
| -------- | ------------------------------------------------------------------------------------------------------------------------ |
| `annexb` | H.264/H.265 Annex B. The default can reassemble across messages; `framing: 'message'` parses each message independently. |
| `avcc`   | A complete sequence of NAL units with 4-byte big-endian length prefixes in each message.                                 |
| `auto`   | Attempts to identify Annex B or complete-message AVCC; use a custom adapter for other formats.                           |

Use `headerBytes` to skip a fixed-size private header on each message. For AVCC with one access unit per message, `ptsOffset` can read a 4-byte big-endian 90 kHz PTS from that header. Timestamps are not required for every input. See [adapter configuration](/camthink-player/en/configuration.md#adapters).

After connecting or reconnecting, the server should provide the parameter sets and a random-access keyframe needed to decode; playback waits for the required data. Test parameter-set and codec changes with the target browsers and streams. Server stream-switch behavior varies by implementation.

## Close and reconnect

By default, close codes 1000–1005 do not trigger a reconnect; code 1008 or reason `Connection replaced` marks a superseded connection. Other closures follow the retry policy. If a server uses normal close to end a short session, set `reconnectOnNormalClose: true`. See [source and reconnects](/camthink-player/en/configuration.md#source-and-reconnects).

## Audio and playback

- **Downstream audio:** send PCM S16LE data over a separate WebSocket and enable it with the source `audio` options. The sample rate must match the server.
- **Talkback:** `startTalk(url)` sends mono PCM S16LE to a separate WebSocket; the server forwards it to the target device.
- **Playback:** `mode: 'playback'` uses MSE and seeks only within buffered ranges. Browser and stream support are required.

See [frameworks and advanced usage](/camthink-player/en/integration.md) for examples and limits.
