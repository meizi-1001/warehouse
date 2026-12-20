import { SLAB } from './scenario.js';
// 接收仿真或网关遥测，计算振动残差并记录告警。各数据源独立维护状态。
import { measureSensors, predictSensors, PHYSICS } from './physics.js';

const MAX_HISTORY = 240;

export class DigitalTwin {
  constructor(options = {}) {
    this.frames = 0;
    this.frame = null;
    this.prevFrame = null;
    this.states = new Map(); // craneCode -> {temp, energy, wear}
    this.history = []; // 全局时序（图表用）
    this.events = [];
    this.alerts = new Map(); // key -> {level, text, ts}
    this.clockOffsetMs = 0;
    this.link = { latency: 0, jitter: 0, loss: 0, rssi: -60 };
    this.lastIngestAt = 0;
    this.recording = []; // 运行数据录制（回放/离线迭代分析用）
    this.maxRecording = 1800;
    this.replayWindow = null;
    this.options = options;
  }

  // 回放使用固定窗口，实时录制继续滚动。
  beginReplay() {
    this.replayWindow ??= this.recording.slice();
    return this.replayWindow;
  }

  endReplay() {
    this.replayWindow = null;
  }

  // 仅补齐短断档的连续图表值。原始遥测、事件、状态机和 CSV 不写入估算帧。
  appendSample(sample, missing) {
    const prev = this.history.at(-1);
    if (missing > 0 && missing <= 10 && prev && sample.t >= prev.t) {
      for (let i = 1; i <= missing; i++) {
        const point = { ...prev, estimated: true };
        const fraction = i / (missing + 1);
        for (const key of ['t', 'simSec', 'temperature', 'current', 'power', 'energy', 'speed',
          'vibration', 'residual', 'health', 'latency']) {
          point[key] = prev[key] + (sample[key] - prev[key]) * fraction;
        }
        this.history.push(point);
      }
      this.pushEvent('warn', `图表已线性插补 ${missing} 帧，导出仅含接收帧`, this.frame.simNow);
    } else if (missing > 0) {
      this.pushEvent('warn', `遥测缺失 ${missing} 帧，跳过插补`, this.frame.simNow);
    }
    this.history.push(sample);
    if (this.history.length > MAX_HISTORY) this.history.splice(0, this.history.length - MAX_HISTORY);
  }

  /** 现场遥测 → 孪生体状态。 */
  ingest(frame, receivedAt = Date.now()) {
    if (!frame) return;
    const wallDt = this.lastIngestAt ? Math.max((receivedAt - this.lastIngestAt) / 1000, 0.001) : 0.1;
    // 优先用现场给出的仿真步长（加速仿真时保证温度/能耗演化与仿真时间一致）
    const dt = frame.dtSim ?? wallDt;
    this.lastIngestAt = receivedAt;
    this.prevFrame = this.frame;
    this.frame = frame;
    this.frames += 1;
    this.clockOffsetMs = receivedAt - frame.ts;
    if (frame.link) this.link = frame.link;

    // 事件（含丢包补偿提示）
    (frame.events ?? []).forEach(ev => {
      const simTs = ev.simNow ?? (frame.source === 'engine' ? ev.ts : null);
      this.pushEvent(ev.level ?? 'info', ev.text, simTs);
    });
    const missing = this.prevFrame?.source === frame.source && this.lastSeq && frame.seq
      ? frame.seq - this.lastSeq - 1 : 0;
    this.lastSeq = frame.seq;

    // 逐车物理量推算
    const derived = {};
    (frame.cranes ?? []).forEach(crane => {
      let state = this.states.get(crane.code);
      if (!state) {
        state = { temp: PHYSICS.ambientTemp, energy: 0, wear: 0, tiltBias: 0, calibratedWear: 0 };
        this.states.set(crane.code, state);
      }
      // 磨损与偏载由「传感器互动」面板注入，模拟设备退化
      if (this.options.wearOf) state.wear = this.options.wearOf(crane.code) ?? state.wear;
      if (this.options.tiltOf) state.tiltBias = this.options.tiltOf(crane.code) ?? state.tiltBias;

      const measured = crane.sensors
        ? {
            // 真实后端已在现场把 PLC 标签换算成物理量，孪生体直接采用（保持同一物理语义）
            ...crane.sensors,
            hoistHeight: crane.z,
          }
        : measureSensors(crane, state, dt);
      if (crane.sensors) {
        state.temp = crane.sensors.temperature ?? state.temp;
        state.energy = crane.sensors.energyKwh ?? state.energy;
      }
      const predicted = predictSensors(crane, state);
      const residualPct = measured.vibration > 0.01 ? (Math.abs(measured.vibration - predicted.vibration) / measured.vibration) * 100 : 0;
      derived[crane.code] = { ...measured, predicted, residualPct, order: crane.order, stepName: crane.stepName };
      this.checkAlerts(crane, measured, residualPct, frame.simNow);
    });
    this.derived = derived;

    // 时序记录（图表 + 回放 + 离线分析）
    const sample = this.sample();
    this.appendSample(sample, missing);
    // 每帧均新建 derived 与 sample，录制后不再修改。
    this.recording.push({ t: frame.ts, simNow: frame.simNow ?? null, frame, derived, sample });
    if (this.recording.length > this.maxRecording) this.recording.shift();
  }

