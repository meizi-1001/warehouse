/**
 * 生成「单文件 · 三合一」演示页：菜单 + 数据库展示 + 数字孪生驾驶舱，全部内联进一个 html。
 *
 * 说明：3D场景（21 个 glTF / 54 MB 模型）受 file:// CORS 限制无法内联，单文件里保留入口按钮，
 *       点击会打开本地服务地址（需先 node serve.mjs）。
 *
 * 用法：node build-single-app.mjs [已内联的孪生html路径]
 *       若未传参数，会自动调用同目录 build-single.mjs 打包最新 digital-twin 源码并清理临时文件。
 */
import { execFileSync } from 'node:child_process';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const twinDir = resolve(here, '..', '..', 'digital-twin');
const outFile = resolve(here, '..', 'index.html');
const tempTwin = join(here, '.twin-inline.tmp.html');

const b64 = s => Buffer.from(s, 'utf8').toString('base64');

// 1) 孪生页：若未显式传入已内联文件，则自动执行 build-single.mjs 从最新源码构建
let twinHtmlPath = process.argv[2] ? resolve(here, process.argv[2]) : null;
let cleanupTemp = false;
if (!twinHtmlPath) {
  execFileSync(process.execPath, [join(here, 'build-single.mjs'), twinDir, tempTwin, 'twin.html'], {
    stdio: 'inherit',
  });
  twinHtmlPath = tempTwin;
  cleanupTemp = true;
}

let twinDoc = await readFile(twinHtmlPath, 'utf8');
if (cleanupTemp) await rm(tempTwin, { force: true });
if (twinDoc.includes('type="module" src=')) {
  throw new Error('输入的孪生页仍是源码骨架（引用 js/main.js）。请勿直接传 digital-twin/twin.html，不传参即可自动打包。');
}

// 2) 数据库展示：把 data/mock-db.js 内联进页面
let dbDoc = await readFile(join(twinDir, 'db.html'), 'utf8');
const mockData = await readFile(join(twinDir, 'data', 'mock-db.js'), 'utf8');
if (!dbDoc.includes('<script src="./data/mock-db.js"></script>')) {
  throw new Error('db.html 里找不到 ./data/mock-db.js 的 script 标签，结构与预期不符');
}
dbDoc = dbDoc.replace('<script src="./data/mock-db.js"></script>', () => `<script>\n${mockData}\n</script>`);

