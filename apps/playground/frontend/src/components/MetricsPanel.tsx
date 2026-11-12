import { Icon } from '@iconify/react';
import { icons } from '@/lib/icons';
import type { CKStats } from '@/types';

interface MetricsPanelProps {
  stats: CKStats | null;
  first: number | null;
}

export function MetricsPanel({ stats, first }: MetricsPanelProps) {
  const metrics: Array<[string, number | null | undefined, string]> = [
    ['输入帧率', stats?.fps, 'FPS'],
    ['渲染帧率', stats?.renderedFps, 'FPS'],
    ['接收速率', stats?.bitrateKBps, 'KB/s'],
    ['消息速率', stats?.pps, '条/s'],
    ['累计接收', stats?.bytes == null ? null : Math.round(stats.bytes / 1024), 'KiB'],
    ['缓冲跨度', stats?.bufferedMs == null ? null : Math.round(stats.bufferedMs), 'ms'],
    ['距缓存末尾', stats?.latencyMs == null ? null : Math.round(stats.latencyMs), 'ms'],
    ['累计丢帧', stats?.droppedFrames, '帧'],
    ['重连次数', stats?.reconnects, '次'],
    ['路径切换', stats?.fallbacks, '次'],
    ['首帧事件', first, 'ms'],
  ];
  return <section className="panel metrics">
    <div className="metrics-head"><div><Icon icon={icons.activity} /><h2>实时指标</h2></div><span>实时更新 <i /></span></div>
    <div className="metric-grid">{metrics.map(([name, value, unit]) => <div className="metric" key={name}><span>{name}</span><div>{value ?? '—'} <small>{unit}</small></div></div>)}</div>
    {stats?.wasmDrops && <p className="field-hint">WASM 丢帧原因：等待关键帧 {stats.wasmDrops.waitingForKeyframe} · 队列积压 {stats.wasmDrops.queueOverflow} · 等待配置 {stats.wasmDrops.beforeConfiguration} · 暂停 {stats.wasmDrops.suspended}</p>}
    {stats?.wasmPerf && <p className="field-hint">WASM 性能（本次累计平均）：内核 {stats.wasmPerf.decodeMs?.toFixed(1) ?? '—'} ms · 往返 {stats.wasmPerf.roundTripMs?.toFixed(1) ?? '—'} ms · 渲染调用 {stats.wasmPerf.renderMs?.toFixed(1) ?? '—'} ms · 队列 {stats.wasmPerf.queue}（峰值 {stats.wasmPerf.peakQueue}）· 初始化 {stats.wasmPerf.initMs?.toFixed(0) ?? '—'} ms · 样本 {stats.wasmPerf.samples}。渲染调用时间不含 GPU 完成时间。</p>}
    <p className="field-hint">距缓存末尾：MSE 中缓存末尾与播放位置的差值，约每秒采样；不含采集、编码和传输延迟。WebCodecs / WASM 暂无此值。</p>
    <div className="metrics-foot"><span>首帧事件从点击开始测试计算，并非端到端延迟</span><span>路径切换计数包含初始路径选择；数据来自第 1 路播放器</span></div>
  </section>;
}
