import assert from 'node:assert/strict';
import { TwinEngine } from './js/twin/engine.js';
import { DigitalTwin } from './js/twin/twin.js';
import { SCENARIO } from './js/twin/scenario.js';
import { searchBatch } from './js/twin/search.js';
import { predictCycle } from './js/twin/physics.js';

const point = x => ({ code: String(x), x, y: 15000, z: 0 });
const task = (from, to) => ({ from: point(from), to: point(to) });

function manual() {
  const engine = new TwinEngine();
  engine.autoOrders = false;
  return engine;
}

function checkGap(engine) {
  const [left, right] = engine.cranes;
  assert(left.x >= engine.minX && right.x <= engine.maxX);
  assert(right.x - left.x >= engine.params.safeDistance - 1e-6);
  return right.x - left.x;
}

// 故意绕过派单层注入相向运动、追车和前车驻停，单独验证第二层。
for (const mode of ['相向', '追车', '驻停']) {
  const e = manual();
  const [left, right] = e.cranes;
  left.x = 60000;
  right.x = 87000;
  left.order = task(130000, 130000);
  right.order = task(mode === '相向' ? 50000 : mode === '追车' ? 90000 : 87000, 90000);
  left.vx = 1200;
  if (mode === '相向') right.vx = -1200;
  let slowed = false;
  for (let i = 0; i < 250; i++) {
    e.planTravel(0.2);
    checkGap(e);
    slowed ||= left.avoidance === '防撞减速';
  }
  assert(slowed && left.waiting && left.vx === 0, mode);
  right.order = null;
  for (let i = 0; i < 200; i++) {
    e.planTravel(0.2);
    checkGap(e);
  }
  assert(left.x > 90000 && !left.waiting);
}

// 交叉任务串行放行，空车退至端部，整批完成后恢复待命。
{
  const e = manual();
  const one = e.createOrder({ ...task(6000, 150000), priority: 8 });
  const two = e.createOrder({ ...task(145000, 174000), priority: 2 });
  e.tick(0.2);
  assert.equal(one.status, '执行中');
  assert.equal(two.status, '待执行');
  assert.equal(e.cranes[1].avoidance, '空车退让');
  assert.equal(e.updateParams({ safeDistance: 30000, vx: 900 }), false);
  assert.equal(e.params.vx, 1200);
  for (let i = 0; i < 5000; i++) {
    e.tick(0.2);
    checkGap(e);
  }
  assert.equal(one.status, '已完成');
  assert.equal(two.status, '已完成');
  assert.equal(e.createOrder(task(6000, 174000)), null);
}

// 独立区域可同时作业。对无水平位移的工况检查除零问题。
{
  const e = manual();
  e.createOrder(task(6000, 60000));
  e.createOrder(task(110000, 174000));
  e.tick(12.8);
  assert(e.cranes.every(c => c.order));
  assert.equal(e.simNow, 12800);
  assert(Number.isFinite(predictCycle(e.params, { dx: 0, dy: 0 }).energyKwh));
  assert.equal(SCENARIO.slab.weight, 18349);
}

// 对应 24 小时连续生产，每个仿真步都检查位置和轨道界限。
const e = new TwinEngine();
let minGap = Infinity;
let moves = 0;
for (let hour = 0; hour < 24; hour++) {
  for (let i = 0; i < 36000; i++) {
    e.tick(0.1);
    minGap = Math.min(minGap, checkGap(e));
    if (i % 64 === 0) e.frame();
  }
  assert(e.stats.moves > moves, '整小时无搬运完成');
  moves = e.stats.moves;
}
assert(e.stats.avoidances > 0);
assert.equal(e.stats.movedKg, moves * SCENARIO.slab.weight);

