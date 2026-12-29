// 產生公開體驗版的靜態網站（dist-demo），可放在 GitHub Pages 這類只提供檔案的網站。
import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OUT = path.join(ROOT, 'dist-demo');
const from = (...p) => path.join(ROOT, ...p);
const to = (...p) => path.join(OUT, ...p);

// 保留 dist-demo 裡的 .git，方便接續發布到 gh-pages 分支。
for (const f of await readdir(OUT).catch(() => [])) if (f !== '.git') await rm(path.join(OUT, f), { recursive: true, force: true });
await cp(from('public'), OUT, { recursive: true });
await cp(from('demo', 'transport.js'), to('js', 'transport.js'));
for (const f of ['local-api.mjs', 'pg-error.mjs', 'worker.js', 'demo.css']) await cp(from('demo', f), to('demo', f));
await cp(from('db'), to('demo', 'db'), { recursive: true });
await mkdir(to('server'));
for (const f of ['api.mjs', 'core.mjs']) await cp(from('server', f), to('server', f));
await mkdir(to('scripts'));
await cp(from('scripts', 'seed.mjs'), to('scripts', 'seed.mjs'));

// PGlite 只複製瀏覽器會用到的檔案。
const PG = from('node_modules', '@electric-sql', 'pglite');
await mkdir(to('demo', 'pglite', 'worker'), { recursive: true });
for (const f of await readdir(path.join(PG, 'dist'))) {
  if (/^(index|chunk-\w+)\.js$|\.(wasm|data)$/.test(f)) await cp(path.join(PG, 'dist', f), to('demo', 'pglite', f));
}
const big = await Promise.all(['pglite.wasm', 'pglite.data', 'initdb.wasm'].map(async (name) => ({ name, size: (await stat(to('demo', 'pglite', name))).size })));
await writeFile(to('demo', 'assets.json'), JSON.stringify(big));
await cp(path.join(PG, 'dist', 'worker', 'index.js'), to('demo', 'pglite', 'worker', 'index.js'));
await cp(path.join(PG, 'LICENSE'), to('demo', 'pglite', 'LICENSE.txt'));

// 改成相對路徑，讓網站可以放在子目錄。
for (const f of ['index.html', 'admin.html']) {
  const html = (await readFile(to(f), 'utf8'))
    .replace(/(href|src)="\//g, '$1="./')
    .replace('</title>', '（體驗版）</title>\n<meta name="robots" content="noindex">')
    .replace('</head>', '<link rel="stylesheet" href="./demo/demo.css">\n</head>');
  await writeFile(to(f), html);
}
await writeFile(to('.nojekyll'), '');
console.log(`體驗版已產生：${OUT}`);
