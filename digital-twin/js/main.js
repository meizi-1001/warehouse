/**
 * 演示入口：把「物理实体 → 孪生体 → 三维场景 → 人」串成闭环。
 *
 * 数据流：
 *   TwinEngine(物理侧)  --frame-->  DigitalTwin(孪生侧)  -->  TwinScene(3D) / CockpitUI(仪表)
 *          ^                                                        |
 *          └──────────── 指令下发 / 参数下发（采纳优化 / 传感器互动） ┘
 *
 * 切换到真实后端时只有数据源（MockSource → HttpSource）变了，其余模块完全复用。
 */

import { SCENARIO } from './twin/scenario.js';
import { TwinEngine } from './twin/engine.js';
import { TwinScene } from './twin/scene.js';
import { DigitalTwin } from './twin/twin.js';
import { CockpitUI } from './ui/ui.js';
import { MockSource, HttpSource } from './data/sources.js';

const state = {
  speed: 8,
  kind: 'mock',
  source: null,
  liveFrame: null,
  replay: null, // {index} 表示处于回放模式
  replayItem: null,
  replayTimer: null,
  dropFrames: 0, // 演示丢包：丢弃接下来 N 帧
  wear: new Map(),
  tilt: new Map(),
  warehouse: SCENARIO,
};

// ===== 组装 =====
const simulation = new DigitalTwin({
  wearOf: code => state.wear.get(code) ?? 0,
  tiltOf: code => state.tilt.get(code) ?? 0,
});
let twin = simulation;
const engine = new TwinEngine(SCENARIO);
engine.wearOf = code => state.wear.get(code) ?? 0;
const scene = new TwinScene(document.getElementById('scene'));
const ui = new CockpitUI({
  twin,
  engine,
  getWear: code => state.wear.get(code) ?? 0,
  onAdopt: params => {
    if (state.kind === 'http') {
      ui.toast('warn', '真实后端为只读网关，参数采纳仅作用于内置仿真');
      return false;
    }
    if (!engine.updateParams(params)) {
      ui.toast('warn', '当前车位或任务与新间距冲突，请在任务结束后重试');
      return false;
    }
    ui.draft = { ...engine.params };
    ui.renderOptimizePreview();
    return true;
  },
  onWear: (code, value) => {
    state.wear.set(code, value);
    if (value === 0) {
      state.tilt.delete(code);
      twin.calibrate(code);
      twin.pushEvent('ok', `传感器互动：${code} 磨损与偏载注入已清零，恢复标称状态`, engine.simNow);
    } else {
      twin.pushEvent('warn', `传感器互动：${code} 轴承磨损注入 ${(value * 100).toFixed(0)}%（仿真振动随磨损变化）`, engine.simNow);
    }
  },
  onInject: (kind, code) => inject(kind, code),
  onCalibrate: code => {
    twin.calibrate(code);
    const pct = Math.round((state.wear.get(code) ?? 0) * 100);
    twin.pushEvent('ok', `在线标定完成：已将 ${code} 当前退化水平（${pct}%）同步至孪生预测基准`, engine.simNow);
    ui.toast('ok', `${code} 已更新仿真基准，请观察后续残差`);
  },
});

scene.loadWarehouse(SCENARIO);
ui.build(SCENARIO);
ui.bindSensorIO();
ui.setSpeed(state.speed);

// ===== 数据源 =====
/** 诊断上报（只在地址带 ?diag=1 时生效，结果由 serve.mjs 打印到控制台）。 */
const DIAG_ON = new URLSearchParams(location.search).has('diag');
function diag(kind, msg) {
  if (!DIAG_ON) return;
  fetch(`/__diag?kind=${encodeURIComponent(kind)}&msg=${encodeURIComponent(String(msg))}`).catch(() => {});
}

function handleFrame(frame) {
  if (state.dropFrames > 0) {
    state.dropFrames -= 1;
    return; // 故意丢帧，孪生体会通过 seq 断档发现并告警
  }
  twin.ingest(frame);
  if (!state.replay) state.liveFrame = frame;
}

function handleStatus(status) {
  diag('status', `${status.state}: ${status.detail}`);
  if (status.state === 'online') ui.setSource(state.kind, status.detail);
  ui.toast(status.state === 'offline' ? 'danger' : status.state === 'warn' ? 'warn' : 'ok', status.detail);
}

