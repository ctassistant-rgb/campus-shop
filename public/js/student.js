import { api, busy, h, loginView, logout, openDialog, signed, statusTag, TASK_TYPE, toast, when } from './ui.js';
import { scan } from './scanner.js';
import { loadImage, paths } from './transport.js';

const root = document.getElementById('app');
const TABS = [['shop', '商店'], ['points', '我的點數'], ['orders', '兌換紀錄'], ['tasks', '任務']];
const state = { me: null, home: null, products: [], tab: 'shop' };

window.addEventListener('logged-out', () => { if (state.me) location.href = paths.student; });
start();

async function start() {
  const scanned = paths.scanned();
  try {
    state.me = await api('GET', '/me');
  } catch (e) {
    root.replaceChildren(e.status === 401 ? await loginView('student', scanned)
      : h('main.login', null, h('h1', null, '校園無人商店'), h('p.error', null, e.message), h('button.primary', { onclick: () => location.reload() }, '重新整理')));
    return;
  }
  if (state.me.role !== 'student') { location.replace(paths.admin); return; }
  await refresh();
  setInterval(poll, 10000);
  if (scanned) {
    history.replaceState(null, '', paths.student);
    lookup(scanned);
  }
}

async function refresh() {
  [state.home, state.products] = await Promise.all([api('GET', '/student/home'), api('GET', '/student/products')]);
  render();
}

// 背景更新：老師核准或駁回後主動告知。不會延長閒置登出的時間。
async function poll() {
  if (document.hidden) return;
  try {
    const before = new Map(state.home.redemptions.map((r) => [r.id, r.status]));
    const opts = { background: true };
    const [home, products] = await Promise.all([api('GET', '/student/home', undefined, opts), api('GET', '/student/products', undefined, opts)]);
    const changed = JSON.stringify([home, products]) !== JSON.stringify([state.home, state.products]);
    state.home = home;
    state.products = products;
    if (changed) render();
    for (const r of home.redemptions) {
      if (!r.mine || before.get(r.id) !== 'pending' || r.status === 'pending') continue;
      if (r.status === 'completed') toast(`老師已核准「${r.product_name}」，可以領取了。`);
      if (r.status === 'rejected') toast(`「${r.product_name}」沒有核准，${r.cost} 點已退回。`, 'error');
    }
  } catch { /* 下一次再試；逾時登出由 logged-out 處理 */ }
}

const accountName = (id) => state.home.accounts.find((a) => a.id === id)?.name ?? null;

function render() {
  const [own, ...groups] = state.home.accounts;
  const waiting = state.home.redemptions.filter((r) => r.mine && r.status === 'pending');
  root.replaceChildren(h('div.student', null,
    h('aside', null,
      h('div.who', null, h('span', null, state.me.label), h('button.quiet', { onclick: busy(logout) }, '登出')),
      h('div.balance', null, h('span', null, '我的點數'), h('strong', null, own.balance)),
      groups.length > 0 && h('ul.group-balances', null, groups.map((g) => h('li', null, h('span', null, g.name), h('b', null, `${g.balance} 點`)))),
      h('button.scan', { onclick: () => scan(lookup) }, scanIcon(), '掃描兌換'),
      h('nav', { 'aria-label': '主要功能' }, TABS.map(([id, text]) => h('button', {
        'aria-current': state.tab === id ? 'page' : null,
        onclick: () => { state.tab = id; render(); window.scrollTo(0, 0); },
      }, text)))),
    h('main', null,
      waiting.length > 0 && state.tab !== 'orders' && h('button.waiting', { onclick: () => { state.tab = 'orders'; render(); } },
        `${waiting.length} 筆兌換等待老師核准，請把商品拿給老師確認。`),
      VIEWS[state.tab]())));
}

const VIEWS = {
  shop: () => h('section', null, h('h1', null, '現在可以換什麼'),
    state.products.length ? h('div.shelf', null, state.products.map(productCard)) : h('p.empty', null, '目前沒有上架的商品。')),

  points: () => h('section', null, h('h1', null, '點數紀錄'),
    state.home.ledger.length ? h('ul.rows', null, state.home.ledger.map((l) => h('li', null,
      h('div', null, h('b', null, l.reason), h('small', null, [when(l.created_at), accountName(l.account_id)].filter(Boolean).join('・'))),
      h('div.num', null, h('b', { className: l.delta > 0 ? 'plus' : '' }, signed(l.delta)), h('small', null, `剩 ${l.balance_after} 點`)))))
      : h('p.empty', null, '還沒有點數紀錄。完成任務後，老師會發點數給你。')),

  orders: () => h('section', null, h('h1', null, '兌換紀錄'),
    state.home.redemptions.length ? h('ul.rows', null, state.home.redemptions.map((r) => h('li', null,
      h('div', null, h('b', null, r.product_name), h('small', null, `${r.code}・${when(r.created_at)}`),
        accountName(r.account_id) && h('small', null, `使用「${accountName(r.account_id)}」的點數${r.mine ? '' : '，由組員兌換'}`),
        r.decision_note && h('small', null, `老師說明：${r.decision_note}`)),
      h('div.num', null, statusTag(r.status), h('small', null, `${r.cost} 點`),
        r.mine && r.status === 'pending' && h('button.small', { onclick: () => confirmCancel(r) }, '取消兌換')))))
      : h('p.empty', null, '還沒有兌換過商品。')),

  tasks: () => h('section', null, h('h1', null, '進行中的任務'),
    state.home.tasks.length ? h('ul.rows', null, state.home.tasks.map((t) => h('li', null,
      h('div', null, h('b', null, t.name), t.description && h('span', null, t.description),
        h('small', null, [TASK_TYPE[t.type], t.award_to === 'group' ? '小組任務' : null, t.ends_at ? `${when(t.ends_at)} 截止` : null].filter(Boolean).join('・'))),
      h('div.num', null, h('b', { className: 'plus' }, `${t.points} 點`), h('small', null, t.awarded ? '已得到點數' : '尚未得到')))))
      : h('p.empty', null, '目前沒有進行中的任務。')),
};

