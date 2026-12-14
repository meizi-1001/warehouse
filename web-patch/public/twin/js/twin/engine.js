import { drivePower } from './physics.js';
/**
 * 物理实体侧仿真内核（对应真实系统中的「PLC + CCS 引擎」）。
 *
 * 职责边界（这是数字孪生体可信度的基础）：
 * - 本文件只负责「物理过程」：行车五轴运动、8 步吊运状态机、库位与材料追踪、避让约束；
 * - 它产出的遥测帧（frame）代表真实设备上报的现场数据，孪生体侧（twin.js）只允许读取、不允许直接改状态；
 * - 孪生体要改现场只能走 createOrder / updateParams（相当于下发指令到 WMS/PLC），与真实系统一致。
 *
 * 35 t 级板坯夹钳桥机仿真，参数依据与假设见 README.md。
 * - 8 步：0 空钩到起吊位 → 1 空钩下降 → 2 夹紧 → 3 重钩上升 → 4 重钩到落位 → 5 重钩下降 → 6 松开 → 7 空钩起升。
 */

import { SCENARIO, SLAB, initialMaterials } from './scenario.js';

/** 8 步状态机名称（与 docs/wms-business-rules.md 一致）。 */
export const STEP_NAME = [
  '空钩到起吊位',
  '空钩下降',
  '夹紧',
  '重钩上升',
  '重钩到落位',
  '重钩下降',
  '松开',
  '空钩起升',
];

/** 运动单位 mm、s。制动参数仅用于数字孪生。 */
export const DEFAULT_PARAMS = {
  vx: 1200,
  vy: 600,
  vz: 150,
  vOpen: 100,
  lift: 5000,
  pickupZ: 300,
  safeDistance: 20000,
  acceleration: 300, // 大车加减速度 mm/s²
  reactionSec: 0.5,
  gripOpening: SLAB.width,
  releaseOpening: 1650,
  dwellGrip: 2,
  dwellRelease: 1.5,
  arrivalTolerance: 10,
  intervalSec: 90,
};

const ORDER_TYPE = { INBOUND: '入库', OUTBOUND: '出库', TRANSFER: '倒垛' };

/** 距离工具。 */
const dist = (a, b) => Math.abs(a - b);

/** 固定种子的伪随机，保证演示可复现。 */
function makeRandom(seed = 20260813) {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
}

export class TwinEngine {
  constructor(warehouse = SCENARIO, params = {}) {
    this.warehouse = warehouse;
    const safeDistance = Math.max(...warehouse.cranes.map(c => c.safeDistance ?? DEFAULT_PARAMS.safeDistance), 0) || DEFAULT_PARAMS.safeDistance;
    this.params = { ...DEFAULT_PARAMS, safeDistance, ...params };
    const clearance = warehouse.structure?.endClearance ?? 0;
    this.minX = warehouse.bay.xStart + clearance;
    this.maxX = warehouse.bay.xEnd - clearance;
    this.random = makeRandom();
    this.linkRandom = makeRandom(1024);

    this.simNow = 0; // 仿真时钟（毫秒）
    this.seq = 0;
    this.materials = initialMaterials(warehouse);
    this.nextMaterialId = this.materials.length + 1;
    this.nextOrderId = 1;
    this.orders = [];
    this.events = [];
    this.pendingEvents = [];
    this.orderTimer = this.params.intervalSec;
    this.moveSamples = []; // 最近搬运样本（供孪生体做参数优化的工况输入）
    this.stats = {
      moves: 0,
      movedKg: 0,
      cycleMs: 0,
      spawned: 0,
      shipped: 0,
      avoidances: 0,
      startedAt: 0,
    };

    // 行车运行时状态：位姿在「物理侧」维护，孪生体只能观测。
    this.cranes = warehouse.cranes.map(c => ({
      code: c.code,
      sequence: c.sequence,
      safeDistance: this.params.safeDistance,
      x: c.initialX ?? 0,
      y: c.initialY ?? 15000,
      z: this.params.lift,
      vx: 0,
      vy: 0,
      vz: 0,
      opening: this.params.releaseOpening,
      rotation: 0,
      loaded: false,
      order: null,
      step: 0,
      dwell: 0, // 驻留倒计时 s
      since: 0, // 本步开始时刻
      waiting: false,
      avoidance: null,
      loadWeight: 0,
      energyKwh: 0,
    })).sort((a, b) => a.sequence - b.sequence);

    this.occupied = new Set(this.materials.map(m => m.locationCode).filter(Boolean));
    this.log('info', `库区就绪：${warehouse.slots.length} 个库位，${this.cranes.length} 部行车，初始库存 ${this.materials.length} 块`);
  }

