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
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)));
const ARGS = process.argv.slice(2);
const PORT = Number(ARGS.find(a => /^\d+$/.test(a)) || process.env.TWIN_PORT || 7788);
// --lan：绑定 0.0.0.0，同一局域网内的手机/另一台电脑可直接访问（演示给同事/朋友看时最方便）
const LAN = ARGS.includes('--lan') || process.env.TWIN_LAN === '1';
const HOST = LAN ? '0.0.0.0' : '127.0.0.1';
const API_TARGET = process.env.TWIN_API || 'http://127.0.0.1:19126';
const BACKEND = new URL(API_TARGET);
let aliveLogged = false;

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

/** 反向代理到 mini-wms 后端（同时支持 SSE 文本流）。 */
function proxy(req, res) {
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
  if (pathname.startsWith('/api/')) return proxy(req, res);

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
