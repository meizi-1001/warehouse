import { searchBatch } from '../twin/search.js';
import { SLAB } from '../twin/scenario.js';
/**
 * 驾驶舱 UI 层：负责把孪生体状态渲染成人能读的仪表盘，并把人的操作转成孪生体动作。
 * 与 three.js 场景解耦（场景只负责几何与动画），方便后续整体搬进 Vue 页面。
 */

import { OPTIMIZE_PARAMS, predictCycle } from '../twin/physics.js';
import { TimeChart } from './charts.js';

const fmt = (v, digits = 0) => (Number.isFinite(v) ? v.toFixed(digits) : '--');

/** 简单移动平均，用于把抖动的传感器读数显示得稳一点。 */
function smooth(prev, next, k = 0.25) {
  return prev == null ? next : prev + (next - prev) * k;
}

export class CockpitUI {
  /**
   * @param {{twin:any, engine:any, onAdopt:Function, onWear:Function, onInject:Function, onCalibrate?:Function, getWear?:Function}} deps
   */
  constructor({ twin, engine, onAdopt, onWear, onInject, onCalibrate, getWear }) {
    this.twin = twin;
    this.engine = engine;
    this.onAdopt = onAdopt;
    this.onWear = onWear;
    this.onInject = onInject;
    this.onCalibrate = onCalibrate;
    this.getWear = getWear;
    this.sourceKind = 'mock';
    this.currentSpeed = 8;

    this.craneEls = new Map();
    this.fps = 0;
    this.frameCount = 0;
    this.fpsAt = performance.now();
    this.sensorCrane = null;
    this.draft = { ...engine.params };
    this.smoothVals = {};

    this.chartPhysics = new TimeChart(
      document.getElementById('chart-physics'),
      [
        { key: 'vibration', label: '振动', color: '#22d3ee' },
        { key: 'residual', label: '残差', color: '#a78bfa' },
      ],
      { zeroBased: true },
    );
    this.chartKpi = new TimeChart(
      document.getElementById('chart-kpi'),
      [
        { key: 'throughput', label: '吞吐', color: '#22c55e' },
        { key: 'utilization', label: '利用率', color: '#f59e0b' },
      ],
      { zeroBased: true },
    );

    this.legendPhysics = document.getElementById('physics-legend');
    this.legendPhysics.innerHTML = [
      ['#22d3ee', '振动 mm/s（车队均值）'],
      ['#a78bfa', '车队平均残差 %'],
    ]
      .map(([c, t]) => `<span><i class="dot" style="background:${c}"></i>${t}</span>`)
      .join('');

    this.buildKpi();
    this.buildOptimize();
  }

  /** 装载库区（建立行车卡片与选择器）。 */
  build(warehouse) {
    document.getElementById('scenario-name').textContent = `${warehouse.name ?? '库区'} · ${warehouse.slots?.length ?? 0} 库位 · ${warehouse.cranes?.length ?? 0} 部行车`;
    document.getElementById('crane-count').textContent = `${warehouse.cranes?.length ?? 0} 台`;

    const list = document.getElementById('crane-list');
    list.innerHTML = '';
    this.craneEls.clear();
    (warehouse.cranes ?? []).forEach(crane => {
      const card = document.createElement('article');
      card.className = 'crane-card';
      card.dataset.code = crane.code;
      card.innerHTML = `
        <div class="cc-head">
          <span class="pulse"></span>
          <b>${crane.code}</b>
          <span class="cc-state">待命</span>
        </div>
        <div class="cc-axes">
          <span>X<b class="cc-x">-</b></span>
          <span>Y<b class="cc-y">-</b></span>
          <span>Z<b class="cc-z">-</b></span>
          <span>W<b class="cc-w">-</b></span>
        </div>
        <div class="cc-order">等待指令</div>
        <div class="cc-bars">
          <div><div class="m"><span>振动</span><span class="cc-vib">-</span></div><div class="meter"><i style="width:0%"></i></div></div>
          <div><div class="m"><span>温度</span><span class="cc-temp">-</span></div><div class="meter"><i style="width:0%"></i></div></div>
          <div><div class="m"><span>健康</span><span class="cc-health">-</span></div><div class="meter"><i style="width:0%"></i></div></div>
        </div>`;
      list.appendChild(card);
      this.craneEls.set(crane.code, {
        card,
        state: card.querySelector('.cc-state'),
        pulse: card.querySelector('.pulse'),
        x: card.querySelector('.cc-x'),
        y: card.querySelector('.cc-y'),
        z: card.querySelector('.cc-z'),
        w: card.querySelector('.cc-w'),
        order: card.querySelector('.cc-order'),
        vib: card.querySelector('.cc-vib'),
        vibBar: card.querySelector('.meter i'),
        tempBar: card.querySelectorAll('.meter i')[1],
        healthBar: card.querySelectorAll('.meter i')[2],
        temp: card.querySelector('.cc-temp'),
        health: card.querySelector('.cc-health'),
      });
    });

    // 传感器互动：行车选择
    const select = document.getElementById('sensor-crane');
    if (select) {
      select.innerHTML = (warehouse.cranes ?? [])
        .map(c => `<option value="${c.code}">${c.code}</option>`)
        .join('');
      this.sensorCrane = select.value;
    }
  }