  /** 写一条现场事件（会被随帧上报）。 */
  log(level, text) {
    const ev = { ts: this.simNow, level, text };
    this.pendingEvents.push(ev);
    this.events.push(ev);
    if (this.events.length > 500) this.events.shift();
  }

  /** 孪生体 → 物理实体：下发参数（体现「设计迭代优化回写现场」）。 */
  updateParams(patch) {
    const before = { ...this.params };
    const next = { ...before, ...patch };
    if (![next.safeDistance, next.vx, next.vy, next.vz, next.vOpen, next.acceleration, next.lift]
      .every(value => Number.isFinite(value) && value > 0) ||
      !Number.isFinite(next.reactionSec) || next.reactionSec < 0 ||
      next.safeDistance > this.maxX - this.minX || next.lift <= next.pickupZ) {
      this.log('warn', '仿真参数超出可用范围');
      return false;
    }
    const [left, right] = this.cranes;
    if (right && next.safeDistance > before.safeDistance) {
      const gap = next.safeDistance;
      const incompatible = right.x - left.x < gap ||
        this.orders.some(o => o.status !== '已完成' &&
          !this.cranes.some(c => (!o.craneCode || c.code === o.craneCode) && this.reachable(c, o, gap))) ||
        (left.order && right.order && this.routeEdge(right) - this.routeEdge(left) < gap);
      if (incompatible) {
        this.log('warn', '新间距与当前车位或已排任务冲突，本次参数未采纳');
        return false;
      }
    }
    this.params = next;
    this.cranes.forEach(c => {
      c.safeDistance = this.params.safeDistance;
    });
    const changed = Object.keys(patch)
      .filter(k => before[k] !== this.params[k])
      .map(k => `${k}: ${before[k]} → ${this.params[k]}`);
    if (changed.length) this.log('ok', `参数下发：${changed.join('，')}`);
    return true;
  }

  /** 孪生体 → 物理实体：创建吊运指令（入库/出库/倒垛）。 */
  createOrder({ type = 'INBOUND', materialId = null, from = null, to = null, priority = 5 } = {}) {
    if (!this.cranes.some(c => this.reachable(c, { from, to }))) {
      this.log('warn', '取放点超出同车可达区，需安排中转');
      return null;
    }
    const order = {
      id: this.nextOrderId,
      type,
      typeName: ORDER_TYPE[type] ?? type,
      materialId,
      from,
      to,
      priority,
      status: '待执行',
      craneCode: null,
      createdAt: this.simNow,
      startedAt: null,
    };
    this.nextOrderId += 1;
    this.orders.push(order);
    this.log('info', `指令 #${order.id}（${order.typeName}）下发：${from?.code ?? '-'} → ${to?.code ?? '-'}`);
    return order;
  }

  /** 找空闲库位（避开已占用与正在作业的目标）。 */
  freeSlot(from) {
    const busy = new Set(
      this.orders
        .filter(o => o.status !== '已完成')
        .map(o => o.to?.code)
        .filter(Boolean),
    );
    const free = this.warehouse.slots.filter(s => !this.occupied.has(s.code) && !busy.has(s.code) &&
      this.cranes.some(c => this.reachable(c, { from, to: s })));
    if (!free.length) return null;
    return free[Math.floor(this.random() * free.length)];
  }