function picture(p) {
  if (!p.has_image && !p.hasImage) return h('div.picture', null, h('span', { 'aria-hidden': 'true' }, p.name.slice(0, 1)));
  const img = h('img', { alt: '', loading: 'lazy' });
  loadImage(img, p);
  return h('div.picture', null, img);
}

function productCard(p) {
  const note = p.sold_out ? '已換完' : p.upcoming ? `${when(p.available_from)} 開放` : p.stock !== null ? `剩 ${p.stock} 件` : '';
  return h('article.product', { className: `product${p.sold_out || p.upcoming ? ' off' : ''}` },
    picture(p),
    h('div.tag', null, h('h2', null, p.name), h('p.price', null, h('b', null, p.cost), ' 點')),
    h('p.detail', null, p.description, note && h('span.stock', null, note)));
}

async function lookup(code) {
  try {
    confirmRedeem(await api('GET', `/student/lookup/${encodeURIComponent(code)}`));
  } catch (e) { toast(e.message, 'error'); }
}

function confirmRedeem(p) {
  const key = crypto.randomUUID(); // 同一次確認共用一個編號，重送也不會重複扣點
  let [chosen] = p.accounts; // 預設個人點數；要用小組點數必須自己選，避免誤用全組的點數
  const body = h('div.confirm');
  const d = openDialog('確認兌換', body);
  const draw = () => {
    const ok = !chosen.problem;
    body.replaceChildren(
      h('div.confirm-item', null, picture(p), h('div', null, h('h3', null, p.name), p.description && h('p', null, p.description),
        h('p.price', null, h('b', null, p.cost), ' 點'), p.stock !== null && h('small', null, `剩 ${p.stock} 件`))),
      p.accounts.length > 1 && h('fieldset', null, h('legend', null, '使用哪裡的點數？'),
        p.accounts.map((a) => h('label.check', null,
          h('input', { type: 'radio', name: 'account', checked: a === chosen, onchange: () => { chosen = a; draw(); } }),
          `${a.name ?? '我的點數'}（${a.balance} 點）`))),
      ok ? h('p.after', null, `兌換後，${chosen.name ? `「${chosen.name}」` : '我的點數'}剩下 ${chosen.balance - p.cost} 點`) : h('p.error', { role: 'alert' }, chosen.problem.message),
      h('div.actions', null, h('button', { onclick: () => d.close() }, ok ? '不換了' : '關閉'),
        ok && h('button.primary', {
          onclick: busy(async () => {
            const r = await api('POST', '/student/redemptions', { code: p.code, account: chosen.id, cost: p.cost, key });
            body.replaceChildren(h('div.done', null,
              h('p.done-title', null, '已送出，等老師核准'),
              h('p', null, `請把「${p.name}」拿給老師確認，核准後就可以帶走。`),
              h('p.receipt', null, r.code),
              h('p.small', null, `已先保留 ${p.cost} 點和 1 件商品；沒有核准會全部退回。`),
              h('button.primary', { onclick: () => d.close() }, '知道了')));
            state.tab = 'orders';
            await refresh();
          }),
        }, `用 ${p.cost} 點兌換`)));
  };
  draw();
}

function confirmCancel(r) {
  const d = openDialog('取消兌換', h('div', null, h('p', null, `要取消「${r.product_name}」嗎？${r.cost} 點會退回，商品請放回原位。`),
    h('div.actions', null, h('button', { onclick: () => d.close() }, '保留兌換'),
      h('button.primary', {
        onclick: busy(async () => {
          await api('POST', `/student/redemptions/${r.id}/cancel`, {});
          d.close();
          await refresh();
          toast(`已取消，${r.cost} 點已退回。`);
        }),
      }, '取消兌換'))));
}

function scanIcon() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', 'M3 8V3h5M16 3h5v5M21 16v5h-5M8 21H3v-5M7 7h4v4H7zM13 7h4v4h-4zM7 13h4v4H7zM13 13h2v2h-2zM15 15h2v2h-2z');
  svg.append(path);
  return svg;
}
