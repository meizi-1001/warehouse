#!/usr/bin/env node
/**
 * 数字孪生驾驶舱 · 独立启动服务器（零依赖，只用 Node 内置模块）
 *
 * 为什么需要它：
 *   1) 页面是原生 ES Module（import three），浏览器不允许用 file:// 直接打开，必须有 http 协议；
 *   2) 想接 mini-wms 真实数据时，浏览器跨端口会被 CORS 拦截，这里顺手把 /api 反向代理到后端；
 *   3) 不启动后端也完全能跑——页面内置仿真引擎（PLC + CCS 的等价物）。
 *
 * 用法：
 *   node serve.mjs                # 默认 http://127.0.0.1:7788（仅本机）
 *   node serve.mjs 8080           # 指定端口
 *   node serve.mjs --lan          # 局域网可访问（同一 WiFi 下手机/朋友电脑可直接打开）
 *   set TWIN_API=http://127.0.0.1:19126 && node serve.mjs   # 指定后端地址
 *
 * 退出：Ctrl + C
 */
import http from 'node:http';
import net from 'node:net';
import { createReadStream, readFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)));
const ARGS = process.argv.slice(2);
const PORT = Number(ARGS.find(a => /^\d+$/.test(a)) || process.env.TWIN_PORT || 7788);
// --lan：绑定 0.0.0.0，同一局域网内的手机/另一台电脑可直接访问（演示给同事/朋友看时最方便）
const LAN = ARGS.includes('--lan') || process.env.TWIN_LAN === '1';
const HOST = LAN ? '0.0.0.0' : '127.0.0.1';
const API_TARGET = process.env.TWIN_API || 'http://127.0.0.1:19126';
const BACKEND = new URL(API_TARGET);
let aliveLogged = false;

// ───────────────────── 后端连通性非阻塞探测 ─────────────────────
// Windows 回环端口未监听时每次 TCP SYN 拒绝耗时约 2s，若在 400ms 轮询里直连阻塞会拖慢整页；
// 因此后台每 5s 轻量探测一次 19126：真实 mini-wms 在线时透明反代，未启动时毫秒级回退到内置 WMS 仿真。
let backendOnline = false;
function probeBackend() {
  const sock = net.createConnection({
    host: BACKEND.hostname,
    port: Number(BACKEND.port) || (BACKEND.protocol === 'https:' ? 443 : 80),
  });
  let settled = false;
  const finish = ok => {
    if (settled) return;
    settled = true;
    backendOnline = ok;
    sock.destroy();
  };
  sock.setTimeout(450, () => finish(false));
  sock.once('connect', () => finish(true));
  sock.once('error', () => finish(false));
}
probeBackend();
setInterval(probeBackend, 5000).unref();

// ───────────────────── 内置 WMS / PLC 仿真回退（供 warehouse-3d.html 零后端运行） ─────────────────────
const STEP_LABELS = ['空钩寻址', '空钩下降', '夹钳闭合', '重钩起升', '重钩平移', '重钩下降', '夹钳张开', '空钩回升'];
const SAFE_Z = 4000;        // 安全起升高度 mm（对应 3D hoist = 4.0m）
const GRIP_OPEN = 100;      // 夹紧开度 mm
const RELEASE_OPEN = 2000;  // 张开开度 mm
const SAFE_GAP = 22000;     // 同跨双车安全中心距 mm（> 20m）