  /** 按物流规则周期性生成指令，让演示持续有货可搬。 */
  generateOrders(dtSec) {
    this.orderTimer += dtSec;
    if (this.orderTimer < this.params.intervalSec) return;
    this.orderTimer = 0;

    const pending = this.orders.filter(o => o.status === '待执行').length;
    if (pending >= 4) return;

    const inlet = this.warehouse.ports.find(p => p.kind === 'inlet');
    const outlet = this.warehouse.ports.find(p => p.kind === 'outlet');
    const roll = this.random();

    const reserved = new Set(this.orders.filter(o => o.status !== '已完成').map(o => o.materialId));
    const inletBusy = this.materials.some(m => m.locationCode === inlet.code);
    const stockRatio = this.occupied.size / Math.max(1, this.warehouse.slots.length);
    const inboundShare = Math.max(0.15, Math.min(0.8, 0.95 - stockRatio));
    if (!inletBusy && (roll < inboundShare || !this.materials.length)) {
      // 入库：料口生成新板坯，搬进随机空库位
      const slot = this.freeSlot(inlet);
      if (!slot) return;
      const grade = ['DC01', 'DC03', 'Q235B', 'SPHC'][Math.floor(this.random() * 4)];
      const material = {
        id: this.nextMaterialId,
        code: `SLAB-${1000 + this.nextMaterialId}`,
        status: '待入库',
        steelGrade: grade,
        weight: this.warehouse.slab?.weight ?? SLAB.weight,
        width: this.warehouse.slab?.width ?? SLAB.width,
        length: this.warehouse.slab?.length ?? SLAB.length,
        thickness: this.warehouse.slab?.thickness ?? SLAB.thickness,
        locationCode: inlet.code,
        x: inlet.x,
        y: inlet.y,
        z: 0,
      };
      this.nextMaterialId += 1;
      this.materials.push(material);
      this.stats.spawned += 1;
      this.createOrder({
        type: 'INBOUND',
        materialId: material.id,
        from: { ...inlet, code: inlet.code },
        to: { ...slot, code: slot.code },
        priority: Math.floor(this.random() * 5),
      });
      this.log('info', `上料口来料 ${material.code}（${grade}，${material.weight} kg）`);
      return;
    }

    if (inletBusy && roll < inboundShare) return;
    const onSlot = this.materials.filter(m => m.status === '库存' && m.locationCode && !reserved.has(m.id) &&
      (roll >= 0.85 || this.cranes.some(c => this.reachable(c, { from: m, to: outlet }))));
    if (!onSlot.length) return;
    const target = onSlot[Math.floor(this.random() * onSlot.length)];

    if (roll < 0.85) {
      // 出库：库位上的板坯发往下料口
      this.createOrder({
        type: 'OUTBOUND',
        materialId: target.id,
        from: { code: target.locationCode, x: target.x, y: target.y, z: target.z },
        to: { code: outlet.code, x: outlet.x, y: outlet.y, z: 0 },
        priority: Math.floor(this.random() * 5),
      });
    } else {
      // 倒垛：库位之间搬移
      const slot = this.freeSlot(target);
      if (!slot) return;
      this.createOrder({
        type: 'TRANSFER',
        materialId: target.id,
        from: { code: target.locationCode, x: target.x, y: target.y, z: target.z },
        to: { code: slot.code, x: slot.x, y: slot.y, z: slot.z },
        priority: Math.floor(this.random() * 5),
      });
    }
  }

  // 左车不能占用右车的端部停车区，反之亦然。
  reachable(crane, order, gap = this.params.safeDistance) {
    const min = this.minX + (crane === this.cranes[0] ? 0 : gap);
    const max = this.maxX - (crane === this.cranes.at(-1) ? 0 : gap);
    return [order.from, order.to].every(point => point?.x >= min && point.x <= max);
  }