// 验证反向起步严格遵守减速度上限（不瞬时清零）、三车同跨避让、残差在线标定、偏载告警及回放隔离。
{
  // 1) 反向减速物理约束
  const rev = manual();
  const c0 = rev.cranes[0];
  c0.x = 80000;
  c0.vx = 1200;
  c0.order = task(20000, 20000);
  rev.planTravel(0.2);
  assert(Math.abs(c0.vx - 1200) <= rev.params.acceleration * 0.2 + 1e-6, '反向起步突破减速度上限');

  // 2) 三车同跨避让泛化
  const triScenario = {
    ...SCENARIO,
    cranes: [
      { code: '1-1', sequence: 1, safeDistance: 20000, initialX: 25000, initialY: 15000 },
      { code: '1-2', sequence: 2, safeDistance: 20000, initialX: 90000, initialY: 15000 },
      { code: '1-3', sequence: 3, safeDistance: 20000, initialX: 155000, initialY: 15000 },
    ],
  };
  const tri = new TwinEngine(triScenario);
  for (let i = 0; i < 600; i++) {
    tri.tick(0.2);
    assert(tri.cranes[1].x - tri.cranes[0].x >= 20000 - 1e-6);
    assert(tri.cranes[2].x - tri.cranes[1].x >= 20000 - 1e-6);
  }

  // 3) 孪生残差异常检测 → 在线标定收敛 + 偏载 >4° 告警 + 回放独立窗口 + CSV 含仿真时钟
  let wearVal = 0;
  let tiltVal = 0;
  const twin = new DigitalTwin({
    wearOf: code => (code === '1-1' ? wearVal : 0),
    tiltOf: code => (code === '1-1' ? tiltVal : 0),
  });
  const eng = new TwinEngine();
  eng.tick(2);
  twin.ingest(eng.frame(Date.now()));
  assert(twin.derived['1-1'].residualPct < 15);

  wearVal = 0.65;
  tiltVal = 4.3;
  eng.tick(2);
  twin.ingest(eng.frame(Date.now()));
  assert(twin.derived['1-1'].residualPct > 35, '注入未标定磨损后残差应显著升高');
  assert(twin.alerts.has('1-1-tilt'), '偏载注入应触发 >4° 偏载告警');
  assert(twin.alerts.has('1-1-res'), '高残差应触发退化告警');

  twin.calibrate('1-1');
  eng.tick(2);
  twin.ingest(eng.frame(Date.now()));
  assert(twin.derived['1-1'].residualPct < 15, '在线标定后残差应回归正常');

  const recLenBefore = twin.recording.length;
  const eventsBefore = twin.events.length;
  const frozen = twin.beginReplay();
  eng.tick(2);
  twin.ingest(eng.frame(Date.now()));
  assert.equal(frozen.length, recLenBefore);
  assert.equal(twin.recording.length, recLenBefore + 1);
  twin.endReplay();
  assert(!twin.events.slice(eventsBefore).some(ev => ev.text.includes('遥测帧不连续')), '回放不应触发假丢包');
  assert(twin.exportCsv().startsWith('time,simTimeSec,'), 'CSV 应导出仿真时钟列');
}

// 盲区出库自动拆成关联两段，不得在接力期间重复派给同一材料。
{
  const relay = manual();
  const slab = relay.materials.find(m => m.x === 12000);
  const from = { ...slab, code: slab.locationCode };
  const to = SCENARIO.ports.find(p => p.kind === 'outlet');
  const request = { type: 'OUTBOUND', materialId: slab.id, from, to };
  const first = relay.createOrder(request);
  assert.equal(first.type, 'TRANSFER');
  assert.equal(relay.createOrder(request), null);
  for (let i = 0; i < 12000 && relay.kpi().pending; i++) {
    relay.tick(0.1);
    checkGap(relay);
  }
  const second = relay.orders.find(o => o.relayFrom === first.id);
  assert.equal(second.materialId, slab.id);
  assert.equal(first.craneCode, '1-1');
  assert.equal(second.craneCode, '1-2');
  assert.equal(second.status, '已完成');
  assert.equal(relay.stats.shipped, 1);
}