function createMockWms() {
  let db = { meta: {}, slots: [] };
  try {
    const code = readFileSync(join(ROOT, 'data', 'mock-db.js'), 'utf8');
    const ctx = { window: {} };
    vm.runInNewContext(code, ctx, { timeout: 1000 });
    if (ctx.window.MOCK_DB) db = ctx.window.MOCK_DB;
  } catch (err) {
    console.warn('[内置仿真] 读取 data/mock-db.js 失败，使用默认跨几何：', err.message);
  }

  const br = db.meta?.bayRange ?? { xStart: 18700, xEnd: 493700, yStart: 209000, yEnd: 244000 };
  const bays = [{
    id: 1,
    code: String(db.meta?.bayCode ?? '1'),
    name: String(db.meta?.bayName ?? '1跨'),
    xStart: br.xStart,
    xEnd: br.xEnd,
    yStart: br.yStart,
    yEnd: br.yEnd,
  }];

  const locations = (db.slots ?? []).map((s, idx) => ({
    id: idx + 1,
    code: s.code,
    category: s.category || '库内',
    xStart: s.x,
    yStart: s.y,
    zStart: s.z || 0,
    status: s.status || '空闲',
    materialCode: s.materialCode || '',
  }));

  const innerSlots = locations.filter(l => l.category === '库内');
  let orderSeq = 1001;
  let rngState = 20261218;
  const rand = () => {
    rngState = (rngState * 1664525 + 1013904223) >>> 0;
    return rngState / 0x100000000;
  };

  function pickSlotInRange(xMin, xMax, excludeCode) {
    const pool = innerSlots.filter(s => s.xStart >= xMin && s.xStart <= xMax && s.code !== excludeCode);
    if (!pool.length) return { code: '1-3-080', xStart: (xMin + xMax) >> 1, yStart: 228010 };
    return pool[Math.floor(rand() * pool.length)];
  }

  function makeCrane(craneCode, x, y, zoneMin, zoneMax) {
    return {
      craneCode,
      x,
      y,
      z: SAFE_Z,
      opening: RELEASE_OPEN,
      loaded: false,
      auto: true,
      ready: true,
      requestOrder: true,
      directorAction: '',
      zoneMin,
      zoneMax,
      restSec: 0.2,
      order: null,
    };
  }

  // 两台同跨行车部署在库区中段视野内（默认相机中心 X≈256m，开屏即可直接看到双车协同吊运）
  const cranes = [
    makeCrane('1-1', 182000, 228010, 95000, 250000),
    makeCrane('1-2', 302000, 225010, 255000, 415000),
  ];

  function assignOrder(c) {
    const nearMin = Math.max(c.zoneMin, c.x - 55000);
    const nearMax = Math.min(c.zoneMax, c.x + 55000);
    const from = pickSlotInRange(nearMin, nearMax, '');
    // 目标库位与起点保持 25m ~ 75m 行程，兼顾平移观赏性与完整起吊/落卷节拍
    let to = pickSlotInRange(c.zoneMin, c.zoneMax, from.code);
    for (let k = 0; k < 12; k++) {
      const cand = pickSlotInRange(c.zoneMin, c.zoneMax, from.code);
      const dist = Math.abs(cand.xStart - from.xStart);
      if (dist >= 24000 && dist <= 78000) {
        to = cand;
        break;
      }
    }
    c.order = {
      id: orderSeq++,
      step: 0,
      fromCode: from.code,
      toCode: to.code,
      fromX: from.xStart,
      fromY: from.yStart,
      toX: to.xStart,
      toY: to.yStart,
      dwell: 0,
    };
    c.requestOrder = false;
  }

  assignOrder(cranes[0]);
  assignOrder(cranes[1]);

  let lastAt = Date.now();
  const VX = 2400;    // mm/s
  const VY = 1400;    // mm/s
  const VZ = 1800;    // mm/s
  const VOPEN = 1500; // mm/s

  function moveAxis(cur, target, maxStep) {
    const diff = target - cur;
    if (Math.abs(diff) <= maxStep) return target;
    return cur + Math.sign(diff) * maxStep;
  }

  function stepCrane(c, dt, other) {
    c.directorAction = '';
    if (!c.order) {
      c.restSec -= dt;
      if (c.restSec <= 0) assignOrder(c);
      return;
    }
    const ord = c.order;
    if (ord.dwell > 0) {
      ord.dwell = Math.max(0, ord.dwell - dt);
      return;
    }

    if (ord.step === 0 || ord.step === 4) {
      const tx = ord.step === 0 ? ord.fromX : ord.toX;
      const ty = ord.step === 0 ? ord.fromY : ord.toY;
      let nextX = moveAxis(c.x, tx, VX * dt);
      // 同跨防撞：保持 1-1 在左、1-2 在右且间距 >= SAFE_GAP
      if (other) {
        const isLeft = c.craneCode < other.craneCode;
        const gapAfter = isLeft ? (other.x - nextX) : (nextX - other.x);
        const gapNow = isLeft ? (other.x - c.x) : (c.x - other.x);
        if (gapAfter < SAFE_GAP && gapAfter < gapNow) {
          nextX = c.x;
          c.directorAction = '防撞避让';
        }
      }
      c.x = nextX;
      c.y = moveAxis(c.y, ty, VY * dt);
      if (Math.abs(c.x - tx) < 15 && Math.abs(c.y - ty) < 15) {
        c.x = tx;
        c.y = ty;
        ord.step += 1;
      }
    } else if (ord.step === 1 || ord.step === 5) {
      c.z = moveAxis(c.z, 0, VZ * dt);
      if (c.z <= 5) {
        c.z = 0;
        ord.step += 1;
      }
    } else if (ord.step === 2) {
      c.opening = moveAxis(c.opening, GRIP_OPEN, VOPEN * dt);
      if (c.opening <= GRIP_OPEN + 5) {
        c.opening = GRIP_OPEN;
        c.loaded = true;
        ord.dwell = 0.25;
        ord.step = 3;
      }
    } else if (ord.step === 3) {
      c.z = moveAxis(c.z, SAFE_Z, VZ * dt);
      if (c.z >= SAFE_Z - 5) {
        c.z = SAFE_Z;
        ord.step = 4;
      }
    } else if (ord.step === 6) {
      c.opening = moveAxis(c.opening, RELEASE_OPEN, VOPEN * dt);
      if (c.opening >= RELEASE_OPEN - 5) {
        c.opening = RELEASE_OPEN;
        c.loaded = false;
        ord.dwell = 0.25;
        ord.step = 7;
      }
    } else if (ord.step === 7) {
      c.z = moveAxis(c.z, SAFE_Z, VZ * dt);
      if (c.z >= SAFE_Z - 5) {
        c.z = SAFE_Z;
        c.order = null;
        c.requestOrder = true;
        c.restSec = 1.0;
      }
    }
  }

  function tick() {
    const now = Date.now();
    const dt = Math.min(0.5, Math.max(0, (now - lastAt) / 1000));
    lastAt = now;
    if (dt > 0) {
      stepCrane(cranes[0], dt, cranes[1]);
      stepCrane(cranes[1], dt, cranes[0]);
    }
  }

  function craneStatuses() {
    tick();
    return cranes.map(c => ({
      craneCode: c.craneCode,
      x: Math.round(c.x),
      y: Math.round(c.y),
      z: Math.round(c.z),
      opening: Math.round(c.opening),
      loaded: c.loaded,
      auto: c.auto,
      ready: c.ready,
      requestOrder: c.requestOrder,
      directorAction: c.directorAction,
      currentOrder: c.order ? {
        id: c.order.id,
        step: c.order.step,
        status: STEP_LABELS[c.order.step] || '执行中',
        fromCode: c.order.fromCode,
        toCode: c.order.toCode,
        fromX: c.order.fromX,
        fromY: c.order.fromY,
        toX: c.order.toX,
        toY: c.order.toY,
      } : null,
    }));
  }

  return { bays, locations, craneStatuses };
}