  // 只预约尚未走完的区间，取料后释放身后的轨道。
  routeEdge(crane, order = crane.order) {
    const points = [crane.x, order.to.x];
    if (order !== crane.order || crane.step < 4) points.push(order.from.x);
    return crane === this.cranes[0] ? Math.max(...points) : Math.min(...points);
  }

  assignOrders() {
    const queue = this.orders.filter(o => o.status === '待执行')
      .sort((a, b) => b.priority - a.priority || a.id - b.id);
    for (const chosen of queue) {
      const available = this.cranes.filter(c => !c.order && this.reachable(c, chosen));
      const crane = available.sort((a, b) => dist(a.x, chosen.from.x) - dist(b.x, chosen.from.x))
        .find(c => {
          const other = this.cranes.find(n => n !== c);
          if (!other?.order) return true;
          const sign = c === this.cranes[0] ? 1 : -1;
          return sign * (this.routeEdge(other) - this.routeEdge(c, chosen)) >= this.params.safeDistance;
        });
      if (!crane) {
        if (available.length && !chosen.held) {
          chosen.held = true;
          this.log('info', `指令 #${chosen.id} 等待邻车释放作业区`);
        }
        continue;
      }
      chosen.status = '执行中';
      chosen.craneCode = crane.code;
      chosen.startedAt = this.simNow;
      chosen.emptyX = dist(crane.x, chosen.from.x);
      chosen.emptyY = dist(crane.y, chosen.from.y);
      crane.order = chosen;
      crane.step = 0;
      crane.dwell = 0;
      crane.since = this.simNow;
      this.log('info', `行车 ${crane.code} 承接指令 #${chosen.id}（${chosen.typeName}）`);
    }
  }

  // 从同一时刻的车位计算两车下一步，避免先更新的车抢占另一车的制动空间。
  planTravel(dt) {
    const p = this.params;
    const [left, right] = this.cranes;
    const room = right ? right.x - left.x - p.safeDistance : Infinity;
    const plans = this.cranes.map(c => {
      const sign = c === left ? 1 : -1;
      const other = c === left ? right : left;
      let target = c.x;
      if (c.order) {
        if (c.step === 0 || c.step === 4) target = this.stepTarget(c).x;
      } else if (other?.order) {
        // 空车主动向外让出邻车预约区，额外留 1 m，端部由轨道边界截断。
        const limit = this.routeEdge(other) - sign * (p.safeDistance + 1000);
        if (sign * (c.x - limit) > 0) target = limit;
      }
      target = Math.max(this.minX, Math.min(target, this.maxX));
      const delta = target - c.x;
      const direction = Math.abs(delta) < 1e-6 ? 0 : Math.sign(delta);
      const a = p.acceleration;
      const speed = direction === 0 ? 0 : Math.min(p.vx, Math.max(0, direction * c.vx) + a * dt,
        Math.sqrt(2 * a * Math.abs(delta) + (a * dt / 2) ** 2) - a * dt / 2, Math.abs(delta) / dt);
      return { c, direction, speed, inward: direction === sign };
    });
    const closing = plans.filter(m => m.inward).length;
    for (const m of plans) {
      const { c, direction, inward } = m;
      let speed = m.speed;
      let reason = !c.order && speed ? '空车退让' : null;
      if (inward && right) {
        // v·(反应时间 + 本步) + v²/(2a) ≤ 可用距离；相向时均分余量。
        const budget = Math.max(0, room) / closing;
        const at = p.acceleration * (p.reactionSec + dt);
        const limit = Math.sqrt(at * at + 2 * p.acceleration * budget) - at;
        if (limit < speed) {
          speed = Math.max(0, limit);
          reason = speed < 1 ? '停车等待' : '防撞减速';
          if (speed < 1) speed = 0;
        }
      }
      if (reason && !c.avoidance) {
        this.stats.avoidances++;
        this.log('warn', `行车 ${c.code} ${reason}，中心距 ${((room + p.safeDistance) / 1000).toFixed(2)} m`);
      } else if (!reason && c.avoidance) {
        this.log('info', `行车 ${c.code} 避让解除`);
      }
      c.avoidance = reason;
      c.waiting = reason === '停车等待';
      c.vx = direction * speed;
      c.x += c.vx * dt;
    }
  }