  buildKpi() {
    const cells = [
      ['moves', '完成搬运', '次'],
      ['cycle', '平均节拍', 's'],
      ['throughput', '吞吐', 't/h'],
      ['utilization', '当前忙碌率', '%'],
      ['energyPerTon', '吨钢能耗', 'kWh/t'],
      ['stock', '在库库存', '块'],
    ];
    const grid = document.getElementById('kpi-grid');
    grid.innerHTML = cells
      .map(([key, label, unit]) => `<div class="kpi"><div class="k">${label}(${unit})</div><div class="v" data-kpi="${key}">--</div></div>`)
      .join('');
  }

  buildOptimize() {
    const wrap = document.getElementById('opt-params');
    wrap.innerHTML = OPTIMIZE_PARAMS.map(
      p => `
      <div class="opt-row">
        <label>${p.label}</label>
        <input type="range" data-param="${p.key}" min="${p.min}" max="${p.max}" step="${p.step}" value="${this.draft[p.key]}" />
        <span class="val" data-val="${p.key}">${this.draft[p.key]} ${p.unit}</span>
      </div>`,
    ).join('');

    const result = document.getElementById('search-result');
    const search = document.getElementById('btn-search');
    const showDraft = params => {
      this.draft = { ...params };
      for (const def of OPTIMIZE_PARAMS) {
        const value = this.draft[def.key];
        wrap.querySelector(`[data-param="${def.key}"]`).value = value;
        wrap.querySelector(`[data-val="${def.key}"]`).textContent = `${value} ${def.unit}`;
      }
      this.renderOptimizePreview();
    };
    search.addEventListener('click', async () => {
      search.disabled = true;
      result.hidden = false;
      result.textContent = '正在比较固定四单的仿真结果…';
      const draft = { ...this.draft };
      const baseline = this.engine.params;
      try {
        const trial = await searchBatch(baseline);
        if (this.sourceKind !== 'mock' || this.engine.params !== baseline ||
          Object.keys(draft).some(key => this.draft[key] !== draft[key])) {
          result.hidden = true;
          return;
        }
        if (!trial) {
          result.textContent = '基准工况未完成，无法比较';
          return;
        }
        showDraft(trial.best.params);
        result.textContent = `双车四单用时 ${trial.base.seconds} → ${trial.best.seconds} s，电量 ${trial.base.energy.toFixed(2)} → ${trial.best.energy.toFixed(2)} kWh。候选参数待采纳。`;
      } finally {
        search.disabled = this.sourceKind === 'http';
      }
    });
    wrap.querySelectorAll('input[type=range]').forEach(input => {
      input.addEventListener('input', () => {
        const key = input.dataset.param;
        result.hidden = true;
        this.draft[key] = Number(input.value);
        const def = OPTIMIZE_PARAMS.find(p => p.key === key);
        wrap.querySelector(`[data-val="${key}"]`).textContent = `${input.value} ${def.unit}`;
        this.renderOptimizePreview();
      });
    });

    document.getElementById('btn-adopt').addEventListener('click', () => {
      if (this.onAdopt?.({ ...this.draft }) === false) return;
      result.hidden = true;
      this.toast('ok', '仿真参数已更新');
    });
    document.getElementById('btn-reset-opt').addEventListener('click', () => {
      result.hidden = true;
      showDraft(this.engine.params);
    });

    this.renderOptimizePreview();
  }