function startMock() {
  if (state.replay) stopReplay();
  state.kind = 'mock';
  ui.twin = twin = simulation;
  state.liveFrame = twin.frame;
  ui.smoothVals = {};
  state.source?.stop();
  if (state.warehouse !== SCENARIO) {
    state.warehouse = SCENARIO;
    scene.loadWarehouse(SCENARIO);
    ui.build(SCENARIO);
    ui.bindSensorIO();
  }
  const source = new MockSource(engine, { speed: state.speed });
  state.source = source;
  source.start(handleFrame, handleStatus);
  ui.setSource('mock', '内置仿真引擎（PLC 内存仿真）');
  ui.setSpeed(state.speed);
}

async function startHttp() {
  if (state.replay) stopReplay();
  state.kind = 'http';
  state.dropFrames = 0;
  state.liveFrame = null;
  ui.twin = twin = new DigitalTwin();
  ui.smoothVals = {};
  ui.setSource('http', '正在连接 mini-wms…');
  const source = new HttpSource({ base: '', useStream: true });
  state.source?.stop();
  state.source = source;
  try {
    await source.connect(
      warehouse => {
        if (state.source !== source) throw new Error('数据源已切换');
        state.warehouse = warehouse;
        diag('warehouse', `slots=${warehouse.slots?.length ?? 0} cranes=${warehouse.cranes?.length ?? 0} x=[${warehouse.bay?.xStart}..${warehouse.bay?.xEnd}] y=[${warehouse.bay?.yStart}..${warehouse.bay?.yEnd}]`);
        scene.loadWarehouse(warehouse);
        ui.build(warehouse);
        ui.bindSensorIO();
        ui.setSource('http', 'WMS 遥测');
        ui.toast('ok', `已装载真实库区：${warehouse.slots?.length ?? 0} 个库位 / ${warehouse.cranes?.length ?? 0} 部行车`);
      },
      frame => { if (state.source === source) handleFrame(frame); },
      status => { if (state.source === source) handleStatus(status); },
    );
    diag('connected', `source=${state.kind}`);
  } catch (err) {
    if (state.source !== source) return;
    diag('http_error', `${err && err.message ? err.message : err}`);
    ui.toast('danger', `接入真实后端失败：${err.message}，已回退仿真引擎`);
    startMock();
  }
}

startMock();

// 支持 URL 参数直达真实后端：index.html?http=1（便于答辩预设与自动化巡检）
if (new URLSearchParams(location.search).get('http') === '1') {
  startHttp();
}

// ===== 交互 =====
// 点击右侧行车卡片聚焦对应三维行车（对应舞台底部操作提示）
document.getElementById('crane-list').addEventListener('click', ev => {
  const card = ev.target.closest('.crane-card[data-code]');
  if (!card) return;
  scene.focusCrane(card.dataset.code);
  ui.toast('ok', `${scene.followCode ? '正在跟随行车 ' + scene.followCode : '已退出跟随'}`);
});

document.getElementById('speed-seg').addEventListener('click', ev => {
  const btn = ev.target.closest('button[data-speed]');
  if (!btn || btn.disabled) return;
  state.speed = Number(btn.dataset.speed);
  state.source?.setSpeed?.(state.speed);
  ui.setSpeed(state.speed);
});

document.getElementById('btn-source').addEventListener('click', () => {
  if (state.kind === 'mock') startHttp();
  else startMock();
});

document.getElementById('btn-export').addEventListener('click', () => {
  const csv = twin.exportCsv();
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `twin-run-data-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.csv`;
  a.click();
  URL.revokeObjectURL(url);
  ui.toast('ok', `已导出 ${twin.history.filter(s => !s.estimated).length} 条运行数据（可用于离线回归标定）`);
});

