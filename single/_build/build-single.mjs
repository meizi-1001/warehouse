/**
 * 生成「单文件」数字孪生页面：three.js + 页面代码 + 样式全部内联到一个 html。
 * 产物双击即可打开（file:// 可跑），不需要服务器、不需要联网、不含任何公司信息。
 *
 * 优先使用 rolldown（若外部环境已安装）；否则自动启用内置零依赖 ESM 打包器，在任意仅装有 Node 的机器上均可独立构建。
 *
 * 用法：node build-single.mjs [孪生源码目录] [输出 html] [骨架文件名]
 */
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = resolve(process.argv[2] ?? join(here, '..', '..', 'digital-twin'));
const outFile = resolve(process.argv[3] ?? join(here, '..', '.twin-inline.html'));
const htmlName = process.argv[4] ?? 'twin.html';

const threePath = join(srcDir, 'js', 'vendor', 'three.module.js');
const entry = join(here, 'entry.js');

console.log(`[1/4] 打包入口：${entry}`);
console.log(`      three → ${threePath}`);

async function tryRolldown() {
  const candidates = [
    process.env.ROLLDOWN_CWD,
    join(here, 'package.json'),
    resolve(here, '..', '..', '..', '实习', '实习', 'mini-wms', 'web', 'package.json'),
  ].filter(Boolean);

  for (const pkg of candidates) {
    try {
      const req = createRequire(pkg);
      const { rolldown } = await import(pathToFileURL(req.resolve('rolldown')).href);
      const bundle = await rolldown({
        input: entry,
        resolve: { alias: { three: threePath } },
        logLevel: 'warn',
      });
      const { output } = await bundle.generate({ format: 'iife', name: 'TwinApp' });
      await bundle.close?.();
      return output.filter(c => c.type === 'chunk').map(c => c.code).join('\n');
    } catch {
      /* 尝试下一候选或回退内置零依赖打包器 */
    }
  }
  return null;
}