const MOCK_WMS = createMockWms();

function serveMockWms(pathname, res) {
  let payload = null;
  if (pathname === '/api/v1/wms/crane/list_crane_statuses') payload = MOCK_WMS.craneStatuses();
  else if (pathname === '/api/v1/wms/location/list_locations') payload = MOCK_WMS.locations;
  else if (pathname === '/api/v1/wms/bay/list_bays') payload = MOCK_WMS.bays;
  if (!payload) return false;
  const body = JSON.stringify(payload);
  res.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-twin-source': 'mock',
  });
  res.end(body);
  return true;
}

/** 静态资源 MIME。 */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.gltf': 'model/gltf+json',
  '.glb': 'model/gltf-binary',
  '.wasm': 'application/wasm',
  '.ico': 'image/x-icon',
};

/** 把 URL 路径解析成 ROOT 内的真实文件路径（阻止目录穿越）。 */
function resolveFile(urlPath) {
  const decoded = decodeURIComponent(urlPath.split('?')[0]);
  const cleaned = normalize(decoded).replace(/^([.][.][/\\])+/, '');
  const full = join(ROOT, cleaned === '/' || cleaned === '\\' ? 'index.html' : cleaned);
  const abs = resolve(full);
  if (abs !== ROOT && !abs.startsWith(ROOT + sep)) return null;
  return abs;
}

