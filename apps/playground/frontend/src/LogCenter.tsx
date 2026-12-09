import { useCallback, useEffect, useMemo, useState } from 'react';
import { Icon } from '@iconify/react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { downloadJSON } from '@/lib/download';
import { icon } from '@/lib/icons';
import type { FrameLogResponse, FrameRow, LogCategory, LogEntry, LogRecordItem, RecordItem, StatsRecordItem } from '@/types';
import type { CTStats } from '@camthink/player';

const PAGE_SIZE = 50;
const PREVIEW_LIMIT = 5000;
const recordKeys = new WeakMap<LogRecordItem | StatsRecordItem, number>();
let nextRecordKey = 0;
const recordKey = (row: LogRecordItem | StatsRecordItem): number => {
  let key = recordKeys.get(row);
  if (key === undefined) { key = nextRecordKey++; recordKeys.set(row, key); }
  return key;
};
const kindNames: Record<LogCategory, string> = { connection: '连接与状态', fallback: '切换与降级', error: '错误', action: '测试操作' };
type LogTab = 'events' | 'metrics' | 'frames';

const timeText = (value?: string | null): string => (value ? new Date(value).toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3 }) : '—');
const val = (value: unknown): string | number => (value === null || value === undefined ? '—' : String(value));

interface LogCenterProps {
  records: { current: RecordItem[] };
  /** Event version number used only to trigger preview refreshes. */
  revision: LogEntry[];
  statsRevision: CTStats | null;
  captureId: string | null;
}

function EventRowView({ row }: { row: LogRecordItem }) {
  return (
    <tr>
      <td className="log-time">{timeText(row.time)}</td>
      <td>{kindNames[row.category] || kindNames.action}</td>
      <td><span className={`level ${row.level}`}>{row.level === 'error' ? '错误' : row.level === 'warning' ? '警告' : '信息'}</span></td>
      <td className="log-message">{row.message}{row.details ? <details className="log-details"><summary>查看详情</summary><pre>{JSON.stringify(row.details, null, 2)}</pre></details> : null}</td>
    </tr>
  );
}

function MetricRowView({ row }: { row: StatsRecordItem }) {
  const d: CTStats | undefined = row.data;
  return (
    <tr>
      <td className="log-time">{timeText(row.time)}</td>
      <td>{val(d?.state)} / {val(d?.tech)}</td>
      <td>{val(d?.codec)}</td>
      <td>{val(d?.fps)}</td>
      <td>{val(d?.bitrateKBps)}</td>
      <td>{d?.bufferedMs == null ? '—' : Math.round(d.bufferedMs)}</td>
      <td>{d?.latencyMs == null ? '—' : Math.round(d.latencyMs)}</td>
      <td>{val(d?.droppedFrames)}</td>
      <td>{val(d?.reconnects)}</td>
    </tr>
  );
}

function FrameRowView({ row }: { row: FrameRow }) {
  return (
    <tr>
      <td className="log-time">{timeText(row.time)}</td>
      <td>{row.sequence}</td>
      <td>{row.codec?.toUpperCase()}</td>
      <td>{row.keyframe ? '关键帧' : '普通帧'}</td>
      <td>{row.bytes}</td>
      <td>{row.pts90k}</td>
      <td>{row.nalTypes?.join(', ')}</td>
      <td>{row.outcome === 'injected-drop' ? '模拟丢弃' : '发送尝试'}</td>
      <td className="log-time">{row.connectionId}</td>
    </tr>
  );
}

