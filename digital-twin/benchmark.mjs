// 以同一帧和固定工况测试纯计算路径，不含网络、渲染或 UI。
import { performance } from 'node:perf_hooks';
import { TwinEngine } from './js/twin/engine.js';
import { DigitalTwin } from './js/twin/twin.js';
import { predictCycle } from './js/twin/physics.js';

const model = new TwinEngine();
model.tick(10);
const frame = model.frame();
const twin = new DigitalTwin();
twin.ingest(frame);
const crane = frame.cranes[0];
const sample = { dx: 60000, dy: 12000, dz: 0, loadT: 18.349 };
let checksum = 0;

function measure(name, compute) {
  for (let i = 0; i < 2000; i++) checksum += compute();
  const timings = [];
  for (let batch = 0; batch < 100; batch++) {
    const start = performance.now();
    for (let i = 0; i < 1000; i++) checksum += compute();
    timings.push((performance.now() - start) / 1000);
  }
  timings.sort((a, b) => a - b);
  console.log(name, '每批单次均值 ms，P50', timings[49].toFixed(6), 'P95', timings[94].toFixed(6));
}
console.log(process.version, process.platform, process.arch);
measure('节拍预测', () => predictCycle(model.params, sample).cycleSec);
measure('单车告警判定', () => {
  const value = twin.derived[crane.code];
  twin.checkAlerts(crane, value, value.residualPct, frame.simNow);
  return twin.alerts.size;
});
if (!Number.isFinite(checksum)) throw new Error('计算结果非有限数');