  /** 典型搬运工况样本：取引擎最近记录的平均值，退化到库区几何均值。 */
  sample() {
    const list = (this.engine.moveSamples ?? []).slice(-12);
    if (!list.length) {
      return { dx: 60000, dy: 12000, dz: 0, loadT: SLAB.weight / 1000 };
    }
    const avg = key => list.reduce((s, m) => s + m[key], 0) / list.length;
    return { emptyX: avg('emptyX'), emptyY: avg('emptyY'), dx: avg('dx'), dy: avg('dy'), dz: avg('dz'), loadT: avg('loadT') };
  }

  renderOptimizePreview() {
    const sample = this.sample();
    const base = predictCycle(this.engine.params, sample);
    const next = predictCycle(this.draft, sample);
    const delta = (a, b) => {
      const d = ((b - a) / Math.max(a, 1e-6)) * 100;
      const cls = d > 0.5 ? 'up' : d < -0.5 ? 'down' : '';
      const sign = d > 0.5 ? '+' : '';
      return `<span class="delta ${cls}">${sign}${d.toFixed(1)}%</span>`;
    };
    const energyPerTon = c => (c.energyKwh / Math.max(sample.loadT, 1));
    document.getElementById('opt-compare').innerHTML = `
      <div class="line"><span>预期平均节拍</span><b>${base.cycleSec.toFixed(1)} s → ${next.cycleSec.toFixed(1)} s ${delta(base.cycleSec, next.cycleSec)}</b></div>
      <div class="line"><span>单次搬运能耗</span><b>${base.energyKwh.toFixed(2)} → ${next.energyKwh.toFixed(2)} kWh ${delta(base.energyKwh, next.energyKwh)}</b></div>
      <div class="line"><span>估算电费</span><b>${base.energyCost.toFixed(3)} → ${next.energyCost.toFixed(3)} 元 ${delta(base.energyCost, next.energyCost)}</b></div>
      <div class="line"><span>估算碳排放</span><b>${base.carbonKg.toFixed(3)} → ${next.carbonKg.toFixed(3)} kg CO₂ ${delta(base.carbonKg, next.carbonKg)}</b></div>
      <div class="line"><span>折算吨钢能耗</span><b>${energyPerTon(base).toFixed(2)} → ${energyPerTon(next).toFixed(2)} kWh/t</b></div>
      <div class="line"><span>工况样本</span><b>ΔX ${(sample.dx / 1000).toFixed(0)} m · ΔY ${(sample.dy / 1000).toFixed(0)} m · ${sample.loadT.toFixed(1)} t</b></div>`;
  }

