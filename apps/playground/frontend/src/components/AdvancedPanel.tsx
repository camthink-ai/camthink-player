import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/Field';

export interface AdvancedConfig {
  audioUrl: string; audioRate: string; sync: boolean; maxDrift: string; talkUrl: string; talkRate: string; talkChunk: string;
  reconnectDelay: string; reconnectMaxDelay: string; reconnectJitter: string; reconnectWindow: string; reconnectAttempts: string; reconnectNormal: boolean;
  allowStreamFallback: boolean; allowWasmFallback: boolean; maxRestarts: string; wasmThreads: string;
}

export function AdvancedPanel({ cfg, update }: { cfg: AdvancedConfig; update: <K extends keyof AdvancedConfig>(key: K, value: AdvancedConfig[K]) => void }) {
  const number = (key: 'audioRate' | 'maxDrift' | 'talkRate' | 'talkChunk' | 'reconnectDelay' | 'reconnectMaxDelay' | 'reconnectJitter' | 'reconnectWindow' | 'reconnectAttempts' | 'maxRestarts' | 'wasmThreads', min: number) => <Input type="number" min={min} step={1} value={cfg[key]} onChange={e => update(key, e.target.value)} />;
  const check = (key: 'sync' | 'reconnectNormal' | 'allowStreamFallback' | 'allowWasmFallback', label: string) => <label className="check"><Checkbox checked={cfg[key]} onCheckedChange={value => update(key, value === true)} /><span>{label}</span></label>;
  return (
    <section className="panel config">
      <div className="panel-heading"><div><h2>高级配置</h2></div><span className="heading-code">下次开始时生效</span></div>
      <div className="config-body">
        <div className="section-title"><span>01</span> 音频与对讲</div>
        <Field label="PCM 音频 WebSocket 地址"><Input value={cfg.audioUrl} onChange={e => update('audioUrl', e.target.value)} /></Field>
        <Field label="PCM 采样率 / Hz">{number('audioRate', 1)}</Field>
        <p className="field-hint">在测试配置中开启 PCM 音频后生效；默认地址提供 48 kHz 测试音，播放器按单声道 PCM S16LE 处理。</p>
        {check('sync', '启用音视频同步')}
        {cfg.sync && <Field label="同步阈值 / ms">{number('maxDrift', 0)}</Field>}
        <p className="field-hint">同步使用缓冲深度进行追帧，不提供基于音视频时间戳的精确同步测量。</p>
        <Field label="对讲 WebSocket 地址"><Input value={cfg.talkUrl} onChange={e => update('talkUrl', e.target.value)} /></Field>
        <div className="form-grid"><Field label="对讲采样率 / Hz">{number('talkRate', 1)}</Field><Field label="对讲分块 / ms">{number('talkChunk', 1)}</Field></div>
        <p className="field-hint">采样率 8000–96000 Hz，分块 10–1000 ms；下次开始对讲时生效。默认服务端只统计上行字节，不回放声音。</p>
        <div className="section-title"><span>02</span> 重连策略</div>
        <div className="form-grid"><Field label="初始延迟 / ms">{number('reconnectDelay', 0)}</Field><Field label="最大延迟 / ms">{number('reconnectMaxDelay', 0)}</Field></div>
        <div className="form-grid"><Field label="随机抖动上限 / ms">{number('reconnectJitter', 0)}</Field><Field label="重试窗口 / ms">{number('reconnectWindow', 1)}</Field></div>
        <Field label="最大重试次数">{number('reconnectAttempts', 0)}</Field>
        <p className="field-hint">延迟按指数退避并叠加随机抖动；窗口滑过后重试计数归零。</p>
        {check('reconnectNormal', '正常关闭后也重连')}
        <div className="section-title"><span>03</span> 降级与解码</div>
        {check('allowStreamFallback', '允许请求切换码流')}
        {check('allowWasmFallback', '允许自动使用 WASM 软解')}
        <Field label="同路径最大重启次数">{number('maxRestarts', 0)}</Field>
        <Field label="WASM 解码线程数">{number('wasmThreads', 0)}</Field>
        <p className="field-hint">0 为单线程；多线程需要浏览器支持和跨域隔离。强制指定解码路径时，自动降级选项不改变该路径。切流请求目前由测试台拒绝。</p>
      </div>
    </section>
  );
}
