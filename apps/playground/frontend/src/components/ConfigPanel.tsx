import { useState } from 'react';
import { Icon } from '@iconify/react';
import { ActionButton } from '@/components/ActionButton';
import { Field } from '@/components/Field';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { adapterOptions, codecOptions, latencyOptions, modeOptions, selectLabels, sourceOptions, techOptions } from '@/config';
import { icons } from '@/lib/icons';
import type { NumberKey, SelectKey, TestbedConfig } from '@/types';

export type UpdateConfig = <K extends keyof TestbedConfig>(key: K, value: TestbedConfig[K]) => void;

interface ConfigPanelProps {
  cfg: TestbedConfig;
  update: UpdateConfig;
  devices: string[];
  cameraHint: string;
  onRefreshCameras: () => void;
  onBegin: () => void;
  channelCount: number;
  onChannelCount: (count: number) => void;
}

export function ConfigPanel({ cfg, update, devices, cameraHint, onRefreshCameras, onBegin, channelCount, onChannelCount }: ConfigPanelProps) {
  const [channelDraft, setChannelDraft] = useState(String(channelCount));
  const commitChannelCount = () => {
    const value = Number(channelDraft);
    const count = channelDraft.trim() && Number.isFinite(value) ? Math.max(1, Math.min(8, Math.trunc(value))) : 1;
    setChannelDraft(String(count));
    if (count !== channelCount) onChannelCount(count);
  };
  const select = <K extends SelectKey>(key: K, options: ReadonlyArray<readonly [TestbedConfig[K], string]>) => (
    <Select value={cfg[key]} onValueChange={value => update(key, value as TestbedConfig[K])}>
      <SelectTrigger aria-label={selectLabels[key]}><SelectValue /></SelectTrigger>
      <SelectContent>{options.map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectContent>
    </Select>
  );
  const number = (key: NumberKey, min: number, max: number) => <Input type="number" min={min} max={max} value={cfg[key]} onChange={e => update(key, e.target.value)} />;

  return (
    <aside className="config panel">
      <div className="panel-heading">
        <div><span className="heading-icon"><Icon icon={icons.settings2} /></span><h2>测试配置</h2></div>
        <span className="heading-code">输入与播放</span>
      </div>
      <div className="config-body">
        <div className="section-title"><span>01</span> 输入源</div>
        <Field label="输入类型">{select('source', sourceOptions)}</Field>
        {cfg.source === 'camera' && (
        <>
          <Field label="摄像头">
            <div className="input-action">
              <Input list="cameras" value={cfg.device} onChange={e => update('device', e.target.value)} placeholder="选择或输入设备名称" />
              <button className="icon-button" onClick={onRefreshCameras} title="刷新设备" aria-label="刷新设备"><Icon icon={icons.refreshCw} /></button>
            </div>
            <datalist id="cameras">{devices.map(d => <option key={d} value={d}>{d}</option>)}</datalist>
          </Field>
          <div className="field-hint">{cameraHint}</div>
        </>
)}
        {cfg.source === 'file' && (
        <>
          <Field label="输入文件名"><Input value={cfg.file} onChange={e => update('file', e.target.value)} placeholder="例如 input.mp4" /></Field>
          <p className="field-hint">文件需放在测试后端的 dumps 目录。</p>
        </>
)}
        {cfg.source === 'dump' && <Field label="WebSocket 地址"><Input value={cfg.url} onChange={e => update('url', e.target.value)} placeholder="请输入 ws:// 或 wss:// 地址" spellCheck={false} /></Field>}
        <div className="section-title"><span>02</span> 流参数</div>
        <div className="form-grid">
          {cfg.source !== 'dump' && <Field label="视频编码">{select('codec', codecOptions)}</Field>}
          <Field label="流协议">{select('adapter', adapterOptions)}</Field>
        </div>
        {cfg.adapter === 'auto' && <p className="field-hint">自动识别 Annex B 和 AVCC。{cfg.source !== 'dump' ? '本机测试流使用 Annex B 封装。' : ''}</p>}
        {cfg.source === 'dump' && <><Field label="每条消息跳过的帧头字节数"><Input type="number" min={0} max={65536} step={1} value={cfg.headerBytes} onChange={e => update('headerBytes', e.target.value)} /></Field><p className="field-hint">按输入协议填写固定帧头长度；0 表示不跳过。</p></>}
        {cfg.source === 'dump' && (cfg.adapter === 'avcc' || cfg.adapter === 'auto') && <><Field label="帧头 PTS 偏移 / 字节（可选）"><Input type="number" min={0} step={1} value={cfg.ptsOffset} onChange={e => update('ptsOffset', e.target.value)} placeholder="留空表示不读取" /></Field><p className="field-hint">适用于每条消息一个 AVCC 访问单元；读取帧头内 4 字节大端、90 kHz PTS。</p></>}
        {cfg.source !== 'dump' && (
        <>
          <div className="form-grid"><Field label="宽度 / px">{number('width', 160, 3840)}</Field><Field label="高度 / px">{number('height', 120, 2160)}</Field></div>
          <div className="form-grid three"><Field label="帧率">{number('fps', 1, 60)}</Field><Field label="码率 / kbps">{number('bitrate', 100, 30000)}</Field><Field label="GOP / 帧">{number('gop', 1, 600)}</Field></div>
        </>
)}
        <div className="section-title"><span>03</span> 播放策略</div>
        <div className="form-grid"><Field label="解码路径">{select('tech', techOptions)}</Field><Field label="延迟预设">{select('latency', latencyOptions)}</Field></div>
        <Field label="播放模式">{select('mode', modeOptions)}</Field>
        <details className="fault">
          <summary>故障注入 <span>+</span></summary>
          <div className="form-grid"><Field label="每 N 帧丢一帧">{number('dropEvery', 0, 10000)}</Field><Field label="N 秒后断线">{number('disconnectAfter', 0, 86400)}</Field></div>
          <p className="field-hint">0 为关闭，仅适用于实时编码源。</p>
        </details>
        <label className="check"><Checkbox checked={cfg.audio} onCheckedChange={value => update('audio', value === true)} /><span>开启 PCM 音频</span></label>
        <label className="check"><Checkbox checked={cfg.recordFrames} onCheckedChange={value => update('recordFrames', value === true)} /><span>记录推流端帧元数据</span></label>
        <p className="field-hint">仅限本机测试流，不保存画面或原始码流。</p>
        <Field label="并发路数"><Input type="number" min={1} max={8} step={1} value={channelDraft} onChange={e => setChannelDraft(e.target.value)} onBlur={commitChannelCount} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} /></Field>
        <p className="field-hint">最多 8 路，使用相同输入配置；高分辨率或 WASM 解码建议先从较少路数开始。</p>
        <ActionButton className="primary start" icon={icons.play} onClick={onBegin}>开始测试</ActionButton>
      </div>
    </aside>
  );
}