/** 反向代理到 mini-wms 后端（同时支持 SSE 文本流；后端未启动时自动回退到内置 WMS 仿真）。 */
function proxy(req, res, pathname) {
  if (!backendOnline && serveMockWms(pathname, res)) {
    req.resume();
    return;
  }
  const headers = { ...req.headers, host: BACKEND.host };
  const upstream = http.request(
    {
      hostname: BACKEND.hostname,
      port: BACKEND.port || 80,
      path: req.url,
      method: req.method,
      headers,
    },
    upstreamRes => {
      res.writeHead(upstreamRes.statusCode ?? 502, {
        ...upstreamRes.headers,
        // SSE 必须逐帧下发，不能缓冲
        'cache-control': upstreamRes.headers['cache-control'] ?? 'no-store',
        'x-accel-buffering': 'no',
      });
      upstreamRes.pipe(res);
    },
  );
  upstream.on('error', err => {
    backendOnline = false;
    if (!res.headersSent && serveMockWms(pathname, res)) return;
    res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ message: `后端不可用（${API_TARGET}）：${err.message}` }));
  });
  req.pipe(upstream);
}

/** 浏览器自检回执：打印到控制台，便于无人值守排查。 */
function handleDiag(req, res, kind) {
  const url = new URL(req.url, 'http://localhost');
  const params = Object.fromEntries(url.searchParams.entries());
  if (kind === 'selfcheck') {
    console.log(`[自检] ok=${params.ok} ${params.err ?? ''} moves=${params.moves ?? '-'} meshes=${params.meshes ?? '-'} calls=${params.calls ?? '-'} lum=${params.lum ?? '-'} nonBg=${params.nonbg ?? '-'}%`);
  } else if (params.kind !== 'alive') {
    console.log(`[页面诊断] ${params.kind}: ${params.msg}`);
  } else if (!aliveLogged && (params.msg ?? '').includes('src=mini-wms')) {
    // 心跳里出现「mini-wms 实时」说明已接上真实后端，打印一次便于确认
    console.log(`[心跳] ${params.msg}`);
    aliveLogged = true;
  }
  res.writeHead(204).end();
}

const server = http.createServer(async (req, res) => {
  const pathname = (req.url || '/').split('?')[0];

  if (pathname.startsWith('/__diag')) return handleDiag(req, res, 'diag');
  if (pathname.startsWith('/__selfcheck')) return handleDiag(req, res, 'selfcheck');
  if (pathname.startsWith('/api/')) return proxy(req, res, pathname);

  const file = resolveFile(req.url || '/');
  if (!file) {
    res.writeHead(403).end('forbidden');
    return;
  }
  try {
    const info = await stat(file);
    if (!info.isFile()) {
      res.writeHead(404).end('not found');
      return;
    }
    res.writeHead(200, {
      'content-type': MIME[extname(file).toLowerCase()] ?? 'application/octet-stream',
      'content-length': info.size,
      'cache-control': 'no-cache',
    });
    createReadStream(file).pipe(res);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(`404 ${req.url}`);
  }
});

server.listen(PORT, HOST, () => {
  console.log('════════════════════════════════════════════════════════');
  console.log('  无人行车库区 · 演示系统（本地 http 版）');
  console.log(`  菜单首页 : http://127.0.0.1:${PORT}/index.html   （3D场景 / 数据库展示 / 数字孪生 / 坐标调试）`);
  console.log('  单页直链 : /warehouse-3d.html   /db.html   /twin.html   /warehouse-debug.html');
  console.log(`  自检页面 : http://127.0.0.1:${PORT}/selfcheck.html`);
  console.log(`  后端代理 : /api/* → ${API_TARGET}（后端未启动时页面自动用内置仿真引擎）`);
  console.log('  接真实后端：页面右上角「接入真实后端」，或地址后加 ?http=1');
  if (LAN) {
    const ips = [];
    for (const list of Object.values(networkInterfaces())) {
      for (const item of list ?? []) {
        if (item.family === 'IPv4' && !item.internal) ips.push(item.address);
      }
    }
    console.log('  ── 局域网分享（同一 WiFi 下把下面地址发给朋友）──');
    ips.forEach(ip => console.log(`     http://${ip}:${PORT}/index.html`));
    if (!ips.length) console.log('     未检测到局域网 IP，请检查网络连接');
  } else {
    console.log('  想让朋友也能打开？加参数重启： node serve.mjs --lan');
  }
  console.log('════════════════════════════════════════════════════════');
});