  /** 当前时刻的聚合读数（KPI + 物理量）。 */
  sample() {
    const frame = this.frame;
    if (!frame) return null;
    const codes = Object.keys(this.derived ?? {});
    const avg = key => {
      const vals = codes.map(c => this.derived[c][key]).filter(v => Number.isFinite(v));
      return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
    };
    const energy = codes.reduce((sum, c) => sum + (this.states.get(c)?.energy ?? 0), 0);
    const moves = frame.kpi?.moves ?? 0;
    const tons = frame.kpi?.movedTons ?? moves * SLAB.weight / 1000;
    const energyPerTon = tons > 0 ? energy / tons : 0;
    return {
      t: frame.ts,
      simSec: frame.simNow != null ? frame.simNow / 1000 : 0,
      ts: Date.now(),
      avgCycle: frame.kpi?.avgCycleSec ?? 0,
      throughput: frame.kpi?.throughput ?? 0,
      utilization: frame.kpi?.utilization ?? 0,
      stock: frame.kpi?.stock ?? 0,
      pending: frame.kpi?.pending ?? 0,
      vibration: avg('vibration'),
      temperature: avg('temperature'),
      current: avg('current'),
      power: codes.reduce((s, c) => s + this.derived[c].powerKw, 0),
      health: avg('health'),
      energy,
      energyPerTon,
      latency: frame.link?.latency ?? 0,
      residual: avg('residualPct'),
      speed: avg('speed'),
    };
  }

  /** 健康度告警（分级）。 */
  checkAlerts(crane, measured, residualPct = 0, simNow = null) {
    const raise = (key, level, text) => {
      const cur = this.alerts.get(key);
      if (!cur || cur.level !== level) {
        this.alerts.set(key, { level, text, ts: Date.now() });
        this.pushEvent(level, `[${crane.code}] ${text}`, simNow);
      }
    };
    if (measured.vibration > 6.5) raise(`${crane.code}-vib`, 'danger', `振动 ${measured.vibration.toFixed(2)} mm/s 超限，建议降速运行`);
    else if (measured.vibration > 4.5) raise(`${crane.code}-vib`, 'warn', `振动 ${measured.vibration.toFixed(2)} mm/s 进入预警区（仿真阈值）`);
    else this.alerts.delete(`${crane.code}-vib`);

    if (measured.temperature > 82) raise(`${crane.code}-temp`, 'danger', `电机温度 ${measured.temperature.toFixed(1)} ℃ 超限`);
    else if (measured.temperature > 75) raise(`${crane.code}-temp`, 'warn', `电机温度 ${measured.temperature.toFixed(1)} ℃ 偏高`);
    else this.alerts.delete(`${crane.code}-temp`);

    if (measured.tilt > 4) raise(`${crane.code}-tilt`, 'warn', `吊具偏载 ${measured.tilt.toFixed(1)}° 超限，检查夹钳同步`);
    else this.alerts.delete(`${crane.code}-tilt`);

    if (residualPct > 25) raise(`${crane.code}-res`, 'warn', `孪生模型残差 ${residualPct.toFixed(1)}% 异常升高，请核对工况与预测基准`);
    else this.alerts.delete(`${crane.code}-res`);
  }

  /** 把已知的模拟磨损同步给预测基准。 */
  calibrate(code) {
    for (const [key, st] of this.states) {
      if (!code || key === code) st.calibratedWear = this.options.wearOf?.(key) ?? st.wear ?? 0;
    }
  }

  pushEvent(level, text, simNow = null) {
    this.events.push({ level, text, ts: Date.now(), simNow });
    if (this.events.length > 200) this.events.shift();
  }

  /** 图表数据序列。 */
  series() {
    const h = this.history;
    return {
      labels: h.map(s => s.t),
      cycle: h.map(s => s.avgCycle),
      vibration: h.map(s => s.vibration),
      temperature: h.map(s => s.temperature),
      current: h.map(s => s.current),
      throughput: h.map(s => s.throughput),
      utilization: h.map(s => s.utilization),
      latency: h.map(s => s.latency),
      residual: h.map(s => s.residual),
    };
  }

  /** 当前健康度最差的设备（用于优化建议）。 */
  worstCrane() {
    const entries = Object.entries(this.derived ?? {});
    if (!entries.length) return null;
    return entries.sort((a, b) => a[1].health - b[1].health)[0];
  }

  /** 导出运行数据（CSV），供离线回归标定 / 答辩展示「数据驱动迭代」。 */
  exportCsv() {
    const head = 'time,simTimeSec,avgCycleSec,throughputTPH,utilizationPct,vibrationMmS,temperatureC,currentA,powerKw,healthPct,energyKwh,residualPct,latencyMs';
    const rows = this.history.filter(s => !s.estimated).map(s =>
      [
        new Date(s.t).toISOString(),
        (s.simSec ?? 0).toFixed(2),
        s.avgCycle.toFixed(2),
        s.throughput.toFixed(1),
        s.utilization.toFixed(1),
        s.vibration.toFixed(3),
        s.temperature.toFixed(2),
        s.current.toFixed(2),
        s.power.toFixed(2),
        s.health.toFixed(1),
        s.energy.toFixed(3),
        (s.residual ?? 0).toFixed(2),
        s.latency.toFixed(1),
      ].join(','),
    );
    return [head, ...rows].join('\n');
  }
}