  /** 单轴趋近目标，返回剩余距离。 */
  moveAxis(current, target, speed, dt) {
    const d = target - current;
    const stepLen = speed * dt;
    if (Math.abs(d) <= stepLen) return { value: target, remain: 0, v: Math.abs(d) / Math.max(dt, 1e-6) };
    return { value: current + Math.sign(d) * stepLen, remain: Math.abs(d) - stepLen, v: speed };
  }

  /** 计算当前步骤的目标位姿。 */
  stepTarget(crane) {
    const o = crane.order;
    const p = this.params;
    const from = o.from;
    const to = o.to;
    const fromZ = from.z ?? 0;
    const toZ = to.z ?? 0;
    switch (crane.step) {
      case 0:
        return { x: from.x, y: from.y, z: fromZ + p.lift };
      case 1:
        return { x: from.x, y: from.y, z: fromZ + p.pickupZ };
      case 2:
        return { x: from.x, y: from.y, z: fromZ + p.pickupZ };
      case 3:
        return { x: from.x, y: from.y, z: fromZ + p.lift };
      case 4:
        return { x: to.x, y: to.y, z: toZ + p.lift };
      case 5:
        return { x: to.x, y: to.y, z: toZ + p.pickupZ };
      case 6:
        return { x: to.x, y: to.y, z: toZ + p.pickupZ };
      default:
        return { x: to.x, y: to.y, z: toZ + p.lift };
    }
  }

  /** 推进单部行车的状态机。 */
  tickCrane(crane, dt) {
    const p = this.params;

    if (!crane.order) {
      crane.vy = 0;
      crane.vz = 0;
      return;
    }

    const target = this.stepTarget(crane);
    const closing = crane.step === 2 || (crane.loaded && crane.step !== 6);
    const opening = closing ? p.gripOpening : p.releaseOpening;
    const jaw = this.moveAxis(crane.opening, opening, p.vOpen, dt);
    crane.opening = jaw.value;
    const my = this.moveAxis(crane.y, target.y, p.vy, dt);
    const mz = this.moveAxis(crane.z, target.z, p.vz, dt);
    crane.vy = (my.value - crane.y) / dt;
    crane.vz = (mz.value - crane.z) / dt;
    crane.y = my.value;
    crane.z = mz.value;

    const arrived = jaw.remain === 0 && dist(crane.x, target.x) <= p.arrivalTolerance &&
      my.remain <= p.arrivalTolerance && mz.remain <= p.arrivalTolerance;
    if (!arrived) return;

    // 到位后按步骤推进（夹紧/松开带驻留时间）
    const dwellNeed = crane.step === 2 ? p.dwellGrip : crane.step === 6 ? p.dwellRelease : 0;
    if (crane.dwell < dwellNeed) {
      crane.dwell += dt;
      return;
    }
    crane.dwell = 0;

    switch (crane.step) {
      case 0:
      case 1:
        crane.step += 1;
        break;
      case 2: {
        // 夹紧完成 → 挂载材料
        const m = this.materials.find(x => x.id === crane.order.materialId);
        crane.loaded = true;
        crane.loadWeight = m?.weight ?? 0;
        crane.order.weight = crane.loadWeight;
        if (m) {
          m.status = '吊运中';
          this.occupied.delete(m.locationCode);
          m.locationCode = `CRANE-${crane.code}`;
        }
        crane.step = 3;
        this.log('ok', `行车 ${crane.code} 夹紧 ${m?.code ?? ''}（载荷 ${crane.loadWeight} kg）`);
        break;
      }
      case 3:
        crane.step = 4;
        break;
      case 4:
        crane.step = 5;
        break;
      case 5:
        crane.step = 6;
        break;
      case 6: {
        // 松开 → 落位
        const m = this.materials.find(x => x.id === crane.order.materialId);
        crane.loaded = false;
        crane.loadWeight = 0;
        const o = crane.order;
        if (m) {
          m.locationCode = o.to.code;
          m.x = o.to.x;
          m.y = o.to.y;
          m.z = o.to.z;
          if (o.to.code.startsWith('OUTLET')) {
            m.status = '已出库';
            this.stats.shipped += 1;
            // 出库料 3 秒（仿真时钟）后离场，模拟装车发运
            m.removeAt = this.simNow + 3000;
          } else {
            m.status = '库存';
            this.occupied.add(o.to.code);
          }
        }
        crane.step = 7;
        break;
      }
      case 7: {
        const order = crane.order;
        order.status = '已完成';
        const cycle = this.simNow - order.startedAt;
        this.stats.moves += 1;
        this.stats.movedKg += order.weight;
        this.stats.cycleMs += cycle;
        // 记录搬运工况样本，供孪生体预测节拍/能耗时使用
        this.moveSamples.push({
          emptyX: order.emptyX,
          emptyY: order.emptyY,
          dx: Math.abs((order.from?.x ?? 0) - (order.to?.x ?? 0)),
          dy: Math.abs((order.from?.y ?? 0) - (order.to?.y ?? 0)),
          dz: Math.abs((order.from?.z ?? 0) - (order.to?.z ?? 0)),
          loadT: order.weight / 1000,
          cycleSec: cycle / 1000,
        });
        if (this.moveSamples.length > 40) this.moveSamples.shift();
        this.log('ok', `指令 #${order.id} 完成，节拍 ${(cycle / 1000).toFixed(1)} s`);
        crane.order = null;
        crane.step = 0;
        break;
      }
      default:
        crane.step = 0;
    }
    crane.since = this.simNow;
  }

