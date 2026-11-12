import { useEffect, useRef, useState } from 'react';
import { Link, Route, Routes, useLocation } from 'react-router';
import { ConfigPanel } from '@/components/ConfigPanel';
import { MetricsPanel } from '@/components/MetricsPanel';
import { TopBar } from '@/components/TopBar';
import { ViewerPanel } from '@/components/ViewerPanel';
import { DevicePanel } from '@/components/DevicePanel';
import { AdvancedPanel, type AdvancedConfig } from '@/components/AdvancedPanel';
import { createDefaultConfig, stateLabels } from '@/config';
import { HevcJsExperimental } from '@/lib/hevcjs-player';
import { createPlaygroundAdapter } from '@/lib/playground-adapter';
import { loadPlayer, type PlayerModule, type PlayerTimeline } from '@/lib/player';
import { errText } from '@/lib/utils';
import { LogCenter } from '@/LogCenter';
import type { CKStats, LogEntry, PlayConfigRecordItem, RecordItem, TechDisplay, TestbedConfig, TestbedState } from '@/types';
import type { CKPlayer } from 'player';

const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
const query = new URLSearchParams(location.search);

export function App() {
  const location = useLocation();
  const isTestPage = location.pathname === '/' || location.pathname === '/index.html';
  const [cfg, setCfg] = useState<TestbedConfig>(() => createDefaultConfig(query));
  const [devices, setDevices] = useState<string[]>([]);
  const [cameraHint, setCameraHint] = useState('正在查找摄像头…');
  const [state, setState] = useState<TestbedState>('idle');
  const [stats, setStats] = useState<CKStats | null>(null);
  const [first, setFirst] = useState<number | null>(null);
  const [tech, setTech] = useState<TechDisplay>('auto');
  const [events, setEvents] = useState<LogEntry[]>([]);
  const [elapsed, setElapsed] = useState(0);
  const [talking, setTalking] = useState(false);
  const [timeline, setTimeline] = useState<PlayerTimeline | null>(null);
  const [channelCount, setChannelCount] = useState(1);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarTab, setSidebarTab] = useState<'config' | 'metrics' | 'advanced'>('config');
  const [advanced, setAdvanced] = useState<AdvancedConfig>(() => ({ audioUrl: `${proto}//${window.location.host}/audio/stream`, audioRate: '48000', sync: true, maxDrift: '150', talkUrl: `${proto}//${window.location.host}/audio/talk`, talkRate: '48000', talkChunk: '100', reconnectDelay: '1000', reconnectMaxDelay: '10000', reconnectJitter: '300', reconnectWindow: '300000', reconnectAttempts: '10', reconnectNormal: query.get('reconnect') === '1', allowStreamFallback: true, allowWasmFallback: true, maxRestarts: '3', wasmThreads: '0' }));
  const [startError, setStartError] = useState('');
  const updateAdvanced = <K extends keyof AdvancedConfig>(key: K, value: AdvancedConfig[K]) => setAdvanced(current => ({ ...current, [key]: value }));
  const [channels, setChannels] = useState<Record<number, { state: string; tech?: string; fps?: number; renderedFps?: number; error?: string }>>({});
  const extraPlayers = useRef<CKPlayer[]>([]);
  const extraViews = useRef<Record<number, HTMLDivElement | null>>({});
  const instance = useRef<CKPlayer | null>(null);
  const hevcjs = useRef<HevcJsExperimental | null>(null);
  const view = useRef<HTMLDivElement | null>(null);
  const records = useRef<RecordItem[]>([]);
  const capture = useRef<string | null>(null);
  const start = useRef(0);
  const firstSeen = useRef(false);
  const generation = useRef(0);
  const talkingRef = useRef(false);

  const update = <K extends keyof TestbedConfig>(key: K, value: TestbedConfig[K]) => setCfg(c => ({ ...c, [key]: value }));

  const log = (message: string, level: LogEntry['level'] = 'info', category: LogEntry['category'] = 'action', details?: unknown) => {
    const item: LogEntry = { time: new Date().toISOString(), message, level, category, ...(details !== undefined ? { details } : {}) };
    records.current.push({ type: 'log', ...item });
    if (records.current.length > 100000) records.current.shift();
    setEvents(e => [item, ...e].slice(0, 200));
  };

  async function cameras() {
    try {
      const response = await fetch('/api/cameras');
      if (!response.ok) throw Error('设备列表不可用');
      const data = await response.json() as { cameras: string[] };
      setDevices(data.cameras);
      setCameraHint(data.cameras.length ? `检测到 ${data.cameras.length} 个设备` : '未发现摄像头，请检查连接');
      if (data.cameras.length === 1) setCfg(c => ({ ...c, device: c.device || data.cameras[0] }));
    } catch (e) { setCameraHint('设备检测失败，可手动填写名称'); log(`摄像头检测失败：${errText(e)}`, 'error'); }
  }

  useEffect(() => {
    cameras();
    return () => { generation.current++; instance.current?.destroy(); extraPlayers.current.forEach(p => p.destroy()); extraPlayers.current = []; instance.current = null; };
  }, []);

  useEffect(() => {
    if (!start.current || state === 'idle') return;
    const id = setInterval(() => {
      setElapsed(Math.floor((performance.now() - start.current) / 1000));
      if (instance.current && cfg.mode === 'playback') setTimeline(instance.current.getTimeline());
    }, 1000);
    return () => clearInterval(id);
  }, [state, cfg.mode]);

  function stop() {
    generation.current++;
    hevcjs.current?.destroy();
    hevcjs.current = null;
    const old = instance.current;
    instance.current = null;
    if (old) { if (talkingRef.current) old.stopTalk(); old.destroy(); }
    extraPlayers.current.forEach(p => p.destroy());
    extraPlayers.current = [];
    setChannels({});
    talkingRef.current = false;
    setTalking(false);
    setState('idle');
    setTimeline(null);
  }

  async function begin() {
    setStartError('');
    let url: URL;
    try {
      for (const [name, value, min] of [['音频采样率', advanced.audioRate, 1], ['同步阈值', advanced.maxDrift, 0], ['重连初始延迟', advanced.reconnectDelay, 0], ['重连最大延迟', advanced.reconnectMaxDelay, 0], ['重连随机抖动', advanced.reconnectJitter, 0], ['重试窗口', advanced.reconnectWindow, 1], ['最大重试次数', advanced.reconnectAttempts, 0], ['最大重启次数', advanced.maxRestarts, 0], ['WASM 线程数', advanced.wasmThreads, 0]] as const) {
        if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < min) throw Error(`${name}须为不小于 ${min} 的整数`);
      }
      if (Number(advanced.reconnectMaxDelay) < Number(advanced.reconnectDelay)) throw Error('重连最大延迟不能小于初始延迟');
      if (cfg.audio && !['ws:', 'wss:'].includes(new URL(advanced.audioUrl).protocol)) throw Error('请输入有效的音频 WebSocket 地址');
      if (cfg.source !== 'dump' && cfg.mode === 'playback') throw Error('实时编码源不支持回放，请选择裸流输入');
      if (cfg.source === 'camera' && !cfg.device.trim()) throw Error('请选择摄像头名称');
      if (cfg.source === 'dump' && (!/^\d+$/.test(cfg.headerBytes) || Number(cfg.headerBytes) > 65536)) throw Error('帧头字节数须为 0 至 65536 的整数');
      url = cfg.source === 'dump' ? new URL(cfg.url) : new URL(`${proto}//${window.location.host}/live`);
      if (!['ws:', 'wss:'].includes(url.protocol)) throw Error('请输入有效的 ws 或 wss 地址');
      if (cfg.source !== 'dump') for (const [k, v] of Object.entries({ source: cfg.source, device: cfg.device, file: cfg.file, codec: cfg.codec, width: cfg.width, height: cfg.height, fps: cfg.fps, bitrate: cfg.bitrate, gop: cfg.gop, dropEvery: cfg.dropEvery, disconnectAfter: cfg.disconnectAfter })) url.searchParams.set(k, v);
      // Only control protocol parameters for streams generated by this testbed.
      // External device URLs may interpret additional or modified parameters differently.
      if (url.host === window.location.host && ['/live', '/stream'].includes(url.pathname)) {
        url.searchParams.set('adapter', cfg.adapter === 'auto' ? 'annexb' : cfg.adapter);
        if (cfg.mode === 'playback') url.searchParams.set('mode', 'playback'); else url.searchParams.delete('mode');
      }
    } catch (e) { setStartError(errText(e)); log(errText(e), 'error'); return; }
    const pending = ++generation.current;
    let playerModule: PlayerModule;
    try { playerModule = await loadPlayer(); } catch (e) { log(`播放器加载失败：${errText(e)}`, 'error'); return; }
    if (pending !== generation.current) return;
    stop();
    capture.current = null;
    const local = url.host === window.location.host && ['/live', '/stream'].includes(url.pathname);
    if (cfg.recordFrames && local) { capture.current = crypto.randomUUID(); url.searchParams.set('capture', capture.current); }
    else { if (local) url.searchParams.delete('capture'); if (cfg.recordFrames && !local) log('外部流不经过本机推流端，无法记录帧元数据。', 'warning'); }
    start.current = performance.now();
    firstSeen.current = false;
    setFirst(null); setElapsed(0); setStats(null); setTech(cfg.tech);
    const run = ++generation.current;

    // ---- hevc.js 实验路径：WS → player 适配层（解私有帧头）→ hevc.js 解码 worker → WebGL ----
    if (cfg.tech === 'hevcjs') {
      if (cfg.source !== 'dump' && cfg.codec !== 'h265') { log('hevc.js 实验路径仅支持 H.265，请把视频编码切到 H.265', 'error'); return; }
      if (channelCount > 1) log('hevc.js 实验路径仅单路（第 1 路）', 'warning');
      // 适配器与主路径同一套：/live 强制 AnnexB；dump/自定义地址按配置（含私有帧头字节数，auto 可自动识别）
      let adapterSpec: { name: string; options?: Record<string, unknown> };
      if (url.host === window.location.host && url.pathname === '/live') {
        url.searchParams.set('adapter', 'annexb');
        adapterSpec = { name: 'annexb' };
      } else {
        adapterSpec = cfg.source === 'dump' && Number(cfg.headerBytes) > 0
          ? { name: cfg.adapter, options: { headerBytes: Number(cfg.headerBytes) } }
          : { name: cfg.adapter };
      }
      const adapter = adapterSpec.name === 'lenpfx' || adapterSpec.name === 'auto'
        ? createPlaygroundAdapter(() => playerModule.createAutoAdapter(), adapterSpec.name, Number(adapterSpec.options?.headerBytes ?? 0))
        : playerModule.createBuiltinAdapter(adapterSpec);
      if (!adapter) { log(`适配器不可用：${adapterSpec.name}`, 'error'); return; }
      const ctl = new HevcJsExperimental(view.current!, url.toString(), adapter, {
        onState: s => {
          if (run !== generation.current) return;
          setState(s);
          if (s === 'playing' && !firstSeen.current) { firstSeen.current = true; setFirst(Math.round(performance.now() - start.current)); }
          log(`[hevc.js] 状态：${stateLabels[s] || s}`, s === 'error' ? 'error' : 'info', 'connection');
        },
        onFirstFrame: () => { if (run === generation.current && !firstSeen.current) { firstSeen.current = true; setFirst(Math.round(performance.now() - start.current)); } },
        onStats: s => {
          if (run === generation.current) { setStats(s); records.current.push({ type: 'stats', time: new Date().toISOString(), data: s }); }
        },
        onError: message => { if (run === generation.current) log(`[hevc.js] ${message}`, 'error', 'error'); },
      });
      hevcjs.current = ctl;
      records.current.push({ type: 'play-config', time: new Date().toISOString(), data: { source: cfg.source, codec: cfg.codec, adapter: 'annexb', tech: 'hevcjs', mode: cfg.mode, width: cfg.width, height: cfg.height, fps: cfg.fps, gop: cfg.gop, dropEvery: cfg.dropEvery, disconnectAfter: cfg.disconnectAfter } } satisfies PlayConfigRecordItem);
      log(`开始测试（hevc.js 实验路径）：${cfg.source} / annexb / h265`);
      await ctl.start();
      return;
    }

    const headerBytes = cfg.source === 'dump' ? Number(cfg.headerBytes) : 0;
    const adapter = cfg.adapter === 'auto' || cfg.adapter === 'lenpfx'
      ? async () => createPlaygroundAdapter(() => playerModule.createAutoAdapter(), cfg.adapter as 'auto' | 'lenpfx', headerBytes)
      : headerBytes > 0 ? { name: cfg.adapter, options: { headerBytes } } : cfg.adapter;
    const playerOptions = { latency: cfg.latency, logLevel: 'debug' as const, fallback: { allowStreamFallback: advanced.allowStreamFallback, allowQualityFallback: advanced.allowWasmFallback, maxInternalRestarts: Number(advanced.maxRestarts), ...(cfg.tech === 'auto' ? {} : { techChain: [cfg.tech] }) }, wasm: { threads: Number(advanced.wasmThreads) } };
    const reconnect = { baseDelayMs: Number(advanced.reconnectDelay), maxDelayMs: Number(advanced.reconnectMaxDelay), jitterMs: Number(advanced.reconnectJitter), windowMs: Number(advanced.reconnectWindow), maxAttempts: Number(advanced.reconnectAttempts), reconnectOnNormalClose: advanced.reconnectNormal };
    const p = playerModule.createPlayer(playerOptions).attach(view.current!);
    instance.current = p;
    p.on('state', s => {
      if (run !== generation.current) return;
      setState(s.state);
      if (s.tech) setTech(s.tech);
      if (s.state === 'playing' && !firstSeen.current) { firstSeen.current = true; setFirst(Math.round(performance.now() - start.current)); }
      log(`状态：${stateLabels[s.state] || s.state}${s.tech ? ' · ' + s.tech : ''}${s.detail ? ' · ' + s.detail : ''}`, s.state === 'error' ? 'error' : 'info', 'connection', { state: s.state, tech: s.tech, detail: s.detail });
    });
    p.on('stats', s => {
      if (run !== generation.current) return;
      setStats(s);
      records.current.push({ type: 'stats', time: new Date().toISOString(), data: s });
      if (records.current.length > 100000) records.current.shift();
    });
    p.on('fallback', f => { if (run === generation.current) log(`路径切换：${f.from || '初始'} → ${f.to} · ${f.reason}`, f.from ? 'warning' : 'info', 'fallback', f); });
    p.on('error', e => {
      if (run === generation.current) log(`错误：${e.code}${e.detail !== undefined ? ' · ' + (typeof e.detail === 'string' ? e.detail : JSON.stringify(e.detail)).slice(0, 220) : ''}`, e.fatal ? 'error' : 'warning', 'error', { code: e.code, fatal: e.fatal, tech: e.tech, detail: e.detail, recovery: e.recovery });
    });
    p.on('request-stream', req => {
      if (run === generation.current) { log(`收到 ${req.codec} 切流请求；测试台未连接真实切流接口，已拒绝。`, 'warning', 'fallback', { codec: req.codec, reason: req.reason }); p.respondStreamChange({ accepted: false }); }
    });
    records.current.push({ type: 'play-config', time: new Date().toISOString(), data: { source: cfg.source, headerBytes, codec: cfg.source === 'dump' ? 'auto' : cfg.codec, adapter: cfg.adapter, tech: cfg.tech, mode: cfg.mode, width: cfg.width, height: cfg.height, fps: cfg.fps, gop: cfg.gop, dropEvery: cfg.dropEvery, disconnectAfter: cfg.disconnectAfter } } satisfies PlayConfigRecordItem);
    log(`开始测试：${cfg.source} / ${cfg.adapter} / ${cfg.tech} / ${channelCount} 路 / 帧头 ${headerBytes} 字节`);
    for (let channel = 2; channel <= channelCount; channel++) {
      const target = extraViews.current[channel];
      if (!target) continue;
      const extra = playerModule.createPlayer(playerOptions).attach(target);
      extraPlayers.current.push(extra);
      const patch = (value: Partial<{ state: string; tech: string; fps: number; renderedFps: number; error: string }>) => {
        if (run === generation.current) setChannels(current => ({ ...current, [channel]: { ...current[channel], ...value, state: value.state ?? current[channel]?.state ?? 'connecting' } }));
      };
      patch({ state: 'connecting' });
      extra.on('state', s => patch({ state: s.state, ...(s.tech ? { tech: s.tech } : {}) }));
      extra.on('stats', s => patch({ fps: s.fps, renderedFps: s.renderedFps ?? undefined }));
      extra.on('error', e => { patch({ error: e.code }); log(`第 ${channel} 路错误：${e.code}`, e.fatal ? 'error' : 'warning', 'error'); });
      extra.on('request-stream', () => extra.respondStreamChange({ accepted: false }));
      const extraUrl = new URL(url);
      if (local) extraUrl.searchParams.delete('capture');
      void extra.play({ transport: { type: 'ws', url: extraUrl.toString(), reconnect }, adapter, mode: cfg.mode })
        .catch(e => { patch({ state: 'error', error: errText(e) }); log(`第 ${channel} 路启动失败：${errText(e)}`, 'error'); });
    }
    try {
      await p.play({
        transport: { type: 'ws', url: url.toString(), reconnect },
        adapter,
        mode: cfg.mode,
        ...(cfg.audio ? { audio: { url: advanced.audioUrl, sampleRate: Number(advanced.audioRate), sync: advanced.sync ? { maxDriftMs: Number(advanced.maxDrift) } : false as const } } : {}),
      });
    } catch (e) { if (run === generation.current) log(`启动失败：${errText(e)}`, 'error'); }
  }

  async function snapshot() {
    if (!instance.current) { log('请先开始播放', 'warning'); return; }
    try {
      const blob = await instance.current.snapshot();
      const u = URL.createObjectURL(blob), a = document.createElement('a');
      a.href = u; a.download = `ck-${Date.now()}.png`; a.click();
      setTimeout(() => URL.revokeObjectURL(u), 1000);
      log('已保存截图');
    } catch (e) { log(`截图失败：${errText(e)}`, 'error'); }
  }

  async function talk() {
    const p = instance.current;
    if (!p) { log('请先开始播放', 'warning'); return; }
    try {
      if (talkingRef.current) { p.stopTalk(); talkingRef.current = false; setTalking(false); log('已停止对讲'); }
      else {
        const talkUrl = new URL(advanced.talkUrl);
        if (!['ws:', 'wss:'].includes(talkUrl.protocol)) throw Error('请输入有效的对讲 WebSocket 地址');
        for (const [name, value] of [['对讲采样率', advanced.talkRate], ['对讲分块时长', advanced.talkChunk]] as const) {
          if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 1) throw Error(`${name}须为正整数`);
        }
        if (Number(advanced.talkRate) < 8000 || Number(advanced.talkRate) > 96000) throw Error('对讲采样率须为 8000 至 96000 Hz');
        if (Number(advanced.talkChunk) < 10 || Number(advanced.talkChunk) > 1000) throw Error('对讲分块时长须为 10 至 1000 ms');
        await p.startTalk(talkUrl.toString(), { sampleRate: Number(advanced.talkRate), chunkMs: Number(advanced.talkChunk) });
        if (instance.current !== p) { p.stopTalk(); return; }
        talkingRef.current = true; setTalking(true); log('已开始对讲');
      }
    } catch (e) { log(`对讲失败：${errText(e)}`, 'error'); }
  }

  return <>
    <TopBar state={state} />
    <main className={`main${isTestPage ? '' : ' session-background'}`} aria-hidden={!isTestPage} inert={!isTestPage}>
      <div className={`workgrid${sidebarOpen ? '' : ' sidebar-collapsed'}`}>
        <aside className="work-sidebar" aria-label="测试面板">
          <div className="sidebar-toolbar">
            <div className="sidebar-tabs" aria-label="选择面板" inert={!sidebarOpen}>
              {([['config', '测试配置'], ['advanced', '高级配置'], ['metrics', '运行状态']] as const).map(([key, label]) => <button type="button" key={key} aria-pressed={sidebarTab === key} onClick={() => setSidebarTab(key)}>{label}</button>)}
            </div>
            <button type="button" className="sidebar-toggle" aria-label={sidebarOpen ? '收起左侧面板' : '展开左侧面板'} aria-expanded={sidebarOpen} title={sidebarOpen ? '收起面板' : '展开面板'} onClick={() => setSidebarOpen(open => !open)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4.5h14a1.5 1.5 0 0 1 1.5 1.5v12a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 18V6A1.5 1.5 0 0 1 5 4.5ZM9 5v14M15.5 9l-3 3 3 3" /></svg></button>
          </div>
          <div className="sidebar-content" inert={!sidebarOpen}>
          {startError && <p className="start-error" role="alert">启动失败：{startError}</p>}
          <div hidden={sidebarTab !== 'config'}><ConfigPanel cfg={cfg} update={update} devices={devices} cameraHint={cameraHint} onRefreshCameras={cameras} onBegin={begin} channelCount={channelCount} onChannelCount={count => { stop(); setChannelCount(count); }} /></div>
          <div hidden={sidebarTab !== 'metrics'} className="status-panels"><MetricsPanel stats={stats} first={first} /><DevicePanel /></div>
          <div hidden={sidebarTab !== 'advanced'}><AdvancedPanel cfg={advanced} update={updateAdvanced} /></div>
          </div>
        </aside>
        <div className="workspace">
          <ViewerPanel
            viewRef={view}
            extraViews={extraViews}
            channelCount={channelCount}
            channels={channels}
            state={state}
            stats={stats}
            tech={tech}
            mode={cfg.mode}
            timeline={timeline}
            elapsed={elapsed}
            talking={talking}
            onPauseResume={() => { if (!instance.current) return; state === 'paused' ? instance.current.resume() : instance.current.pause(); }}
            onStop={() => { stop(); log('测试已停止'); }}
            onSnapshot={snapshot}
            onTalk={talk}
            onSeek={fraction => instance.current?.seek(fraction * ((timeline?.durationMs ?? 0) / 1000))}
            onSetSpeed={rate => { instance.current?.setSpeed(rate); log(`回放速度 ${rate}×`); }}
          />
        </div>
      </div>
    </main>
    <Routes>
      <Route path="/" element={null} /><Route path="/index.html" element={null} />
      <Route path="/logs" element={<main className="main logs-page">
        <div className="logs-page-head">
          <div>
            <Link className="back-link" to={{ pathname: '/', search: location.search }}>← 返回播放测试</Link>
          </div>
        </div>
        <LogCenter records={records} revision={events} statsRevision={stats} captureId={capture.current} />
      </main>} />
      <Route path="*" element={<main className="main logs-page"><h1>页面不存在</h1><Link className="back-link" to="/">返回播放测试</Link></main>} />
    </Routes>
  </>;
}
