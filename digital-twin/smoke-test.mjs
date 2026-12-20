/**
 * 演示内核冒烟测试：不依赖浏览器，验证物理引擎 / 孪生体 / 优化器能否跑通并输出合理数值。
 * 运行： node smoke-test.mjs   （在本目录下执行）
 */
import assert from 'node:assert/strict';

import { readFile } from 'node:fs/promises';

// 读取样本数据，不执行页面脚本。检查台账和驾驶舱两个独立场景的统计口径。
const source = await readFile(new URL('./data/mock-db.js', import.meta.url), 'utf8');
const db = JSON.parse(source.split('window.MOCK_DB = ')[1].trim().replace(/;$/, ''));
assert.deepEqual([db.slots.length, db.materials.length, db.cranes.length, db.orders.length], [804, 498, 2, 28]);
const { xStart, xEnd, yStart, yEnd } = db.meta.bayRange;
assert.deepEqual([xEnd - xStart, yEnd - yStart], [475000, 35000]);
for (const slab of db.materials) {
  const kg = Math.round(slab.width * slab.length * slab.thickness * 7850 / 1e9);
  assert.equal(slab.weight, kg, slab.code);
}
console.log('静态样本检查通过，804 个库位、498 条材料理论质量');

const base = new URL('./js/', import.meta.url);
const { TwinEngine, STEP_NAME } = await import(new URL('twin/engine.js', base));
const { DigitalTwin } = await import(new URL('twin/twin.js', base));
const { SCENARIO } = await import(new URL('twin/scenario.js', base));
const { predictCycle, OPTIMIZE_PARAMS } = await import(new URL('twin/physics.js', base));

const engine = new TwinEngine(SCENARIO);
assert.deepEqual([SCENARIO.slots.length, engine.materials.length], [56, 28]);
const twin = new DigitalTwin({ wearOf: () => 0 });

// 模拟 8 倍速跑 120 秒现场时间
let frames = 0;
for (let i = 0; i < 1200; i += 1) {
  engine.tick(0.8);
  if (i % 10 === 0) {
    twin.ingest(engine.frame(Date.now()));
    frames += 1;
  }
}

const frame = engine.frame(Date.now());
twin.ingest(frame);
const sample = twin.sample();
const series = twin.series();

console.log('=== 物理引擎 ===');
console.log('库位', SCENARIO.slots.length, '行车', engine.cranes.length, '材料', engine.materials.length);
console.log('KPI', JSON.stringify(frame.kpi));
console.log('步态', frame.cranes.map(c => `${c.code}:${c.stepName}`).join(' | '));
console.log('样本数', engine.moveSamples.length);

console.log('=== 孪生体 ===');
console.log('帧数', twin.frames, '历史长度', twin.history.length, '录制长度', twin.recording.length);
console.log(
  '读数',
  JSON.stringify({
    cycle: sample.avgCycle,
    throughput: sample.throughput,
    utilization: sample.utilization,
    vibration: Number(sample.vibration.toFixed(2)),
    temperature: Number(sample.temperature.toFixed(1)),
    current: Number(sample.current.toFixed(1)),
    residual: Number(sample.residual.toFixed(2)),
    energyPerTon: Number(sample.energyPerTon?.toFixed(3) ?? 0),
  }),
);
console.log('序列长度', Object.fromEntries(Object.entries(series).map(([k, v]) => [k, v.length])));
console.log('事件数', twin.events.length, '告警数', twin.alerts.size);
console.log('CSV 行数', twin.exportCsv().split('\n').length);

console.log('=== 优化器 ===');
const s = engine.moveSamples.length
  ? {
      dx: engine.moveSamples.reduce((a, m) => a + m.dx, 0) / engine.moveSamples.length,
      dy: engine.moveSamples.reduce((a, m) => a + m.dy, 0) / engine.moveSamples.length,
      dz: engine.moveSamples.reduce((a, m) => a + m.dz, 0) / engine.moveSamples.length,
      loadT: SCENARIO.slab.weight / 1000,
    }
  : { dx: 60000, dy: 12000, dz: 0, loadT: SCENARIO.slab.weight / 1000 };
console.log('基准', JSON.stringify(predictCycle(engine.params, s)));
console.log('提速后', JSON.stringify(predictCycle({ ...engine.params, vx: 1400 }, s)));
console.log('参数项', OPTIMIZE_PARAMS.map(p => p.key).join(','));
console.log('STEP_NAME', STEP_NAME.length);

if (!frames || !twin.history.length) {
  console.error('❌ 冒烟测试失败：未产生数据');
  process.exit(1);
}
if (frame.kpi.moves < 1) {
  console.error('❌ 冒烟测试失败：960 仿真秒内未完成任何搬运，状态机可能卡住');
  process.exit(1);
}
assert.equal(twin.exportCsv().split('\n')[0].split(',').length, 13);
assert.equal(OPTIMIZE_PARAMS.length, 6);
assert(Number.isFinite(predictCycle(engine.params, s).energyKwh));
console.log('✅ 冒烟测试通过');
