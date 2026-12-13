/**
 * 多物理量耦合模型 + 设计迭代优化模型。
 *
 * 一、耦合关系（多维 / 多物理量）
 *   运动学（速度 v）→ 电机功率 P → 电流 I → 温升 ΔT → 振动 RMS
 *                       ↘ 载荷 m 参与功率与振动
 *                       ↘ 累计能耗 E（kWh）
 *   再叠加设备健康度 wear（轴承磨损/轨道不平顺等退化因素），构成
 *   「机械—电气—热—振动」四学科耦合的孪生体物理层。
 *
 * 二、参数（可标定）
 *   P_idle  空载待机功率 kW
 *   k_v     速度功率系数 kW/(m/s)
 *   k_l     载荷功率系数 kW/t
 *   k_wear  磨损对振动/温升的放大系数
 * 现场标定时用实测电流反解 k_v / k_l，即「基于运行数据的设计迭代」第一步。
 */

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** 默认标定参数（可由运行数据回归得到，见 README 2.0 第 5 章）。 */
export const PHYSICS = {
  P_idle: 3.0,
  k_v: 0.55,
  k_l: 1.2,
  cosPhi: 0.85,
  voltage: 380,
  ambientTemp: 32,
  vibBase: 1.2,
  vibV: 0.8,
  vibLoad: 0.05,
  tempP: 1.3,
  tempV2: 0.8,
  tempTau: 45, // 温度一阶惯性时间常数 s
  energyPrice: 0.68, // 元/kWh（经济性评价）
  carbonFactor: 0.5703, // kgCO₂/kWh
};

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
  const idleFactor = speed < 0.01 ? 0.35 : 1;
  const powerKw = p.P_idle * idleFactor + p.k_v * speed + p.k_l * loadT * (speed > 0.01 ? 1 : 0.15) + wear * 2.5;
  const current = currentFromPower(powerKw);

  // 2) 振动（机械维度）：速度、载荷、磨损共同作用
  const vibration = p.vibBase + p.vibV * speed + p.vibLoad * loadT + wear * 4.2 + (Math.random() - 0.5) * 0.25;

  // 3) 温度（热维度）：一阶惯性跟随功率
  const target = p.ambientTemp + p.tempP * powerKw + p.tempV2 * speed * speed + wear * 6;
  state.temp = (state.temp ?? p.ambientTemp) + (target - state.temp) * clamp(dt / p.tempTau, 0, 1);

  // 4) 能耗累积
  state.energy = (state.energy ?? 0) + (powerKw * dt) / 3600;

  // 5) 健康度：振动与温度越界扣分（ISO 10816 参照 4.5 mm/s / 75 ℃ 预警）
  const vibPenalty = Math.max(0, vibration - 4.5) * 9;
  const tempPenalty = Math.max(0, state.temp - 75) * 2.2;
  const health = clamp(100 - vibPenalty - tempPenalty - wear * 12, 0, 100);

  // 6) 偏载（吊具姿态）：磨损会放大偏载
  const tilt = crane.loaded ? clamp(0.6 + wear * 1.8 + (Math.random() - 0.5) * 0.3, 0, 6) : 0;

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
 * 孪生体的「预测态」：用模型算出应该测到的值，与实际传感器值对比得到残差，
 * 残差就是孪生体保真度的在线度量（比赛答辩常被问「孪生体准不准」）。
 */
export function predictSensors(crane, state) {
  const p = PHYSICS;
  const speed = Math.hypot(crane.vx, crane.vy, crane.vz) / 1000;
  const loadT = crane.loaded ? (crane.loadWeight || 0) / 1000 : 0;
  const wear = clamp(state.wear ?? 0, 0, 1);
  const vibration = p.vibBase + p.vibV * speed + p.vibLoad * loadT + wear * 4.2;
  const powerKw = p.P_idle * (speed < 0.01 ? 0.35 : 1) + p.k_v * speed + p.k_l * loadT * (speed > 0.01 ? 1 : 0.15) + wear * 2.5;
  return { vibration, powerKw, current: currentFromPower(powerKw) };
}

/**
 * 设计迭代优化：给定参数与历史搬运距离，解析预测节拍与能耗。
 * 这是「孪生体—优化器—物理实体」闭环里的预测环节，不需要真的跑一遍仿真。
 */
export function predictCycle(params, sample) {
  const dx = sample?.dx ?? 40000; // mm
  const dy = sample?.dy ?? 12000;
  const dz = sample?.dz ?? 5000;
  const vx = Math.max(params.vx, 200);
  const vy = Math.max(params.vy, 200);
  const vz = Math.max(params.vz, 200);

  const tX = dx / vx;
  const tY = dy / vy;
  const tZ = (2 * (params.lift - params.pickupZ) + dz) / vz;
  const tClamp = (Math.abs(params.releaseOpening - params.gripOpening) / params.vOpen) * 2;
  const tDwell = params.dwellGrip + params.dwellRelease;
  const overhead = 3.2; // 定位、等待、信号交互等固定开销 s
  const cycleSec = tX + tY + tZ + tClamp + tDwell + overhead;

  // 能耗：搬运阶段的平均功率 × 时间（含空钩回程）
  const avgSpeed = (dx / tX + dy / tY + 2 * (params.lift - params.pickupZ) / tZ) / 4 / 1000;
  const powerKw = PHYSICS.P_idle + PHYSICS.k_v * avgSpeed + PHYSICS.k_l * (sample?.loadT ?? 21.5) * 0.6;
  const energyKwh = (powerKw * cycleSec) / 3600;

  return {
    cycleSec,
    powerKw,
    energyKwh,
    energyCost: energyKwh * PHYSICS.energyPrice,
    carbonKg: energyKwh * PHYSICS.carbonFactor,
    throughputTPH: cycleSec > 0 ? ((sample?.loadT ?? 21.5) * 3600) / cycleSec / 5 : 0, // 5 台并行折算
  };
}

/** 参数表：给 UI 生成滑块与说明。 */
export const OPTIMIZE_PARAMS = [
  { key: 'vx', label: '大车 X 速度', unit: 'mm/s', min: 800, max: 3200, step: 50 },
  { key: 'vz', label: '起升 Z 速度', unit: 'mm/s', min: 400, max: 2000, step: 50 },
  { key: 'lift', label: '安全起升高度', unit: 'mm', min: 2000, max: 9000, step: 250 },
  { key: 'vOpen', label: '夹钳开合速度', unit: 'mm/s', min: 100, max: 800, step: 20 },
  { key: 'safeDistance', label: '避让安全距离', unit: 'mm', min: 8000, max: 30000, step: 1000 },
];