export function LogCenter({ records, revision, statsRevision, captureId }: LogCenterProps) {
  const [tab, setTab] = useState<LogTab>('events');
  const [category, setCategory] = useState('all');
  const [term, setTerm] = useState('');
  const [page, setPage] = useState(0);
  const [frameData, setFrameData] = useState<FrameLogResponse | null>(null);
  const [frameError, setFrameError] = useState('');
  const [loading, setLoading] = useState(false);

  const refreshFrames = useCallback(async (signal?: AbortSignal) => {
    if (!captureId) { setFrameData(null); setFrameError('当前测试没有推流端帧记录；外部 WebSocket 流不支持预览。'); return; }
    setLoading(true); setFrameError('');
    try {
      const res = await fetch(`/api/frame-log?capture=${encodeURIComponent(captureId)}`, { signal });
      if (!res.ok) throw new Error('暂无帧记录，或记录已过期。');
      const data = await res.json() as FrameLogResponse;
      if (!signal?.aborted) setFrameData(data);
    } catch (e) {
      if (!signal?.aborted) { setFrameData(null); setFrameError((e instanceof Error && e.message) || '获取帧日志失败'); }
    } finally { if (!signal?.aborted) setLoading(false); }
  }, [captureId]);

  /** Export the full streamer-side frame snapshot (same as the original top-bar "frame log": re-fetched on click, still exportable after stopping). */
  const exportFrames = useCallback(async () => {
    if (!captureId) { setFrameError('当前测试没有推流端帧记录；外部 WebSocket 流不支持导出。'); return; }
    setFrameError('');
    try {
      const res = await fetch(`/api/frame-log?capture=${encodeURIComponent(captureId)}`);
      if (!res.ok) throw new Error('暂无帧数据，或记录已过期');
      downloadJSON(await res.json(), `ck-frames-${Date.now()}.json`);
    } catch (e) { setFrameError(e instanceof Error ? e.message : '帧日志导出失败'); }
  }, [captureId]);

  useEffect(() => { setFrameData(null); setFrameError(''); if (tab !== 'frames') return; const controller = new AbortController(); refreshFrames(controller.signal); return () => controller.abort(); }, [tab, captureId, refreshFrames]);
  useEffect(() => { setPage(0); }, [tab, category, term, captureId]);

  const preview = useMemo<Array<LogRecordItem | StatsRecordItem | FrameRow>>(() => {
    // Event and metric records are retained/exported separately; limit rendering work on long tests.
    const source: Array<LogRecordItem | StatsRecordItem | FrameRow> = tab === 'frames'
      ? frameData?.frames ?? []
      : records.current.filter((row): row is LogRecordItem | StatsRecordItem => (tab === 'events' ? row.type === 'log' : row.type === 'stats')).slice(-PREVIEW_LIMIT);
    return [...source].reverse().filter(row => {
      if (tab === 'events') { const r = row as LogRecordItem; if (category !== 'all' && r.category !== category) return false; }
      if (tab === 'frames') { const r = row as FrameRow; if (category !== 'all' && (category === 'key' ? !r.keyframe : r.outcome !== category)) return false; }
      return !term.trim() || JSON.stringify(row).toLowerCase().includes(term.trim().toLowerCase());
    });
  }, [records, revision, statsRevision, tab, category, term, frameData]);

  const totalPages = Math.max(1, Math.ceil(preview.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const rows = preview.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);
  const selectTab = (value: LogTab) => { setTab(value); setCategory('all'); setTerm(''); };
  const exportCurrent = () => downloadJSON({
    exportedAt: new Date().toISOString(),
    view: tab,
    category,
    search: term,
    order: 'newest-first',
    note: tab === 'frames' ? '推流端元数据；不代表客户端收帧、解码或渲染。' : `当前筛选的预览记录，最多展示最近 ${PREVIEW_LIMIT} 条。`,
    ...(tab === 'frames' ? { capturedAt: frameData?.capturedAt, omitted: frameData?.omitted } : {}),
    records: preview,
  }, `ck-${tab}-preview-${Date.now()}.json`);
  const filterOptions: Array<[string, string]> = tab === 'events'
    ? [['all', '全部类别'], ['connection', '连接与状态'], ['fallback', '切换与降级'], ['error', '错误'], ['action', '测试操作']]
    : [['all', '全部帧'], ['key', '关键帧'], ['send-attempt', '发送尝试'], ['injected-drop', '模拟丢帧']];

  return (
    <section id="log-center" className="panel log-center" aria-label="日志中心">
      <div className="panel-heading"><div><span className="heading-icon"><Icon icon={icon('terminal')} /></span><h2>日志中心</h2></div><span className="heading-code">预览与筛选</span></div>
      <div className="log-toolbar">
        <div className="log-tabs" role="tablist" aria-label="日志类别">{([['events', '事件'], ['metrics', '指标'], ['frames', '帧数据']] as Array<[LogTab, string]>).map(([key, label]) => <button key={key} type="button" role="tab" aria-selected={tab === key} className={tab === key ? 'active' : ''} onClick={() => selectTab(key)}>{label}</button>)}</div>
        <div className="log-tools">
          {tab !== 'metrics' && <Select value={category} onValueChange={setCategory}><SelectTrigger aria-label="筛选日志类别" className="log-filter"><SelectValue /></SelectTrigger><SelectContent>{filterOptions.map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectContent></Select>}
          <Input className="log-search" aria-label="搜索日志" placeholder="搜索日志内容" value={term} onChange={e => setTerm(e.target.value)} />
          {tab === 'frames' && <Button className="button log-action" variant="secondary" onClick={() => refreshFrames()} disabled={loading}><Icon icon={icon('refresh-cw')} />刷新</Button>}
          {tab === 'frames' && <Button className="button log-action" variant="secondary" onClick={exportFrames} disabled={!captureId}><Icon icon={icon('download')} />导出帧日志</Button>}
          <Button className="button log-action" variant="secondary" onClick={exportCurrent} disabled={!preview.length}><Icon icon={icon('download')} />导出当前筛选</Button>
        </div>
      </div>
      <p className="log-scope">{tab === 'frames' ? '推流端采集的帧元数据，不代表播放器已收到、解码或渲染；点击刷新获取快照。' : tab === 'metrics' ? '播放器每秒上报的统计快照；MSE 距缓存末尾不代表端到端延迟，预览最近 5,000 条。' : '播放器状态、切换、错误和测试操作；预览最近 5,000 条。'}{tab === 'frames' && frameData && frameData.omitted > 0 ? ` 已超过记录上限，遗漏 ${frameData.omitted} 条。` : ''}</p>
      <div className="log-table-scroll">
        <table className="log-table">
          <thead>{tab === 'events' ? <tr><th>时间</th><th>类别</th><th>级别</th><th>内容</th></tr> : tab === 'metrics' ? <tr><th>时间</th><th>状态 / 路径</th><th>编码</th><th>FPS</th><th>速率 KB/s</th><th>缓冲跨度 ms</th><th>距缓存末尾 ms</th><th>丢帧</th><th>重连</th></tr> : <tr><th>时间</th><th>序号</th><th>编码</th><th>类型</th><th>大小 B</th><th>PTS / 90k</th><th>NALU 类型</th><th>结果</th><th>连接 ID</th></tr>}</thead>
          <tbody>{rows.map(row => (tab === 'events'
          ? <EventRowView key={recordKey(row as LogRecordItem)} row={row as LogRecordItem} />
          : tab === 'metrics'
            ? <MetricRowView key={recordKey(row as StatsRecordItem)} row={row as StatsRecordItem} />
            : <FrameRowView key={`${(row as FrameRow).connectionId}-${(row as FrameRow).sequence}`} row={row as FrameRow} />))}
          </tbody>
        </table>
        {!rows.length && <div className="log-no-results">{loading ? '正在获取帧记录…' : frameError && tab === 'frames' ? frameError : '没有符合条件的记录。'}</div>}
      </div>
      <div className="log-pagination">
        <span>匹配 {preview.length} 条 · 每页 {PAGE_SIZE} 条{tab === 'frames' && frameData?.capturedAt ? ` · 快照 ${timeText(frameData.capturedAt)}` : ''}</span>
        <div>
          <Button className="button" variant="secondary" disabled={safePage === 0} onClick={() => setPage(safePage - 1)}>上一页</Button>
          <span>{safePage + 1} / {totalPages}</span>
          <Button className="button" variant="secondary" disabled={safePage >= totalPages - 1} onClick={() => setPage(safePage + 1)}>下一页</Button>
        </div>
      </div>
    </section>
  );
}