  /** 绑定传感器互动控件（磨损注入 / 冲击 / 偏载 / 丢包）。 */
  bindSensorIO() {
    const box = document.getElementById('sensor-io');
    box.innerHTML = `
      <div class="io-row">
        <label>观测设备</label>
        <select id="sensor-crane"></select>
        <span class="tip" style="margin:0">传感器随帧上报，孪生体做在线残差校验</span>
      </div>
      <div class="opt-row">
        <label>轴承磨损注入</label>
        <input type="range" id="wear" min="0" max="100" step="1" value="0" />
        <span class="val" id="wear-val">0 %</span>
      </div>
      <div class="io-buttons">
        <button type="button" class="btn ghost" data-inject="shock">模拟冲击振动</button>
        <button type="button" class="btn ghost" data-inject="tilt">注入偏载</button>
        <button type="button" class="btn ghost" data-inject="loss">链路丢包</button>
        <button type="button" class="btn ghost" data-action="calibrate" title="将当前退化状态同步为孪生预测新基准">在线标定</button>
      </div>
      <p class="tip">在线标定将当前模拟磨损同步至预测基准。把磨损调回 0% 可清除磨损和偏载。</p>`;

    const select = box.querySelector('#sensor-crane');
    select.innerHTML = [...this.craneEls.keys()].map(c => `<option value="${c}">${c}</option>`).join('');
    this.sensorCrane = select.value;
    select.addEventListener('change', () => {
      this.sensorCrane = select.value;
      this.syncWear(this.sensorCrane);
    });

    const wear = box.querySelector('#wear');
    wear.addEventListener('input', () => {
      const pct = Number(wear.value);
      box.querySelector('#wear-val').textContent = `${pct} %`;
      this.onWear?.(this.sensorCrane, pct / 100);
    });

    box.querySelectorAll('[data-inject]').forEach(btn => {
      btn.addEventListener('click', () => {
        this.onInject?.(btn.dataset.inject, this.sensorCrane);
      });
    });

    box.querySelector('[data-action="calibrate"]')?.addEventListener('click', () => {
      this.onCalibrate?.(this.sensorCrane);
    });

    this.syncWear(this.sensorCrane);
  }

  /** 将磨损滑块显示值与指定行车的实际注入磨损同步。 */
  syncWear(code = this.sensorCrane) {
    const wearInput = document.getElementById('wear');
    const wearVal = document.getElementById('wear-val');
    if (!wearInput || !wearVal || !code) return;
    const pct = Math.round(Math.min(1, Math.max(0, this.getWear?.(code) ?? 0)) * 100);
    wearInput.value = String(pct);
    wearVal.textContent = `${pct} %`;
  }