  /** 推进物理世界 dtSec 秒。 */
  tick(dtSec) {
    if (!Number.isFinite(dtSec) || dtSec <= 0) return;
    while (dtSec > 1e-9) {
      const step = Math.min(dtSec, 0.2);
      this.advance(step);
      dtSec -= step;
    }
  }

  advance(dt) {
    this.simNow += dt * 1000;
    this.generateOrders(dt);
    this.assignOrders();
    this.planTravel(dt);
    for (const crane of this.cranes) {
      this.tickCrane(crane, dt);
      crane.energyKwh += drivePower(crane, this.wearOf?.(crane.code) ?? 0) * dt / 3600;
    }
    // 出库料按仿真时钟离场
    if (this.materials.some(m => m.removeAt && m.removeAt <= this.simNow)) {
      this.materials = this.materials.filter(m => !(m.removeAt && m.removeAt <= this.simNow));
    }
    // 清理已完成指令，避免列表无限增长
    if (this.orders.length > 80) this.orders = this.orders.filter(o => o.status !== '已完成');
  }

  /** 当前指令摘要（供孪生体面板展示）。 */
  activeOrder(crane) {
    const o = crane.order;
    if (!o) return null;
    return {
      id: o.id,
      typeName: o.typeName,
      step: crane.step,
      stepName: STEP_NAME[crane.step] ?? '-',
      from: o.from?.code ?? '-',
      to: o.to?.code ?? '-',
      materialCode: this.materials.find(m => m.id === o.materialId)?.code ?? '',
    };
  }