/** 传感器互动注入：全部作用到物理/传感模型，孪生体会真实响应。 */
function inject(kind, code) {
  if (kind === 'shock') {
    const cur = state.wear.get(code) ?? 0;
    const next = Math.min(1, cur + 0.18);
    state.wear.set(code, next);
    ui.syncWear(code);
    twin.pushEvent('warn', `传感器互动：${code} 冲击振动注入，累计磨损升至 ${(next * 100).toFixed(0)}%`, engine.simNow);
    ui.toast('warn', `${code} 冲击振动注入：磨损 ${(next * 100).toFixed(0)}%`);
  } else if (kind === 'tilt') {
    const curTilt = state.tilt.get(code) ?? 0;
    const nextTilt = Math.min(6, curTilt + 4.2);
    state.tilt.set(code, nextTilt);
    twin.pushEvent('warn', `传感器互动：${code} 夹钳不同步偏载注入（+${nextTilt.toFixed(1)}°）`, engine.simNow);
    ui.toast('warn', `${code} 偏载注入：预期触发偏载 >4° 告警`);
  } else {
    state.dropFrames = 3;
    ui.toast('warn', '链路丢包注入：连续丢弃 3 帧，观察孪生体断档补偿');
  }
}

// ===== 时间轴：运行数据回放（只读历史快照，不污染实时状态与序列号）=====
const scrub = document.getElementById('scrub');

function stopReplay(finished = false) {
  state.replay = null;
  state.replayItem = null;
  twin.endReplay();
  if (state.replayTimer) clearInterval(state.replayTimer);
  state.replayTimer = null;
  if (twin.frame) state.liveFrame = twin.frame;
  ui.setTimeline({ index: twin.recording.length, total: twin.recording.length, replaying: false, label: '实时' });
  if (finished) ui.toast('ok', '历史回放完毕，已切回实时画面');
}

function playReplay(index, autoPlay = true) {
  if (!twin.recording.length) return;
  const windowFrames = twin.beginReplay();
  state.replay = { index: Math.max(0, Math.min(index, windowFrames.length - 1)) };
  if (state.replayTimer) clearInterval(state.replayTimer);
  state.replayTimer = null;
  if (autoPlay) {
    state.replayTimer = setInterval(() => {
      if (!state.replay) return;
      if (state.replay.index >= windowFrames.length - 1) {
        stopReplay(true);
        return;
      }
      state.replay.index += 1;
      feedReplay();
    }, 100);
  }
  feedReplay();
}

function feedReplay() {
  const item = twin.replayWindow[state.replay.index];
  if (!item) return;
  state.replayItem = item;
  state.liveFrame = item.frame;
  const time = item.simNow != null
    ? `仿真 ${String(Math.floor(item.simNow / 60000)).padStart(2, '0')}:${String(Math.floor((item.simNow % 60000) / 1000)).padStart(2, '0')}`
    : new Date(item.t).toLocaleTimeString('zh-CN', { hour12: false });
  ui.update(item.frame, item);
  ui.setTimeline({
    index: state.replay.index,
    total: twin.replayWindow.length,
    replaying: true,
    label: `回放 ${time}`,
  });
}

scrub.addEventListener('input', () => {
  const idx = Number(scrub.value);
  playReplay(idx, false);
});

document.getElementById('btn-play').addEventListener('click', () => {
  if (state.replay) stopReplay(false);
  else playReplay(Math.max(twin.recording.length - 50, 0), true);
});

// ===== 渲染主循环 =====
let last = performance.now();
let lastUi = 0;
let frames = 0;
let fpsAt = performance.now();

function loop(now) {
  const dt = Math.min((now - last) / 1000, 0.1);
  last = now;

  const frame = state.liveFrame;
  if (frame) {
    scene.update(frame, dt);
    ui.updateLabels(scene, frame);
  }

  if (now - lastUi > 180) {
    lastUi = now;
    if (frame) ui.update(frame, state.replay ? state.replayItem : null);
    if (!state.replay) {
      ui.setTimeline({
        index: twin.recording.length,
        total: twin.recording.length,
        replaying: false,
        label: `实时 ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`,
      });
    }
  }

  frames += 1;
  window.__twinFrames = (window.__twinFrames ?? 0) + 1;
  if (now - fpsAt >= 1000) {
    ui.setFps(Math.round((frames * 1000) / (now - fpsAt)));
    frames = 0;
    fpsAt = now;
  }

  requestAnimationFrame(loop);
}

requestAnimationFrame(loop);

// 窗口尺寸变化时重设 canvas（three.js 需要手动处理）
const stage = document.getElementById('stage');
new ResizeObserver(() => scene.resize()).observe(stage);
