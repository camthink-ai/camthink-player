import { useEffect, useState } from 'react';

type MemoryInfo = Performance & { memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } };
type DeviceNavigator = Navigator & { deviceMemory?: number };
function gpuName() {
  const gl = document.createElement('canvas').getContext('webgl');
  if (!gl) return '不可用';
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const renderer = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) as string : '浏览器未公开';
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return renderer;
}
export function DevicePanel() {
  const [gpu] = useState(gpuName);
  const [heap, setHeap] = useState('不可用');
  useEffect(() => {
    const update = () => {
      const { memory } = (performance as MemoryInfo);
      setHeap(memory ? `${(memory.usedJSHeapSize / 1048576).toFixed(0)} / ${(memory.jsHeapSizeLimit / 1048576).toFixed(0)} MB` : '浏览器未公开');
    };
    update();
    const timer = window.setInterval(update, 2000);
    return () => window.clearInterval(timer);
  }, []);
  const memory = (navigator as DeviceNavigator).deviceMemory;
  const rows = [
    ['逻辑处理器', navigator.hardwareConcurrency ? `${navigator.hardwareConcurrency} 线程` : '浏览器未公开'],
    ['设备内存', memory ? `约 ${memory} GB` : '浏览器未公开'],
    ['图形渲染器', gpu], ['页面 JS 堆 / 上限', heap],
    ['屏幕', `${window.screen.width} × ${window.screen.height} · ${window.devicePixelRatio}x`], ['浏览器', navigator.userAgent],
  ];
  return (
    <section className="panel device-panel">
      <div className="panel-heading"><div><h2>本机设备与浏览器</h2></div><span>浏览器采集</span></div>
      <div className="device-grid">{rows.map(([name, value]) => <div key={name}><span>{name}</span><strong>{value}</strong></div>)}</div>
      <p className="multi-note">设备内存为浏览器提供的粗略值；JS 堆仅反映页面 JavaScript 内存，不代表整机内存或播放器全部内存。浏览器通常不提供整机 CPU、GPU 使用率和处理器型号。</p>
    </section>
  );
}
