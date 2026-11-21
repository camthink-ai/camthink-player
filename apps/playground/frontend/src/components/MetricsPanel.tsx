import { Icon } from '@iconify/react';
import { icons } from '@/lib/icons';
import type { CTStats } from '@/types';

interface MetricsPanelProps {
  stats: CTStats | null;
}

export function MetricsPanel({ stats }: MetricsPanelProps) {
  const dropRate = stats?.pipelineFramesIn ? ((stats.droppedFrames / stats.pipelineFramesIn) * 100).toFixed(1) : null;
  const metrics: Array<[string, string | number | null | undefined, string]> = [
    ['输入帧率', stats?.fps, 'FPS'],
    ['绘制 / 呈现帧率', stats?.renderedFps, 'FPS'],
    ['接收速率', stats?.bitrateKBps, 'KB/s'],
    ['消息速率', stats?.pps, '条/s'],
    ['缓冲跨度', stats?.bufferedMs == null ? null : Math.round(stats.bufferedMs), 'ms'],
    ['距缓存末尾', stats?.latencyMs == null ? null : Math.round(stats.latencyMs), 'ms'],
    ['累计丢帧', stats?.droppedFrames, '帧'],
    ['丢帧率', dropRate, '%'],
    ['距上次绘制', stats?.drawTiming?.currentGapMs == null ? null : Math.round(stats.drawTiming.currentGapMs), 'ms'],
    ['绘制间隔 P95', stats?.drawTiming?.p95GapMs == null ? null : Math.round(stats.drawTiming.p95GapMs), 'ms'],
    ['绘制停顿次数', stats?.drawTiming?.stalls, '次'],
    ['WASM 解码错误', stats?.decodeErrors, '次'],
    ['重连次数', stats?.reconnects, '次'],
    ['路径切换', stats?.fallbacks, '次'],
  ];
  return (
<section className="panel metrics">
    <div className="metrics-head"><div><Icon icon={icons.activity} /><h2>实时指标</h2></div><span>实时更新 <i /></span></div>
    <div className="metric-grid">{metrics.map(([name, value, unit]) => <div className="metric" key={name}><span>{name}</span><div>{value ?? '—'} <small>{unit}</small></div></div>)}</div>
    {(stats?.wasmDrops || stats?.wasmPerf) && (
<details className="metrics-details">
      <summary>WASM 诊断</summary>
      {stats.wasmDrops && <p>丢帧：等待关键帧 {stats.wasmDrops.waitingForKeyframe} · 队列积压 {stats.wasmDrops.queueOverflow} · 呈现调度 {stats.wasmDrops.presentation ?? '—'} · 等待配置 {stats.wasmDrops.beforeConfiguration} · 暂停 {stats.wasmDrops.suspended}</p>}
      {stats.wasmPerf && <p>累计平均：内核 {stats.wasmPerf.decodeMs?.toFixed(1) ?? '—'} ms · 往返 {stats.wasmPerf.roundTripMs?.toFixed(1) ?? '—'} ms · 绘制调用 {stats.wasmPerf.renderMs?.toFixed(1) ?? '—'} ms<br />队列 {stats.wasmPerf.queue}（峰值 {stats.wasmPerf.peakQueue}）· 初始化 {stats.wasmPerf.initMs?.toFixed(0) ?? '—'} ms · 样本 {stats.wasmPerf.samples}</p>}
      {stats.wasmPerf && <p>最近 60 个解码请求：平均 {stats.wasmPerf.recentDecodeMs?.toFixed(1) ?? '—'} ms · P95 {stats.wasmPerf.recentDecodeP95Ms?.toFixed(1) ?? '—'} ms · 实际线程 {stats.wasmPerf.threads == null ? '—' : stats.wasmPerf.threads > 1 ? stats.wasmPerf.threads : '单线程'}</p>}
      {stats.wasmPresentation && <p>呈现队列 {stats.wasmPresentation.queued} · 下帧等待 {stats.wasmPresentation.nextInMs == null ? '—' : Math.max(0, Math.round(stats.wasmPresentation.nextInMs))} ms · 时间轴重置 {stats.wasmPresentation.resets}</p>}
</details>
)}
    <details className="metrics-details">
      <summary>指标说明</summary>
      <p>数据来自第 1 路；路径切换次数包含初始选择。</p>
      <p>丢帧率为当前管道丢帧数除以输入访问单元数，重建管道后重置，不含传输丢失。</p>
      <p>绘制间隔 P95 为最近 5 秒已完成间隔的第 95 百分位；停顿统计超过 200 ms 的已完成间隔，暂停不计入，低帧率流可能自然超过阈值。Canvas 绘制调用不代表 GPU 完成或屏幕呈现；MSE 帧率使用视频呈现回调，旧浏览器使用播放质量计数估算，MSE 不提供绘制间隔。</p>
      <p>距缓存末尾仅适用于 MSE，不代表端到端延迟。</p>
    </details>
</section>
);
}
