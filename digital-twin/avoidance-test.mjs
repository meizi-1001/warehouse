import assert from 'node:assert/strict';
import { TwinEngine } from './js/twin/engine.js';
import { DigitalTwin } from './js/twin/twin.js';
import { SCENARIO } from './js/twin/scenario.js';
import { predictCycle } from './js/twin/physics.js';

const point = x => ({ code: String(x), x, y: 15000, z: 0 });
const task = (from, to) => ({ from: point(from), to: point(to) });

function manual() {
  const engine = new TwinEngine();
  engine.orderTimer = -1e6;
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
  for (let i = 0; i < 18000; i++) {
    e.tick(0.2);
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

  // 3) 孪生残差异常检测 → 在线标定收敛 + 偏载 >4° 告警 + 回放不丢包 + CSV 含仿真时钟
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
  twin.replaying = true;
  eng.tick(2);
  twin.ingest(eng.frame(Date.now()));
  assert.equal(twin.recording.length, recLenBefore, '回放期间应冻结录制滑块');
  assert(!twin.events.slice(eventsBefore).some(ev => ev.text.includes('遥测帧不连续')), '回放不应触发假丢包');
  assert(twin.exportCsv().startsWith('time,simTimeSec,'), 'CSV 应导出仿真时钟列');
}

console.log(`双车测试通过，24 h 完成 ${moves} 次，避让 ${e.stats.avoidances} 次，最小中心距 ${minGap.toFixed(2)} mm`);