  /** 每帧刷新（建议 5~10 Hz 调用；回放时可传入历史快照）。 */
  update(frame, snapshot = null) {
    if (!frame) return;
    const twin = this.twin;
    const derived = snapshot?.derived ?? twin.derived ?? {};

    const spacing = document.getElementById('crane-spacing');
    const kpi = frame.kpi;
    if (this.sourceKind === 'mock' && !snapshot && this.previewMoves !== kpi?.moves) {
      this.previewMoves = kpi?.moves;
      this.renderOptimizePreview();
    }
    spacing.hidden = !Number.isFinite(kpi?.gap);
    if (!spacing.hidden) {
      const meters = mm => (mm / 1000).toFixed(2);
      spacing.textContent = `中心距 ${meters(kpi.gap)} m · 动态阈值 ${meters(kpi.brakingDistance)} m · 避让 ${kpi.avoidances} 次`;
      spacing.style.color = frame.cranes.some(c => c.avoidance) ? '#fbbf24' : '';
    }

    // 行车卡片
    (frame.cranes ?? []).forEach(c => {
      const el = this.craneEls.get(c.code);
      if (!el) return;
      el.x.textContent = c.x;
      el.y.textContent = c.y;
      el.z.textContent = c.z;
      el.w.textContent = c.opening;
      const busy = !!c.order;
      el.state.textContent = c.avoidance ?? (busy ? c.stepName : '待命');
      el.state.style.color = c.avoidance ? '#fbbf24' : '';
      el.state.className = `cc-state ${busy ? 'busy' : 'idle'}`;
      el.pulse.className = `pulse ${busy ? 'busy' : ''}`;
      el.order.textContent = busy
        ? `#${c.order.id} ${c.order.typeName} · ${c.order.from}→${c.order.to} · ${c.order.materialCode}`
        : '等待指令';

      const d = derived[c.code];
      if (d) {
        const vib = smooth(this.smoothVals[`${c.code}-vib`], d.vibration);
        this.smoothVals[`${c.code}-vib`] = vib;
        el.vib.textContent = vib.toFixed(2);
        el.vibBar.style.width = `${Math.min((vib / 8) * 100, 100)}%`;
        el.vibBar.className = vib > 6.5 ? 'danger' : vib > 4.5 ? 'warn' : '';
        el.temp.textContent = `${d.temperature.toFixed(1)}`;
        el.tempBar.style.width = `${Math.min(((d.temperature - 30) / 60) * 100, 100)}%`;
        el.tempBar.className = d.temperature > 82 ? 'danger' : d.temperature > 75 ? 'warn' : '';
        el.health.textContent = `${d.health.toFixed(0)}`;
        el.healthBar.style.width = `${d.health}%`;
        el.healthBar.className = d.health < 60 ? 'danger' : d.health < 80 ? 'warn' : '';
      }
    });

    // 多物理量（选中设备）
    const sel = derived[this.sensorCrane] ?? Object.values(derived)[0];
    const crane = (frame.cranes ?? []).find(c => c.code === this.sensorCrane) ?? frame.cranes?.[0];
    const sv = document.getElementById('sensor-values');
    if (sel && sv) {
      const load = crane?.loaded ? (crane.loadWeight ?? 0) / 1000 : 0;
      const cells = [
        ['振动', sel.vibration.toFixed(2), 'mm/s'],
        ['温度', sel.temperature.toFixed(1), '℃'],
        ['电流', sel.current.toFixed(1), 'A'],
        ['功率', sel.powerKw.toFixed(1), 'kW'],
        ['载荷', load.toFixed(1), 't'],
        ['起升', (crane?.z ?? 0).toString(), 'mm'],
        ['健康度', sel.health.toFixed(0), '%'],
        ['偏载', sel.tilt.toFixed(1), '°'],
        ['单车残差', sel.residualPct.toFixed(1), '%'],
        ['吊具转角', fmt(crane?.rotation, 1), '°'],
      ];
      sv.innerHTML = cells
        .map(([k, v, u]) => `<div class="sv"><div class="k">${k}</div><div class="v">${v}<span class="u">${u}</span></div></div>`)
        .join('');
    }

    // KPI
    const sample = snapshot?.sample ?? twin.sample();
    if (sample) {
      const set = (key, val) => {
        const el = document.querySelector(`[data-kpi="${key}"]`);
        if (el) el.textContent = val;
      };
      set('moves', frame.kpi?.moves ?? 0);
      set('cycle', fmt(sample.avgCycle, 1));
      set('throughput', fmt(sample.throughput, 1));
      set('utilization', fmt(sample.utilization, 1));
      set('energyPerTon', sample.energyPerTon ? sample.energyPerTon.toFixed(2) : '--');
      set('stock', frame.kpi?.stock ?? 0);
    }

    // 图表
    const series = twin.series();
    this.chartPhysics.draw(series);
    this.chartKpi.draw(series);

    // 事件
    this.renderEvents();

    // 顶栏
    document.getElementById('pill-latency').textContent = `${(frame.link?.latency ?? 0).toFixed(1)} ms`;
    document.getElementById('pill-residual').textContent = `${(sample?.residual ?? 0).toFixed(1)} %`;
    document.getElementById('pill-link').textContent = `RSSI ${frame.link?.rssi ?? '--'} dBm · 丢包 ${frame.link?.loss ?? 0}%`;
  }

  /** 渲染帧率（由主循环统计后回填）。 */
  setFps(fps) {
    document.getElementById('pill-fps').textContent = `${fps} FPS`;
  }

  renderEvents() {
    const list = document.getElementById('event-list');
    const events = this.twin.events.slice(-40).reverse();
    list.innerHTML = events
      .map(ev => {
        const time = ev.simNow != null ? formatSimClock(ev.simNow) : new Date(ev.ts).toLocaleTimeString('zh-CN', { hour12: false });
        return `<li class="${ev.level}"><span class="t">${time}</span>${escapeHtml(ev.text)}</li>`;
      })
      .join('');
    document.getElementById('event-count').textContent = String(this.twin.events.length);
  }

