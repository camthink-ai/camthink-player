import { useEffect, useRef, useState, type RefObject } from 'react';
import { Icon } from '@iconify/react';
import { ActionButton } from '@/components/ActionButton';
import { icons } from '@/lib/icons';
import { stateLabels } from '@/config';
import type { PlayerTimeline } from '@/lib/player';
import type { CTStats, PlayMode, TechDisplay, TestbedState } from '@/types';

interface ViewerPanelProps {
  viewRef: RefObject<HTMLDivElement | null>;
  extraViews: RefObject<Record<number, HTMLDivElement | null>>;
  channelCount: number;
  channels: Record<number, { state: string; tech?: string; fps?: number; renderedFps?: number; error?: string }>;
  state: TestbedState;
  stats: CTStats | null;
  tech: TechDisplay;
  mode: PlayMode;
  timeline: PlayerTimeline | null;
  elapsed: number;
  talking: boolean;
  onPauseResume: () => void;
  onStop: () => void;
  onSnapshot: () => void;
  onTalk: () => void;
  onSeek: (fraction: number) => void;
  onSetSpeed: (rate: number) => void;
}

const SPEEDS = [0.5, 1, 2, 4] as const;

export function ViewerPanel({ viewRef, extraViews, channelCount, channels, state, stats, tech, mode, timeline, elapsed, talking, onPauseResume, onStop, onSnapshot, onTalk, onSeek, onSetSpeed }: ViewerPanelProps) {
  const [selected, setSelected] = useState(1);
  const viewerRef = useRef<HTMLElement>(null);
  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => { setSelected(current => (current > channelCount ? 1 : current)); }, [channelCount]);
  useEffect(() => {
    const syncFullscreen = () => setFullscreen(document.fullscreenElement === viewerRef.current);
    document.addEventListener('fullscreenchange', syncFullscreen);
    return () => document.removeEventListener('fullscreenchange', syncFullscreen);
  }, []);
  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement === viewerRef.current) await document.exitFullscreen();
      else await viewerRef.current?.requestFullscreen();
    } catch (error) { console.error('切换全屏失败', error); }
  };
  const runtime = `${String(Math.floor(elapsed / 60)).padStart(2, '0')}:${String(elapsed % 60).padStart(2, '0')}`;
  const selectedState = selected === 1 ? state : channels[selected]?.state ?? 'idle';
  const selectedTech = selected === 1 ? tech : channels[selected]?.tech;
  const live = selectedState === 'playing';
  return (
<section ref={viewerRef} className={`panel viewer${channelCount === 1 ? ' single-view' : ''}`}>
    <div className="panel-heading">
      <div><span className="heading-icon"><Icon icon={icons.monitor} /></span><h2>实时预览</h2><span className="live-tag"><i /> {live ? 'LIVE' : 'PREVIEW'}</span></div>
      <div className="viewer-meta"><span>第 {selected} 路</span><b>/</b><span>{selectedTech?.toUpperCase() || '--'}</span>{selected === 1 && <><b>/</b><span>{stats?.codec?.toUpperCase() || '--'}</span></>}</div>
    </div>
    <div className={`preview-grid${channelCount === 1 ? ' single' : ''}`}>
      {Array.from({ length: channelCount }, (_, i) => i + 1).map(channel => {
        const channelState = channel === 1 ? state : channels[channel]?.state ?? 'idle';
        const showEmpty = !['playing', 'paused', 'degraded'].includes(channelState);
        const detail = channel === 1 ? undefined : channels[channel];
        const renderedFps = channel === 1 ? stats?.renderedFps : detail?.renderedFps;
        return (
<div key={channel} className={`preview-tile${channel === selected ? ' selected' : ''}`}>
          <div className="preview-target" ref={channel === 1 ? viewRef : el => { extraViews.current[channel] = el; }} />
          {showEmpty && <div className="preview-empty"><Icon icon={icons.scanLine} /><span>{channelState === 'connecting' || channelState === 'buffering' ? '正在等待画面' : detail?.error || '暂无预览画面'}</span></div>}
          {!showEmpty && <div className="preview-fps" title="Canvas 为每秒绘制调用次数；MSE 为视频呈现帧率（旧浏览器使用播放质量计数估算）">绘制 {renderedFps ?? '—'} FPS</div>}
          {channelCount > 1 && (
<button type="button" className="preview-select" aria-label={`放大第 ${channel} 路`} aria-pressed={channel === selected} onClick={() => setSelected(channel)}>
            <span>第 {channel} 路</span><span>{stateLabels[channelState as TestbedState] || channelState}{detail?.error ? ` · ${detail.error}` : ''}</span>
</button>
)}
</div>
);
      })}
    </div>
    {mode === 'playback' && timeline && (
<div className="playback">
      <label>回放进度 {(timeline.positionMs / 1000).toFixed(1)}s / {((timeline.durationMs ?? 0) / 1000).toFixed(1)}s
        <input type="range" min="0" max="1000" value={timeline.durationMs ? Math.round((timeline.positionMs / timeline.durationMs) * 1000) : 0} onChange={e => onSeek(Number(e.target.value) / 1000)} />
      </label>
      {SPEEDS.map(rate => <ActionButton key={rate} onClick={() => onSetSpeed(rate)}>{rate}×</ActionButton>)}
</div>
)}
    <div className="controls">
      <div className="control-left">
        <ActionButton icon={state === 'paused' ? icons.play : icons.pause} onClick={onPauseResume}>{state === 'paused' ? '恢复' : '暂停'}</ActionButton>
        <ActionButton icon={icons.square} onClick={onStop}>停止</ActionButton>
        <div className="control-divider" />
        <ActionButton icon={icons.camera} onClick={onSnapshot}>截图</ActionButton>
        <ActionButton icon={icons.mic} onClick={onTalk}>{talking ? '停止对讲' : '开始对讲'}</ActionButton>
        <ActionButton icon={fullscreen ? icons.minimize : icons.maximize} onClick={toggleFullscreen} aria-label={fullscreen ? '退出全屏' : '全屏'} title={fullscreen ? '退出全屏' : '全屏'} />
      </div>
      <div className="runtime"><span>运行时间</span><strong>{runtime}</strong></div>
    </div>
</section>
);
}
