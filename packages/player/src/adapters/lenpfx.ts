/**
 * Hailo 系相机长度前缀私有封装适配器。
 *
 * 消息结构（逆向自设备 /api/v1/h264/main 实流；注意：路径名 h264，内容实为 H.265）：
 *   [0..17]  固定头：magic `ff d8 ff 00` + 帧类型/标志 + PTS×2 + 4B 保留
 *            （byte4=0x00 关键帧；byte5 bit0=含 DTS → 18 字节 V2 头，实流恒为 V2）
 *   IDR 帧：  [4B BE len][VPS][len][SPS][len][PPS] + JSON 元数据 + 0x80 + [4B BE len][IDR NAL]
 *   P  帧：   元数据区 + JSON 元数据 + 0x80 + [4B BE len][VCL NAL]
 * 特征：帧负载为单个裸 NAL（无 AnnexB 起始码，全流无起始码），
 * 尾部 `[0x80][4B BE 长度]` 恰好闭合到消息末尾；参数集仅随 IDR 带内重复。
 *
 * 每条消息 = 一帧；适配器输出规范 AnnexB AU（参数集前置于 IDR）。
 *
 * **顺序契约（实流抓包结论）**：消息按**解码序**到达（实抓乱序率 48%，组内
 * 轮转、最大回退 10 槽），头部 PTS（输出到 pts90k）是**显示序**，且 DTS 字段
 * 恒等于 PTS（不可用作解码序）。解码必须按到达序（渲染层按 PTS 重排），
 * 按 PTS 预排再解码会打断参考链（实测 48% 帧不可解码）。实际内容 ~20fps
 * 但 PTS 打在 30fps 网格上，帧率由 MediaClock 的到达节奏估计兜底。
 */

import type { EncodedFrame, SourceAdapter } from '../shared/types';
import { isHevcRap } from '../media/nalu';

const START_CODE = new Uint8Array([0, 0, 0, 1]);
const HEADER_LEN = 18;
/** 尾部负载长度上限（720p IDR 实测 ~135KB，留足余量并防垃圾值） */
const MAX_PAYLOAD = 4 * 1024 * 1024;
/** 参数集（VPS/SPS/PPS）单 NAL 长度上限 */
const MAX_PARAM_NAL = 4096;

/** 判定消息是否为本封装：magic 匹配且尾部存在 [0x80][4B 长度] 闭合。 */
export function isLenpfxMessage(m: Uint8Array): boolean {
  if (m.length < HEADER_LEN + 6) return false;
  if (m[0] !== 0xff || m[1] !== 0xd8 || m[2] !== 0xff || m[3] !== 0x00) return false;
  return findPayload(m) > 0;
}

/** 从尾部定位帧负载：最后一个满足 [0x80][4B BE len] 精确闭合的位置。 */
function findPayload(m: Uint8Array): number {
  for (let i = m.length - 5; i >= HEADER_LEN; i--) {
    if (m[i] !== 0x80) continue;
    const len = ((m[i + 1] << 24) | (m[i + 2] << 16) | (m[i + 3] << 8) | m[i + 4]) >>> 0;
    if (len > 0 && len <= MAX_PAYLOAD && i + 5 + len === m.length) return i + 5;
  }
  return -1;
}

export function createLenpfxAdapter(): SourceAdapter {
  let seq = 0;
  return {
    name: 'lenpfx',
    push(chunk: Uint8Array): EncodedFrame[] {
      if (!isLenpfxMessage(chunk)) return []; // 非本封装/残缺消息：跳过（auto 探测期消息也走此处）
      const payloadOff = findPayload(chunk);
      if (payloadOff < 0) return [];
      const nal = chunk.subarray(payloadOff);
      const nalType = (nal[0] >> 1) & 0x3f;
      if (!isHevcVclType(nalType)) return []; // 仅帧 NAL；SEI/参数集单发等场景不产出帧

      // IDR 消息头部区携带参数集（[len][VPS][len][SPS][len][PPS]），随帧带内输出
      const parts: Uint8Array[] = [];
      const nalus: EncodedFrame['nalus'] = [];
      let off = HEADER_LEN;
      while (off + 4 <= payloadOff) {
        const len = ((chunk[off] << 24) | (chunk[off + 1] << 16) | (chunk[off + 2] << 8) | chunk[off + 3]) >>> 0;
        if (len <= 0 || len > MAX_PARAM_NAL || off + 4 + len > payloadOff) break;
        const p = chunk.subarray(off + 4, off + 4 + len);
        const type = (p[0] >> 1) & 0x3f;
        if (type < 32 || type > 34) break; // 仅 VPS/SPS/PPS
        parts.push(START_CODE, p);
        nalus.push({ offset: 0, size: 4 + len, type }); // offset 在拼装时回填
        off += 4 + len;
      }
      parts.push(START_CODE, nal);

      const total = parts.reduce((s, p) => s + p.length, 0);
      const data = new Uint8Array(total);
      let pos = 0;
      for (const p of parts) {
        data.set(p, pos);
        pos += p.length;
      }
      // 回填 NAL 索引偏移
      let cur = 0;
      for (const n of nalus) {
        n.offset = cur;
        cur += n.size;
      }
      nalus.push({ offset: cur, size: 4 + nal.length, type: nalType });

      return [{
        codec: 'h265',
        data,
        nalus,
        keyframe: isHevcRap(nalType),
        // 头部 [6..10) 的 90kHz PTS = 显示序（解码序即消息到达序，见文件头注释）
        pts90k: ((chunk[6] << 24) | (chunk[7] << 16) | (chunk[8] << 8) | chunk[9]) >>> 0,
        seq: seq++,
      }];
    },
    reset() {
      seq = 0;
    },
  };
}

function isHevcVclType(type: number): boolean {
  return type <= 21; // VCL NAL（0..21）；不含 SEI/参数集/VPS 等（32+）
}