// 调头仅在升到工作高度后发生，释放并升起后复位。
{
  const model = manual();
  const slab = model.materials.find(m => m.locationCode === '1-103');
  const order = model.createOrder({ type: 'TRANSFER', materialId: slab.id,
    from: { ...slab, code: slab.locationCode }, to: SCENARIO.slots.find(s => s.code === '1-107') });
  let maxAngle = 0;
  for (let i = 0; i < 6000 && model.kpi().pending; i++) {
    model.tick(0.1);
    for (const c of model.cranes) {
      if (c.rotation > 0 && c.rotation < 180) assert(c.z >= 5000);
      if (c.loaded) maxAngle = Math.max(maxAngle, c.rotation);
    }
  }
  assert.equal(order.status, '已完成');
  assert.equal(maxAngle, 180);
  assert(model.cranes.every(c => c.rotation === 0));
}

// 核对十个共同时间点的积分状态，传感噪声不参与判等。
const traces = [1, 8, 32, 128].map(speed => {
  const model = new TwinEngine();
  const twin = new DigitalTwin();
  const trace = [];
  for (let i = 1; i <= 12800 / speed; i++) {
    model.tick(speed / 10);
    twin.ingest(model.frame(i * 100));
    if (i * speed % 1280 === 0) {
      const { temperature, energy, energyPerTon } = twin.sample();
      trace.push({ temperature, energy, energyPerTon, moves: model.stats.moves,
        avoidances: model.stats.avoidances, gap: model.kpi().gap });
    }
  }
  return trace;
});
for (const trace of traces.slice(1)) assert.deepEqual(trace, traces[0]);
console.log('四档倍速 1280 s', traces[0].at(-1));

{
  const twin = new DigitalTwin();
  const model = manual();
  for (let i = 1; i <= 5; i++) {
    model.tick(0.1);
    const frame = model.frame(i * 100);
    if (i === 1 || i === 5) twin.ingest(frame);
  }
  assert.equal(twin.history.length, 5);
  assert.equal(twin.history.filter(row => row.estimated).length, 3);
  assert.equal(twin.history[2].t, 300);
  assert.equal(twin.recording.length, 2);
  const rows = twin.exportCsv().split('\n');
  assert.equal(rows.length, 3);
  assert(rows.every(row => row.split(',').length === 13));
}
const trial = await searchBatch(new TwinEngine().params);
assert(trial.best.seconds <= trial.base.seconds);
assert(trial.best.params.safeDistance >= trial.base.params.safeDistance);
console.log('四单寻优', trial.base.seconds, trial.best.seconds, trial.base.energy, trial.best.energy);
// 大缺口不插补，滚动窗口达到上限时历史回放仍保持原帧。
{
  const model = manual();
  const twin = new DigitalTwin();
  twin.ingest(model.frame(100));
  for (let i = 0; i < 11; i++) model.frame();
  twin.ingest(model.frame(1300));
  assert.equal(twin.history.length, 2);
  const playback = twin.beginReplay();
  for (let i = 0; i < 1800; i++) twin.ingest(model.frame(1400 + 100 * i));
  assert.equal(playback[0].frame.seq, 1);
  assert.equal(twin.recording.length, 1800);
  assert.equal(twin.recording[0].frame.seq, 14);
  assert.equal(twin.history.length, 240);
  twin.endReplay();
}
const day = e.kpi();
assert.equal(e.nextOrderId - 1, day.moves + day.pending);
console.log('截止时执行中', e.cranes.filter(c => c.order).length, '待执行', e.orders.filter(o => o.status === '待执行').length);
const cutoff = e.simNow;
e.autoOrders = false;
while (e.kpi().pending && e.simNow - cutoff < 3600000) {
  e.tick(0.1);
  checkGap(e);
}
assert.equal(e.kpi().pending, 0);
console.log('24 h 截止时', day.moves, '避让', day.avoidances, '在途与排队', day.pending,
  '收尾秒数', (e.simNow - cutoff) / 1000, '收尾后累计', e.stats.moves);
console.log(`双车测试通过，24 h 完成 ${moves} 次，避让 ${day.avoidances} 次，最小中心距 ${minGap.toFixed(2)} mm`);
