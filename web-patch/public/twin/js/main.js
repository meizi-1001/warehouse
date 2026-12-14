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
  replayTimer: null,
  dropFrames: 0, // 演示丢包：丢弃接下来 N 帧
  wear: new Map(),
  warehouse: SCENARIO,
};

// ===== 组装 =====
const twin = new DigitalTwin({
  wearOf: code => state.wear.get(code) ?? 0,
});
const engine = new TwinEngine(SCENARIO);
engine.wearOf = code => state.wear.get(code) ?? 0;
const scene = new TwinScene(document.getElementById('scene'));
const ui = new CockpitUI({
  twin,
  engine,
  onAdopt: params => {
    if (!engine.updateParams(params)) {
      ui.toast('warn', '当前车位或任务与新间距冲突，请在任务结束后重试');
      return false;
    }
    ui.draft = { ...engine.params };
    ui.renderOptimizePreview();
    twin.pushEvent('ok', `孪生体下发参数：X ${params.vx} mm/s，起升 ${params.vz} mm/s，安全起升 ${params.lift} mm`);
  },
  onWear: (code, value) => {
    state.wear.set(code, value);
    twin.pushEvent('warn', `传感器互动：${code} 轴承磨损注入 ${(value * 100).toFixed(0)}%（振动/温升将上升）`);
  },
  onInject: (kind, code) => inject(kind, code),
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
  state.kind = 'mock';
  state.source?.stop();
  const source = new MockSource(engine, { speed: state.speed });
  state.source = source;
  source.start(handleFrame, handleStatus);
  ui.setSource('mock', '内置仿真引擎（PLC 内存仿真）');
}

async function startHttp() {
  state.kind = 'http';
  ui.setSource('http', '正在连接 mini-wms…');
  const source = new HttpSource({ base: '', useStream: true });
  state.source?.stop();
  state.source = source;
  try {
    await source.connect(
      warehouse => {
        state.warehouse = warehouse;
        diag('warehouse', `slots=${warehouse.slots?.length ?? 0} cranes=${warehouse.cranes?.length ?? 0} x=[${warehouse.bay?.xStart}..${warehouse.bay?.xEnd}] y=[${warehouse.bay?.yStart}..${warehouse.bay?.yEnd}]`);
        scene.loadWarehouse(warehouse);
        ui.build(warehouse);
        ui.bindSensorIO();
        ui.toast('ok', `已装载真实库区：${warehouse.slots?.length ?? 0} 个库位 / ${warehouse.cranes?.length ?? 0} 部行车`);
      },
      handleFrame,
      handleStatus,
    );
    diag('connected', `source=${state.kind}`);
  } catch (err) {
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
document.getElementById('speed-seg').addEventListener('click', ev => {
  const btn = ev.target.closest('button[data-speed]');
  if (!btn) return;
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
  ui.toast('ok', `已导出 ${twin.history.length} 条运行数据（可用于离线回归标定）`);
});

/** 传感器互动注入：全部作用到物理/传感模型，孪生体会真实响应。 */
function inject(kind, code) {
  if (kind === 'shock') {
    const cur = state.wear.get(code) ?? 0;
    state.wear.set(code, Math.min(1, cur + 0.18));
    ui.toast('warn', `${code} 冲击振动注入：磨损 +18%`);
  } else if (kind === 'tilt') {
    const cur = state.wear.get(code) ?? 0;
    state.wear.set(code, Math.min(1, cur + 0.06));
    twin.pushEvent('warn', `传感器互动：${code} 偏载传感器触发（吊具不同步），孪生体已预判夹钳维护`);
    ui.toast('warn', `${code} 偏载注入`);
  } else {
    state.dropFrames = 3;
    ui.toast('warn', '链路丢包注入：连续丢弃 3 帧，观察孪生体断档补偿');
  }
}

// ===== 时间轴：运行数据回放 =====
const scrub = document.getElementById('scrub');

function stopReplay() {
  state.replay = null;
  if (state.replayTimer) clearInterval(state.replayTimer);
  state.replayTimer = null;
  ui.setTimeline({ index: 0, total: twin.recording.length, playing: false, label: '实时' });
}

function playReplay(index) {
  if (!twin.recording.length) return;
  state.replay = { index: Math.min(index, twin.recording.length - 1) };
  if (state.replayTimer) clearInterval(state.replayTimer);
  state.replayTimer = setInterval(() => {
    if (!state.replay) return;
    state.replay.index = Math.min(state.replay.index + 1, twin.recording.length - 1);
    feedReplay();
  }, 100);
  feedReplay();
}

function feedReplay() {
  const item = twin.recording[state.replay.index];
  if (!item) return;
  twin.suspendRecord = true;
  twin.ingest(item.frame, item.frame.ts);
  twin.suspendRecord = false;
  state.liveFrame = item.frame;
  const time = new Date(item.t).toLocaleTimeString('zh-CN', { hour12: false });
  ui.setTimeline({
    index: state.replay.index,
    total: twin.recording.length,
    playing: true,
    label: `回放 ${time}`,
  });
}

scrub.addEventListener('input', () => {
  const idx = Number(scrub.value);
  if (!state.replay) playReplay(idx);
  else {
    state.replay.index = idx;
    feedReplay();
  }
});

document.getElementById('btn-play').addEventListener('click', () => {
  if (state.replay) stopReplay();
  else playReplay(Math.max(twin.recording.length - 30, 0));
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
    if (frame) ui.update(frame);
    if (!state.replay) {
      ui.setTimeline({
        index: twin.recording.length,
        total: twin.recording.length,
        playing: true,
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
