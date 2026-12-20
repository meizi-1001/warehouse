/**
 * 多物理量耦合模型 + 设计迭代优化模型。
 *
 * 速度、载荷和磨损共同驱动功率与振动，功率用于计算电流、温度和累计电量。
 * 默认系数为工程估算，实际值需结合设备曲线和分轴电流标定。
 */
import { SLAB } from './scenario.js';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** 演示参数，尚未经过现场标定。 */
export const PHYSICS = {
  P_idle: 3.0,
  k_v: 12,
  k_l: 0.25,
  cosPhi: 0.85,
  voltage: 380,
  ambientTemp: 32,
  vibBase: 1.2,
  vibV: 0.8,
  vibLoad: 0.05,
  tempP: 0.8,
  tempV2: 0.8,
  tempTau: 600, // 温度一阶惯性时间常数 s
  energyPrice: 0.68, // 元/kWh（经济性评价）
  carbonFactor: 0.5703, // kgCO₂/kWh
};

// 水平机构按行程估算阻力功，起升按 5 t 吊具、85% 效率估算。下降耗散制动，忽略回馈。
export function drivePower(crane, wear = 0) {
  const load = crane.loaded ? (crane.loadWeight ?? 0) / 1000 : 0;
  const travel = Math.hypot(crane.vx, crane.vy) / 1000;
  const hoist = Math.max(0, crane.vz) / 1000;
  return PHYSICS.P_idle + (PHYSICS.k_v + PHYSICS.k_l * load) * travel +
    (5 + load) * 9.81 * hoist / 0.85 + 2.5 * wear;
}

export function nextTemperature(previous, power, crane, wear, dt) {
  const p = PHYSICS;
  const speed = Math.hypot(crane.vx, crane.vy, crane.vz) / 1000;
  const target = p.ambientTemp + p.tempP * power + p.tempV2 * speed * speed + wear * 6;
  return previous + (target - previous) * clamp(dt / p.tempTau, 0, 1);
}

/** 三相电流（A）：由功率反解。 */
export function currentFromPower(powerKw) {
  const p = PHYSICS;
  return (powerKw * 1000) / (Math.sqrt(3) * p.voltage * p.cosPhi);
}

/**
 * 传感器模型：把物理状态映射为「可测物理量」。
 * @param {{x:number,y:number,z:number,vx:number,vy:number,vz:number,loaded:boolean,loadWeight:number}} crane
 * @param {{wear:number, temp:number, energy:number}} state 设备退化与热状态（跨帧累积）
 * @param {number} dt 时间步长 s
 */
export function measureSensors(crane, state, dt) {
  const p = PHYSICS;
  const speed = Math.hypot(crane.vx, crane.vy, crane.vz) / 1000; // m/s
  const loadT = crane.loaded ? (crane.loadWeight || 0) / 1000 : 0;
  const wear = clamp(state.wear ?? 0, 0, 1);

  // 1) 电功率 → 电流（电气维度）
  const powerKw = drivePower(crane, wear);
  const current = currentFromPower(powerKw);

  // 2) 振动（机械维度）：速度、载荷、磨损共同作用
  const vibration = p.vibBase + p.vibV * speed + p.vibLoad * loadT + wear * 4.2 + (Math.random() - 0.5) * 0.25;

  // 3) 温度（热维度）：一阶惯性跟随功率
  state.temp = crane.motorTemp ?? nextTemperature(state.temp ?? p.ambientTemp, powerKw, crane, wear, dt);

  // 4) 能耗累积
  state.energy = crane.energyKwh ?? ((state.energy ?? 0) + (powerKw * dt) / 3600);

  // 5) 健康度：振动与温度越界扣分（演示阈值 4.5 mm/s / 75 ℃ 预警）
  const vibPenalty = Math.max(0, vibration - 4.5) * 9;
  const tempPenalty = Math.max(0, state.temp - 75) * 2.2;
  const tiltBias = clamp(state.tiltBias ?? 0, 0, 6);
  const tiltPenalty = Math.max(0, tiltBias - 2) * 3;
  const health = clamp(100 - vibPenalty - tempPenalty - tiltPenalty - wear * 12, 0, 100);

  // 6) 偏载（吊具姿态）：载荷磨损 + 夹钳不同步偏置共同作用
  const baseTilt = crane.loaded ? 0.6 + wear * 1.8 : 0;
  const tilt = crane.loaded || tiltBias > 0
    ? clamp(baseTilt + tiltBias + (Math.random() - 0.5) * 0.3, 0, 8)
    : 0;

  return {
    powerKw,
    current,
    vibration,
    temperature: state.temp,
    energyKwh: state.energy,
    health,
    tilt,
    hoistHeight: crane.z,
    loadT,
    speed,
  };
}