// 3) 外壳：菜单 + 双 blob iframe 保活切换 + 3D 场景入口
const shell = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>无人行车库区 · 演示系统（单文件）</title>
<style>
:root{--bg:#070b11;--side:#0c131c;--side2:#101a25;--line:#1b2836;--text:#cdd9e6;--muted:#71869c;--accent:#22d3ee;--mono:ui-monospace,Consolas,monospace}
*{box-sizing:border-box}
html,body{margin:0;height:100%;background:var(--bg);color:var(--text);font:13px/1.5 system-ui,'Microsoft YaHei',sans-serif;overflow:hidden}
header{height:48px;display:flex;align-items:center;gap:12px;padding:0 14px;background:linear-gradient(180deg,#0e1723,#0a1118);border-bottom:1px solid var(--line)}
header .t{font-size:13.5px;font-weight:600}
header .sub{font-family:var(--mono);font-size:10.5px;color:var(--muted)}
header .sp{flex:1}
header button{background:#10202e;border:1px solid #1e3346;color:#c8d8e8;border-radius:6px;padding:5px 11px;font-size:12px;cursor:pointer}
header button:hover{border-color:var(--accent);color:#fff}
.app{display:grid;grid-template-columns:216px 1fr;height:calc(100vh - 48px)}
aside{background:var(--side);border-right:1px solid var(--line);padding:8px 0;overflow:auto;display:flex;flex-direction:column}
aside .g{padding:10px 16px 4px;font-size:10.5px;color:#5b7085;letter-spacing:.5px}
aside .item{display:flex;align-items:center;gap:10px;padding:9px 16px;cursor:pointer;color:#a9bccd;border-left:3px solid transparent;user-select:none}
aside .item:hover{background:var(--side2);color:#e6f2ff}
aside .item.active{background:rgba(34,211,238,.12);border-left-color:var(--accent);color:#eaf9ff}
aside .item .i{width:16px;text-align:center;color:var(--accent)}
aside .div{height:1px;background:var(--line);margin:8px 12px}
aside .foot{margin-top:auto;padding:10px 16px;font-family:var(--mono);font-size:10px;color:#4f6376}
main{position:relative;min-width:0}
iframe.pane{position:absolute;inset:0;width:100%;height:100%;border:0;background:var(--bg);display:none}
iframe.pane.active{display:block}
#hint{position:absolute;inset:0;display:none;flex-direction:column;align-items:center;justify-content:center;gap:10px;background:rgba(7,11,17,.94);text-align:center;padding:24px;z-index:6}
#hint.show{display:flex}
#hint b{font-size:15px}
#hint code{font-family:var(--mono);font-size:12px;color:var(--accent);background:#0b1520;border:1px solid var(--line);padding:3px 8px;border-radius:5px}
#hint .small{font-size:11.5px;color:var(--muted);max-width:560px;line-height:1.7}
</style>
</head>
<body>
<header>
  <span class="t">无人行车库区 · 演示系统</span>
  <span class="sub" id="crumb">数据库展示</span>
  <span class="sp"></span>
  <button id="btn-3d">打开 3D场景（本地服务）</button>
</header>
<div class="app">
  <aside id="menu">
    <div class="g">场景</div>
    <div class="item" data-page="scene"><span class="i">▣</span>3D场景</div>
    <div class="item active" data-page="db"><span class="i">▤</span>数据库展示</div>
    <div class="div"></div>
    <div class="g">孪生</div>
    <div class="item" data-page="twin"><span class="i">◈</span>数字孪生驾驶舱</div>
    <div class="foot">单文件版 · 不需要服务器/网络</div>
  </aside>
  <main id="host">
    <div id="hint">
      <b>3D场景需要本地服务</b>
      <div class="small">该页要加载 21 个 glTF 模型（约 54 MB），浏览器不允许用 file:// 读取，所以不在单文件里。</div>
      <div class="small">打开方式：<code>node digital-twin/serve.mjs</code>，然后访问<br /><code>http://127.0.0.1:7788/index.html</code></div>
    </div>
  </main>
</div>

<script id="doc-twin" type="text/plain">__TWIN_B64__</script>
<script id="doc-db" type="text/plain">__DB_B64__</script>
<script>
(function () {
  const NAMES = { scene: '3D场景', db: '数据库展示', twin: '数字孪生驾驶舱' };
  const host = document.getElementById('host');
  const hint = document.getElementById('hint');
  const crumb = document.getElementById('crumb');
  const items = [...document.querySelectorAll('#menu .item')];
  const panes = new Map();

  function decode(id) {
    const raw = document.getElementById(id).textContent.trim();
    const bytes = Uint8Array.from(atob(raw), c => c.charCodeAt(0));
    return new Blob([bytes], { type: 'text/html;charset=utf-8' });
  }
  const urls = { twin: URL.createObjectURL(decode('doc-twin')), db: URL.createObjectURL(decode('doc-db')) };

  function ensurePane(page) {
    let f = panes.get(page);
    if (f) return f;
    f = document.createElement('iframe');
    f.className = 'pane';
    f.title = NAMES[page] || page;
    f.setAttribute('allow', 'webgl; fullscreen');
    f.src = urls[page];
    host.insertBefore(f, hint);
    panes.set(page, f);
    return f;
  }

  function go(page) {
    items.forEach(i => i.classList.toggle('active', i.dataset.page === page));
    crumb.textContent = NAMES[page] || '';
    document.title = (NAMES[page] || '') + ' · 无人行车库区';
    if (page === 'scene') {
      panes.forEach(f => f.classList.remove('active'));
      hint.classList.add('show');
      return;
    }
    hint.classList.remove('show');
    const activePane = ensurePane(page);
    panes.forEach((f, k) => f.classList.toggle('active', k === page));
    requestAnimationFrame(() => {
      try { activePane.contentWindow?.dispatchEvent(new Event('resize')); } catch {}
    });
  }

  document.getElementById('menu').addEventListener('click', e => {
    const it = e.target.closest('.item[data-page]');
    if (it) go(it.dataset.page);
  });
  document.getElementById('btn-3d').addEventListener('click', () => {
    window.open('http://127.0.0.1:7788/warehouse-3d.html', '_blank');
  });
  // ?page=db / ?page=twin / ?page=scene 直达
  const want = new URLSearchParams(location.search).get('page');
  go(['db', 'twin', 'scene'].includes(want) ? want : 'db');
})();
</script>
</body>
</html>`;

const out = shell
  .replace('__TWIN_B64__', () => b64(twinDoc))
  .replace('__DB_B64__', () => b64(dbDoc));

if (out.includes('__TWIN_B64__') || out.includes('__DB_B64__')) throw new Error('占位符未替换');
await writeFile(outFile, out, 'utf8');

console.log(`已生成：${outFile}`);
console.log(`  twin ${(twinDoc.length / 1024 / 1024).toFixed(2)} MB  ·  db ${(dbDoc.length / 1024).toFixed(0)} KB  ·  总 ${(out.length / 1024 / 1024).toFixed(2)} MB`);
for (const marker of ['数据库展示', '数字孪生驾驶舱', '3D场景']) {
  if (!out.includes(marker)) throw new Error('自检失败（外壳缺少）: ' + marker);
}
const grab = id => {
  const m = out.match(new RegExp('id="' + id + '"[^>]*>([A-Za-z0-9+/=\\s]+)<'));
  if (!m) throw new Error('自检失败：找不到 ' + id);
  return Buffer.from(m[1].replace(/\s/g, ''), 'base64').toString('utf8');
};
const twinDecoded = grab('doc-twin');
const dbDecoded = grab('doc-db');
if (!twinDecoded.includes('WebGLRenderer')) throw new Error('孪生文档缺少 three.js');
if (!twinDecoded.includes('TwinEngine')) throw new Error('孪生文档缺少引擎');
if (!dbDecoded.includes('MOCK_DB')) throw new Error('数据库文档缺少演示数据');
for (const [name, doc] of [['孪生', twinDecoded], ['数据库', dbDecoded]]) {
  const brand = ['宝信', 'Baosight', 'baosight'].filter(w => doc.includes(w));
  if (brand.length) throw new Error(name + '文档含公司印记：' + brand.join(','));
}
console.log('自检通过：菜单 + 数据库 + 孪生均内联，且无公司印记');