/** 内置零依赖 ESM → 单 IIFE 打包器（覆盖项目全部静态 import/export 语法，并用 node:vm 校验语法）。 */
async function bundleNative(entryFile) {
  const modules = new Map();

  function resolveSpec(fromFile, spec) {
    if (spec === 'three') return threePath;
    if (spec.startsWith('.')) return resolve(dirname(fromFile), spec);
    throw new Error(`未知裸模块引用 "${spec}"（来自 ${fromFile}）`);
  }

  async function collect(filePath) {
    const abs = resolve(filePath);
    if (modules.has(abs)) return abs;
    modules.set(abs, ''); // 占位防环
    const raw = await readFile(abs, 'utf8');
    const deps = [];

    // 转换静态 ESM 语句为模块注册表调用
    let transformed = raw
      // import * as NS from '...'
      .replace(/^\s*import\s+\*\s+as\s+([A-Za-z_$][\w$]*)\s+from\s+['"]([^'"]+)['"]\s*;?/gm, (_, ns, spec) => {
        const target = resolveSpec(abs, spec);
        deps.push(target);
        return `const ${ns} = __req(${JSON.stringify(target)});`;
      })
      // import { a, b as c } from '...'
      .replace(/^\s*import\s*\{([\s\S]*?)\}\s*from\s*['"]([^'"]+)['"]\s*;?/gm, (_, list, spec) => {
        const target = resolveSpec(abs, spec);
        deps.push(target);
        const bindings = list
          .split(',')
          .map(s => s.trim())
          .filter(Boolean)
          .map(s => s.replace(/\s+as\s+/, ': '))
          .join(', ');
        return `const { ${bindings} } = __req(${JSON.stringify(target)});`;
      })
      // import '...' (side-effect only)
      .replace(/^\s*import\s+['"]([^'"]+)['"]\s*;?/gm, (_, spec) => {
        const target = resolveSpec(abs, spec);
        deps.push(target);
        return `__req(${JSON.stringify(target)});`;
      })
      // export { a, b as c } from '...'
      .replace(/^\s*export\s*\{([\s\S]*?)\}\s*from\s*['"]([^'"]+)['"]\s*;?/gm, (_, list, spec) => {
        const target = resolveSpec(abs, spec);
        deps.push(target);
        const assigns = list
          .split(',')
          .map(s => s.trim())
          .filter(Boolean)
          .map(s => {
            const [local, exported] = s.split(/\s+as\s+/).map(x => x.trim());
            return `__exp[${JSON.stringify(exported || local)}] = __src[${JSON.stringify(local)}];`;
          })
          .join(' ');
        return `{ const __src = __req(${JSON.stringify(target)}); ${assigns} }`;
      });

    const localExports = [];
    // export class / function / async function / const / let
    transformed = transformed.replace(
      /^\s*export\s+(async\s+function|function|class|const|let)\s+([A-Za-z_$][\w$]*)/gm,
      (_, kw, name) => {
        localExports.push([name, name]);
        return `${kw} ${name}`;
      },
    );
    // export { a, b as c }
    transformed = transformed.replace(/^\s*export\s*\{([\s\S]*?)\}\s*;?/gm, (_, list) => {
      list
        .split(',')
        .map(s => s.trim())
        .filter(Boolean)
        .forEach(s => {
          const [local, exported] = s.split(/\s+as\s+/).map(x => x.trim());
          localExports.push([local, exported || local]);
        });
      return '';
    });

    if (localExports.length) {
      const getters = localExports
        .map(([local, exported]) => `${JSON.stringify(exported)}: () => ${local}`)
        .join(', ');
      transformed += `\n__def(__exp, { ${getters} });\n`;
    }

    // 剥离大体积 JSDoc 注释减小单文件尺寸（保留许可证头之外的运行逻辑）
    if (abs.includes('vendor')) {
      transformed = transformed.replace(/\/\*\*[\s\S]*?\*\//g, '');
    }

    for (const d of deps) await collect(d);
    modules.set(abs, transformed);
    return abs;
  }

  const rootId = await collect(entryFile);
  const idMap = new Map();
  let idx = 0;
  for (const abs of modules.keys()) {
    idMap.set(abs, `./${relative(srcDir, abs).replace(/\\/g, '/')}_${idx++}`);
  }

  const entries = [];
  for (const [abs, body] of modules.entries()) {
    let rewritten = body;
    for (const [origAbs, shortId] of idMap.entries()) {
      rewritten = rewritten.split(JSON.stringify(origAbs)).join(JSON.stringify(shortId));
    }
    entries.push(`${JSON.stringify(idMap.get(abs))}: function(__exp, __req, __def) {\n${rewritten}\n}`);
  }

  return `(function() {\n"use strict";\nconst __mods = {\n${entries.join(',\n')}\n};\nconst __cache = Object.create(null);\nfunction __def(obj, map) {\n  for (const k of Object.keys(map)) Object.defineProperty(obj, k, { enumerable: true, get: map[k] });\n}\nfunction __req(id) {\n  if (__cache[id]) return __cache[id];\n  const exp = Object.create(null);\n  __cache[id] = exp;\n  __mods[id](exp, __req, __def);\n  return exp;\n}\n__req(${JSON.stringify(idMap.get(rootId))});\n})();`;
}

let code = await tryRolldown();
if (code) {
  console.log(`      rolldown 打包完成：${(code.length / 1024).toFixed(0)} KB`);
} else {
  code = await bundleNative(entry);
  new vm.Script(code, { filename: 'twin-bundle.js' });
  console.log(`      内置零依赖打包完成（vm 语法校验通过）：${(code.length / 1024).toFixed(0)} KB`);
}

if (/require\(['"]three['"]\)/.test(code)) throw new Error('打包后仍残留 require("three")，alias 未生效');

const html = await readFile(join(srcDir, htmlName), 'utf8');
const css = await readFile(join(srcDir, 'assets', 'app.css'), 'utf8');
console.log('[2/4] 内联样式');

let out = html;

// 1) 样式表外链 → <style>
const linkTag = '<link rel="stylesheet" href="./assets/app.css" />';
if (!out.includes(linkTag)) throw new Error('找不到样式外链标签，页面骨架可能已变');
out = out.split(linkTag).join(`<style>\n${css}\n</style>`);

// 2) importmap 整块删掉（打包后不需要）
const imStart = out.indexOf('<script type="importmap">');
if (imStart >= 0) {
  const imEnd = out.indexOf('</script>', imStart);
  out = out.slice(0, imStart) + out.slice(imEnd + '</script>'.length);
}

// 3) module 入口 → 内联 IIFE（使用函数替换避免代码中的 $& / $' 触发特殊替换模式）
const moduleTag = '<script type="module" src="./js/main.js"></script>';
if (!out.includes(moduleTag)) throw new Error('找不到 module 入口标签，页面骨架可能已变');
out = out.split(moduleTag).join(`<script>\n${code}\n</script>`);

out = out.replace(/<title>[\s\S]*?<\/title>/, '<title>数字孪生 · 无人行车库区</title>');

if (out.includes('type="importmap"')) throw new Error('内联失败：importmap 未移除');
if (out.includes(moduleTag)) throw new Error('内联失败：module 入口未替换');

await writeFile(outFile, out, 'utf8');
console.log(`[3/4] 已写入：${outFile}（${(out.length / 1024 / 1024).toFixed(2)} MB）`);

for (const marker of ['WebGLRenderer', 'TwinEngine', 'OrbitControls', '数字孪生']) {
  if (!out.includes(marker)) throw new Error(`自检失败：产物缺少 ${marker}`);
}
const brand = ['宝信', 'Baosight', 'baosight'].filter(w => out.includes(w));
if (brand.length) throw new Error(`产物含公司印记：${brand.join(',')}`);
console.log('[4/4] 自检通过：three.js / 引擎 / 控制器已内联，且无公司印记');