/**
 * 孪生体的「预测态」：基于健康标称（或最近一次标定）参数推算理论传感器值。
 * 当物理侧出现未标定的轴承磨损/冲击退化时，实测值偏离标称预测值，残差显著升高，用于在线异常检测。
 */
export function predictSensors(crane, state) {
  const p = PHYSICS;
  const speed = Math.hypot(crane.vx, crane.vy, crane.vz) / 1000;
  const loadT = crane.loaded ? (crane.loadWeight || 0) / 1000 : 0;
  const nominalWear = clamp(state?.calibratedWear ?? 0, 0, 1);
  const vibration = p.vibBase + p.vibV * speed + p.vibLoad * loadT + nominalWear * 4.2;
  const powerKw = drivePower(crane, nominalWear);
  return { vibration, powerKw, current: currentFromPower(powerKw) };
}

/**
 * 设计迭代优化：给定参数与历史搬运距离，解析预测节拍与能耗。
 * 这是「孪生体—优化器—物理实体」闭环里的预测环节，不需要真的跑一遍仿真。
 */
export function predictCycle(params, sample) {
  const dx = sample?.dx ?? 60000;
  const dy = sample?.dy ?? 12000;
  const emptyX = sample?.emptyX ?? dx;
  const emptyY = sample?.emptyY ?? dy;
  const load = sample?.loadT ?? SLAB.weight / 1000;
  const travelTime = (x, y) => Math.max(x / params.vx, y / params.vy);
  const height = Math.max(0, params.lift - params.pickupZ);
  const tZ = (4 * height + Math.abs(sample?.dz ?? 0)) / params.vz;
  const tClamp = 2 * Math.abs(params.releaseOpening - params.gripOpening) / params.vOpen;
  const cycleSec = travelTime(emptyX, emptyY) + travelTime(dx, dy) + tZ + tClamp +
    params.dwellGrip + params.dwellRelease + 3.2;

  // kW·s = kJ，行程与高度从 mm 转为 m。单车无避让基准。
  const travelKJ = (PHYSICS.k_v * Math.hypot(emptyX, emptyY) +
    (PHYSICS.k_v + PHYSICS.k_l * load) * Math.hypot(dx, dy)) / 1000;
  const liftKJ = (10 + load) * 9.81 * height / 850;
  const energyKwh = (PHYSICS.P_idle * cycleSec + travelKJ + liftKJ) / 3600;
  const powerKw = energyKwh * 3600 / cycleSec;

  return {
    cycleSec,
    powerKw,
    energyKwh,
    energyCost: energyKwh * PHYSICS.energyPrice,
    carbonKg: energyKwh * PHYSICS.carbonFactor,
    throughputTPH: load * 3600 / cycleSec,
  };
}

/** 参数表：给 UI 生成滑块与说明。 */
export const OPTIMIZE_PARAMS = [
  { key: 'vx', label: '大车 X 速度', unit: 'mm/s', min: 300, max: 1400, step: 50 },
  { key: 'vy', label: '小车 Y 速度', unit: 'mm/s', min: 100, max: 630, step: 10 },
  { key: 'vz', label: '起升 Z 速度', unit: 'mm/s', min: 50, max: 155, step: 5 },
  { key: 'lift', label: '安全起升高度', unit: 'mm', min: 5000, max: 9000, step: 250 },
  { key: 'vOpen', label: '夹钳开合速度', unit: 'mm/s', min: 50, max: 150, step: 10 },
  { key: 'safeDistance', label: '避让安全距离', unit: 'mm', min: 15000, max: 30000, step: 1000 },
];
