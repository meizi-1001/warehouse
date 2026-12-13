/**
 * 物理实体侧仿真内核（对应真实系统中的「PLC + CCS 引擎」）。
 *
 * 职责边界（这是数字孪生体可信度的基础）：
 * - 本文件只负责「物理过程」：行车五轴运动、8 步吊运状态机、库位与材料追踪、避让约束；
 * - 它产出的遥测帧（frame）代表真实设备上报的现场数据，孪生体侧（twin.js）只允许读取、不允许直接改状态；
 * - 孪生体要改现场只能走 createOrder / updateParams（相当于下发指令到 WMS/PLC），与真实系统一致。
 *
 * 运动学、状态机常量全部照抄 mini-wms：
 * - 5 轴速度：X 2000 / Y 1500 / Z 1000 mm/s，开度 400 mm/s；
 * - 8 步：0 空钩到起吊位 → 1 空钩下降 → 2 夹紧 → 3 重钩上升 → 4 重钩到落位 → 5 重钩下降 → 6 松开 → 7 空钩起升。
 */

import { SCENARIO, initialMaterials } from './scenario.js';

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

/** 默认物理参数：与 CCS 引擎常量对齐，可被孪生体的「迭代优化」回调修改。 */
export const DEFAULT_PARAMS = {
  vx: 2000, // 大车 X 速度 mm/s
  vy: 1500, // 小车 Y 速度 mm/s
  vz: 1000, // 起升 Z 速度 mm/s
  vOpen: 400, // 夹钳开度速度 mm/s
  lift: 5000, // 安全起升高度 mm
  pickupZ: 300, // 抓取/落位时的钩头贴料高度 mm
  safeDistance: 20000, // 相邻行车避让安全距离 mm
  gripOpening: 100, // 夹紧开度
  releaseOpening: 2000, // 松开开度
  dwellGrip: 1.2, // 夹紧驻留 s
  dwellRelease: 1.0, // 松开驻留 s
  arrivalTolerance: 20, // 到位判定 mm
  intervalSec: 6, // 新指令生成节拍 s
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
    this.params = { ...DEFAULT_PARAMS, ...params };
    this.random = makeRandom();

    this.simNow = 0; // 仿真时钟（毫秒）
    this.seq = 0;
    this.materials = initialMaterials(warehouse);
    this.nextMaterialId = this.materials.length + 1;
    this.nextOrderId = 1;
    this.orders = [];
    this.events = [];
    this.pendingEvents = [];
    this.orderTimer = 0;
    this.moveSamples = []; // 最近搬运样本（供孪生体做参数优化的工况输入）
    this.stats = {
      moves: 0,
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
      safeDistance: c.safeDistance ?? this.params.safeDistance,
      x: c.initialX ?? 0,
      y: c.initialY ?? 15000,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      opening: 0,
      rotation: 0,
      loaded: false,
      order: null,
      step: 0,
      dwell: 0, // 驻留倒计时 s
      since: 0, // 本步开始时刻
      waiting: false,
      loadWeight: 0,
    }));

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
    this.params = { ...this.params, ...patch };
    this.cranes.forEach(c => {
      c.safeDistance = this.params.safeDistance;
    });
    const changed = Object.keys(patch)
      .filter(k => before[k] !== this.params[k])
      .map(k => `${k}: ${before[k]} → ${this.params[k]}`);
    if (changed.length) this.log('ok', `参数下发：${changed.join('，')}`);
  }

  /** 孪生体 → 物理实体：创建吊运指令（入库/出库/倒垛）。 */
  createOrder({ type = 'INBOUND', materialId = null, from = null, to = null, priority = 5 } = {}) {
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
  freeSlot() {
    const busy = new Set(
      this.orders
        .filter(o => o.status !== '已完成')
        .map(o => o.to?.code)
        .filter(Boolean),
    );
    const free = this.warehouse.slots.filter(s => !this.occupied.has(s.code) && !busy.has(s.code));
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

    if (roll < 0.55 || !this.materials.length) {
      // 入库：料口生成新板坯，搬进随机空库位
      const slot = this.freeSlot();
      if (!slot) return;
      const grade = ['DC01', 'DC03', 'Q235B', 'SPHC'][Math.floor(this.random() * 4)];
      const material = {
        id: this.nextMaterialId,
        code: `SLAB-${1000 + this.nextMaterialId}`,
        status: '待入库',
        steelGrade: grade,
        weight: this.warehouse.slab?.weight ?? 21500,
        width: this.warehouse.slab?.width ?? 1250,
        length: this.warehouse.slab?.length ?? 8500,
        thickness: this.warehouse.slab?.thickness ?? 220,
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

    const onSlot = this.materials.filter(m => m.status === '库存' && m.locationCode);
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
      const slot = this.freeSlot();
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

  /** 为空闲行车指派指令（含简单避让：目标落在邻车安全距离内则等待）。 */
  assignOrders() {
    for (const crane of this.cranes) {
      if (crane.order) continue;
      const candidates = this.orders
        .filter(o => o.status === '待执行')
        .sort((a, b) => b.priority - a.priority || a.id - b.id);

      const chosen = candidates.find(o => {
        // 避让：若目标 X 与另一部行车过近，且那部车更近，则让车等待
        const other = this.cranes.find(c => c.code !== crane.code);
        if (!other) return true;
        const gap = Math.abs(other.x - o.from.x);
        if (gap > this.params.safeDistance) return true;
        const closer = dist(other.x, o.from.x) < dist(crane.x, o.from.x);
        if (closer) {
          crane.waiting = true;
          return false;
        }
        return true;
      });

      if (!chosen) continue;
      chosen.status = '执行中';
      chosen.craneCode = crane.code;
      chosen.startedAt = this.simNow;
      crane.order = chosen;
      crane.step = 0;
      crane.dwell = 0;
      crane.since = this.simNow;
      crane.waiting = false;
      this.log('info', `行车 ${crane.code} 承接指令 #${chosen.id}（${chosen.typeName}）`);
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

    // 夹钳开度目标：夹紧/松开步骤驱动
    if (crane.step === 2) {
      const r = this.moveAxis(crane.opening, p.gripOpening, p.vOpen, dt);
      crane.opening = r.value;
    } else if (crane.step === 6) {
      const r = this.moveAxis(crane.opening, p.releaseOpening, p.vOpen, dt);
      crane.opening = r.value;
    } else {
      const r = this.moveAxis(crane.opening, crane.loaded ? p.gripOpening : p.releaseOpening, p.vOpen * 0.5, dt);
      crane.opening = r.value;
    }

    if (!crane.order) {
      // 空闲：只做归位动作（保持演示画面不抖）
      crane.vx = 0;
      crane.vy = 0;
      crane.vz = 0;
      return;
    }

    const target = this.stepTarget(crane);
    const mx = this.moveAxis(crane.x, target.x, p.vx, dt);
    const my = this.moveAxis(crane.y, target.y, p.vy, dt);
    const mz = this.moveAxis(crane.z, target.z, p.vz, dt);
    crane.x = mx.value;
    crane.y = my.value;
    crane.z = mz.value;
    crane.vx = mx.v;
    crane.vy = my.v;
    crane.vz = mz.v;

    const arrived = mx.remain <= p.arrivalTolerance && my.remain <= p.arrivalTolerance && mz.remain <= p.arrivalTolerance;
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
        this.stats.cycleMs += cycle;
        // 记录搬运工况样本，供孪生体预测节拍/能耗时使用
        this.moveSamples.push({
          dx: Math.abs((order.from?.x ?? 0) - (order.to?.x ?? 0)),
          dy: Math.abs((order.from?.y ?? 0) - (order.to?.y ?? 0)),
          dz: Math.abs((order.from?.z ?? 0) - (order.to?.z ?? 0)),
          loadT: (this.materials.find(m => m.id === order.materialId)?.weight ?? 21500) / 1000,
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
    const dt = Math.min(dtSec, 0.5);
    this.simNow += dt * 1000;
    this.generateOrders(dt);
    this.assignOrders();
    for (const crane of this.cranes) this.tickCrane(crane, dt);
    // 出库料按仿真时钟离场
    if (this.materials.some(m => m.removeAt && m.removeAt <= this.simNow)) {
      this.materials = this.materials.filter(m => !(m.removeAt && m.removeAt <= this.simNow));
    }
    // 清理已完成指令，避免列表无限增长
    if (this.orders.length > 80) this.orders = this.orders.filter(o => o.status !== '已完成').slice(-40);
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
    const dtSim = this.lastFrameSim == null ? 0.1 : (this.simNow - this.lastFrameSim) / 1000;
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
        auto: true,
        ready: !c.order,
        requestOrder: !c.order,
        step: c.order ? c.step : null,
        stepName: c.order ? STEP_NAME[c.step] : '待命',
        order: this.activeOrder(c),
        waiting: c.waiting,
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
    // 吞吐按「实测节拍 × 并行车数 × 利用率」折算，避免启动初期样本不足时数值乱跳
    const throughput = avgCycle > 0 ? (3600 / avgCycle) * 21.5 * this.cranes.length * (utilization / 100) : 0;
    return {
      moves: this.stats.moves,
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
    const jitter = this.random() * 6;
    const spike = this.random() < 0.03 ? 40 + this.random() * 60 : 0;
    return {
      latency: Number((base + jitter + spike).toFixed(1)),
      jitter: Number(jitter.toFixed(1)),
      loss: this.random() < 0.02 ? 1 : 0,
      rssi: -Math.round(55 + this.random() * 20),
    };
  }
}