  /**
   * 采集一帧现场遥测（孪生体的唯一数据入口）。
   * 帧结构 = 真实系统 `POST /api/v1/wms/twin/snapshot` 的返回结构，便于直接切换数据源。
   */
  frame(nowMs = Date.now()) {
    this.seq += 1;
    const events = this.pendingEvents.splice(0, this.pendingEvents.length);
    const kpi = this.kpi();
    // 仿真步长（秒）：孪生体的物理量积分用它，保证任意倍速下温度/能耗演化一致
    const dtSim = (this.simNow - (this.lastFrameSim ?? 0)) / 1000;
    this.lastFrameSim = this.simNow;
    return {
      ts: nowMs,
      simNow: this.simNow,
      seq: this.seq,
      dtSim,
      source: 'engine',
      cranes: this.cranes.map(c => ({
        code: c.code,
        sequence: c.sequence,
        safeDistance: c.safeDistance,
        x: Math.round(c.x),
        y: Math.round(c.y),
        z: Math.round(c.z),
        vx: Math.round(c.vx),
        vy: Math.round(c.vy),
        vz: Math.round(c.vz),
        opening: Math.round(c.opening),
        rotation: c.rotation,
        loaded: c.loaded,
        loadWeight: c.loadWeight,
        energyKwh: c.energyKwh,
        auto: true,
        ready: !c.order && !c.avoidance,
        requestOrder: !c.order,
        step: c.order ? c.step : null,
        stepName: c.order ? STEP_NAME[c.step] : '待命',
        order: this.activeOrder(c),
        waiting: c.waiting,
        avoidance: c.avoidance,
      })),
      materials: this.materials.map(m => {
        // 吊运中的材料位置跟随吊具（真实系统按虚拟库位 CRANE-<行车号> 追踪）
        const onCrane = m.locationCode?.startsWith('CRANE-') ?? false;
        const hook = onCrane ? this.cranes.find(c => m.locationCode === `CRANE-${c.code}`) : null;
        return {
          id: m.id,
          code: m.code,
          status: m.status,
          steelGrade: m.steelGrade,
          weight: m.weight,
          width: m.width,
          length: m.length,
          thickness: m.thickness,
          locationCode: m.locationCode,
          x: Math.round(hook ? hook.x : m.x),
          y: Math.round(hook ? hook.y : m.y),
          z: Math.round(hook ? hook.z : m.z),
          onCrane,
        };
      }),
      orders: this.orders
        .filter(o => o.status !== '已完成')
        .slice(-12)
        .map(o => ({
          id: o.id,
          typeName: o.typeName,
          status: o.status,
          craneCode: o.craneCode,
          from: o.from?.code,
          to: o.to?.code,
          priority: o.priority,
        })),
      kpi,
      events,
      link: this.linkSample(),
    };
  }

  /** 运行 KPI（现场侧统计）。 */
  kpi() {
    const avgCycle = this.stats.moves ? this.stats.cycleMs / this.stats.moves / 1000 : 0;
    const pending = this.orders.filter(o => o.status === '待执行' || o.status === '执行中').length;
    const utilization = this.cranes.length
      ? (this.cranes.filter(c => c.order).length / this.cranes.length) * 100
      : 0;
    const movedTons = this.stats.movedKg / 1000;
    const throughput = this.simNow ? movedTons * 3600000 / this.simNow : 0;
    const [left, right] = this.cranes;
    const gap = right ? right.x - left.x : null;
    const stop = v => v * this.params.reactionSec + v * v / (2 * this.params.acceleration);
    const braking = right ? stop(Math.max(0, left.vx)) + stop(Math.max(0, -right.vx)) : 0;
    return {
      moves: this.stats.moves,
      movedTons,
      gap,
      brakingDistance: this.params.safeDistance + braking,
      avoidances: this.stats.avoidances,
      avgCycleSec: Number(avgCycle.toFixed(1)),
      pending,
      utilization: Number(utilization.toFixed(1)),
      spawned: this.stats.spawned,
      shipped: this.stats.shipped,
      stock: this.materials.filter(m => m.status === '库存').length,
      throughput: Number(throughput.toFixed(1)),
    };
  }

  /** 5G/工业以太网链路质量采样（抖动 + 偶发丢包）。 */
  linkSample() {
    const base = 12;
    const jitter = this.linkRandom() * 6;
    const spike = this.linkRandom() < 0.03 ? 40 + this.linkRandom() * 60 : 0;
    return {
      latency: Number((base + jitter + spike).toFixed(1)),
      jitter: Number(jitter.toFixed(1)),
      loss: this.linkRandom() < 0.02 ? 1 : 0,
      rssi: -Math.round(55 + this.linkRandom() * 20),
    };
  }
}
