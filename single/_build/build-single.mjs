/**
 * 生成「单文件」数字孪生页面：three.js + 页面代码 + 样式全部内联到一个 index.html。
 * 产物双击即可打开（file:// 可跑），不需要服务器、不需要联网、不含任何公司信息。
 *
 * 用法：node build-single.mjs <孪生源码目录> <输出 html>
 */
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = resolve(process.argv[2] ?? join(here, '..', 'digital-twin'));
const outFile = resolve(process.argv[3] ?? join(here, '..', 'single', 'index.html'));
const htmlName = process.argv[4] ?? 'index.html'; // 骨架文件名：index.html / twin.html

const requireFromWeb = createRequire(
  process.env.ROLLDOWN_CWD ?? resolve(here, '..', '..', '..', '实习', '实习', 'mini-wms', 'web', 'package.json'),
);
const { rolldown } = await import(pathToFileURL(requireFromWeb.resolve('rolldown')).href);

const threePath = join(srcDir, 'js', 'vendor', 'three.module.js');
const entry = join(here, 'entry.js');

console.log(`[1/4] 打包入口：${entry}`);
console.log(`      three → ${threePath}`);

const bundle = await rolldown({
  input: entry,
  resolve: { alias: { three: threePath } },
  logLevel: 'warn',
});
const { output } = await bundle.generate({ format: 'iife', name: 'TwinApp' });
await bundle.close?.();

const code = output.filter(c => c.type === 'chunk').map(c => c.code).join('\n');
if (/require\(['"]three['"]\)/.test(code)) throw new Error('打包后仍残留 require("three")，alias 未生效');
console.log(`      打包完成：${(code.length / 1024).toFixed(0)} KB`);

const html = await readFile(join(srcDir, htmlName), 'utf8');
const css = await readFile(join(srcDir, 'assets', 'app.css'), 'utf8');
console.log('[2/4] 内联样式');

// —— 用字面量切片替换，避免正则因换行/属性顺序漏匹配 ——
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

// 3) module 入口 → 内联 IIFE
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