  /** 行车 3D 标签跟随（每帧调用）。 */
  updateLabels(scene, frame) {
    const box = document.getElementById('labels');
    if (!frame) return;
    (frame.cranes ?? []).forEach(c => {
      let el = box.querySelector(`[data-label="${c.code}"]`);
      if (!el) {
        el = document.createElement('div');
        el.className = 'crane-label';
        el.dataset.label = c.code;
        box.appendChild(el);
      }
      const p = scene.project(c.x, c.y, 15500);
      if (!p.visible) {
        el.style.display = 'none';
        return;
      }
      el.style.display = 'block';
      el.style.left = `${p.x}px`;
      el.style.top = `${p.y}px`;
      el.textContent = `${c.code} ${c.loaded ? '●吊载' : '○空钩'} X${(c.x / 1000).toFixed(1)}m`;
    });
  }

  /** 顶栏数据源 / 时间尺度状态。 */
  setSource(kind, detail) {
    this.sourceKind = kind;
    const el = document.getElementById('pill-source');
    el.textContent = kind === 'http' ? 'mini-wms 实时' : '仿真引擎';
    el.title = detail ?? '';
    const isHttp = kind === 'http';
    document.getElementById('card-opt').hidden = isHttp;
    // 联机模式仍可选择观测设备，隐藏仅供内置仿真使用的操作。
    document.querySelectorAll('#sensor-io > :not(.io-row)').forEach(control => {
      control.style.display = isHttp ? 'none' : '';
    });
    document.getElementById('btn-search').disabled = isHttp;
    document.querySelectorAll('#sensor-io input, #sensor-io button').forEach(control => {
      control.disabled = isHttp;
    });
    document.querySelectorAll('#speed-seg button').forEach(b => {
      b.disabled = isHttp;
      b.title = isHttp ? '真实后端流固定为 1× 实时速率' : '';
    });
    const adoptBtn = document.getElementById('btn-adopt');
    if (adoptBtn) {
      adoptBtn.disabled = isHttp;
      adoptBtn.title = isHttp ? '真实后端为只读网关，参数采纳仅作用于内置仿真' : '';
    }
    const srcBtn = document.getElementById('btn-source');
    if (srcBtn) srcBtn.textContent = isHttp ? '切回仿真引擎' : '接入真实后端';
    document.getElementById('pill-scale').textContent = isHttp ? '1×' : `${this.currentSpeed}×`;
  }

  setSpeed(speed) {
    this.currentSpeed = speed;
    document.getElementById('pill-scale').textContent = this.sourceKind === 'http' ? '1×' : `${speed}×`;
    document.querySelectorAll('#speed-seg button').forEach(b => {
      b.classList.toggle('active', Number(b.dataset.speed) === speed);
    });
  }

  setTimeline({ index, total, replaying = false, label }) {
    const scrub = document.getElementById('scrub');
    scrub.max = String(Math.max(total - 1, 0));
    scrub.value = String(Math.min(index, Math.max(total - 1, 0)));
    document.getElementById('tl-meta').textContent = `缓冲区 ${total} 帧`;
    document.getElementById('tl-time').textContent = label;
    const btn = document.getElementById('btn-play');
    btn.textContent = replaying ? '⏹' : '⏪';
    btn.title = replaying ? '退出回放，返回实时画面' : '回放最近运行数据';
  }

  toast(level, text) {
    const box = document.getElementById('toasts');
    const el = document.createElement('div');
    el.className = `toast ${level}`;
    el.textContent = text;
    box.appendChild(el);
    setTimeout(() => el.remove(), 4200);
    while (box.children.length > 4) box.firstElementChild.remove();
  }
}

function formatSimClock(simMs) {
  const totalSec = Math.max(0, Math.floor(simMs / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const pad = n => String(n).padStart(2, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)}`;
}

function escapeHtml(text) {
  return String(text ?? '').replace(
    /[&<>"']/g,
    ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch],
  );
}
