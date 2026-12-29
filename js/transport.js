// 體驗版：取代 public/js/transport.js，把請求交給瀏覽器內的資料庫。
import { PGliteWorker } from '../demo/pglite/worker/index.js';
import { createLocalApi } from '../demo/local-api.mjs';

const here = (file) => new URL(file, document.baseURI).href;
const enc = encodeURIComponent;
const TOKEN = 'shop-demo-session'; // sessionStorage：每個分頁可以是不同身分

export const paths = {
  student: './index.html',
  admin: './admin.html',
  product: (code) => `${here('index.html')}?r=${code}`,
  scanned: () => /^\w{8}$/.exec(new URLSearchParams(location.search).get('r') ?? '')?.[0] ?? null,
  google: () => '#',
  devLogin: (user, code) => (user.role === 'student' ? `./index.html?as=${enc(user.email)}${code ? `&r=${code}` : ''}` : `./admin.html?as=${enc(user.email)}`),
};

const app = document.getElementById('app');
app.replaceChildren(note('正在準備體驗版…'));
document.body.prepend(banner());
const ready = open();
ready.catch((e) => {
  console.error(e);
  app.replaceChildren(note('體驗版無法在這個瀏覽器啟動。請更新瀏覽器，或改用一般視窗（非無痕）的 Chrome、Edge 或 Safari 再試。'));
});

/** 先下載較大的資料庫檔案並顯示進度；worker 之後會直接使用瀏覽器的快取。 */
async function download() {
  const files = await (await fetch(here('demo/assets.json'))).json();
  const total = files.reduce((n, f) => n + f.size, 0);
  let done = 0;
  await Promise.all(files.map(async (f) => {
    const reader = (await fetch(here(`demo/pglite/${f.name}`))).body.getReader();
    for (let r = await reader.read(); !r.done; r = await reader.read()) {
      done += r.value.length;
      const p = app.querySelector('.login p');
      if (p) p.textContent = `正在準備體驗版…${Math.min(100, Math.round((done / total) * 100))}%（第一次開啟需下載約 5 MB）`;
    }
  }));
}

async function open() {
  await download();
  const files = ['001_schema.sql', '002_functions.sql', '003_permissions.sql'];
  const sql = await Promise.all(files.map(async (f) => (await fetch(here(`demo/db/${f}`))).text()));
  const db = await PGliteWorker.create(new Worker(here('demo/worker.js'), { type: 'module' }), { dataDir: 'idb://campus-shop-demo' });
  const api = createLocalApi(db, sql);
  await navigator.locks.request('campus-shop-demo-setup', () => api.setup());
  const q = new URLSearchParams(location.search);
  if (q.has('as')) {
    sessionStorage.setItem(TOKEN, await api.login(q.get('as')));
    q.delete('as');
    history.replaceState(null, '', `${location.pathname}${q.size ? `?${q}` : ''}${location.hash}`);
  }
  return api;
}

export async function send(method, path, body, background) {
  const api = await ready;
  const r = await api.send(sessionStorage.getItem(TOKEN), method, path, body, background);
  if (path === '/auth/logout') sessionStorage.removeItem(TOKEN);
  return r;
}

export async function loadImage(img, product) {
  const { data } = await send('GET', `/products/${product.id}/image`, undefined, true);
  if (data?.raw) img.src = URL.createObjectURL(new Blob([data.raw], { type: data.type }));
}

function note(text) {
  const main = document.createElement('main');
  main.className = 'login';
  const p = document.createElement('p');
  p.textContent = text;
  main.append(p);
  return main;
}

function banner() {
  const el = document.createElement('div');
  el.className = 'demo-banner';
  const text = document.createElement('p');
  text.textContent = '體驗版：帳號和商品都是假的，操作只存在這個瀏覽器，請勿輸入真實學生資料。';
  const link = document.createElement('a');
  link.href = './index.html?switch=1';
  link.textContent = '另開分頁換身分';
  link.target = '_blank';
  link.rel = 'noopener'; // 新分頁使用獨立的登入狀態
  const reset = document.createElement('button');
  reset.textContent = '重設資料';
  reset.addEventListener('click', async () => {
    if (!confirm('要清除這個瀏覽器裡的操作，恢復成最初的測試資料嗎？')) return;
    reset.disabled = true;
    const api = await ready;
    await navigator.locks.request('campus-shop-demo-setup', () => api.setup({ reset: true }));
    sessionStorage.removeItem(TOKEN);
    location.href = './index.html';
  });
  const source = document.createElement('a');
  source.href = 'https://github.com/ctassistant-rgb/campus-shop';
  source.textContent = '安裝說明';
  el.append(text, link, reset, source);
  return el;
}
