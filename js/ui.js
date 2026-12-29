// 共用：建立元素、呼叫 API、對話框、訊息與格式。內容一律以文字節點插入，避免 XSS。
import { paths, send } from './transport.js';

export function h(tag, props, ...children) {
  const [name, ...classes] = tag.split('.');
  const el = document.createElement(name || 'div');
  if (classes.length) el.className = classes.join(' ');
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && !k.includes('-') && k !== 'list' && k !== 'form') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.flat(3).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

export class ApiError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

export async function api(method, path, body, { background = false } = {}) {
  let r;
  try {
    r = await send(method, path, body, background);
  } catch {
    throw new ApiError(0, 'OFFLINE', '連不到伺服器，請檢查網路後再試一次。');
  }
  const { status, data } = r;
  if (status === 401) window.dispatchEvent(new Event('logged-out'));
  if (status >= 400) throw new ApiError(status, data.code, data.message ?? '系統發生問題，請稍後再試。');
  return data;
}

let toastTimer;
export function toast(message, kind = 'ok') {
  let el = document.querySelector('.toast');
  if (!el) { el = h('div.toast', { role: 'status' }); document.body.append(el); }
  // 對話框在最上層，訊息要放進開啟中的對話框才看得到。
  (document.querySelector('dialog[open]') ?? document.body).append(el);
  el.textContent = message;
  el.dataset.kind = kind;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 5000);
}

/** 執行動作時停用按鈕，並把錯誤顯示出來。 */
export const busy = (fn) => async (ev) => {
  const btn = ev.currentTarget;
  btn.disabled = true;
  try { await fn(ev); } catch (e) { toast(e.message, 'error'); } finally { btn.disabled = false; }
};

export function openDialog(title, content, { wide = false, onclose } = {}) {
  const id = `d${Math.random().toString(36).slice(2)}`;
  const d = h('dialog', { 'aria-labelledby': id, className: wide ? 'wide' : '' },
    h('div.dialog-head', null, h('h2', { id }, title),
      h('button.icon', { type: 'button', 'aria-label': '關閉', onclick: () => d.close() }, '✕')),
    content);
  d.addEventListener('close', () => {
    const t = d.querySelector('.toast');
    if (t) document.body.append(t);
    d.remove();
    onclose?.();
  });
  document.body.append(d);
  d.showModal();
  return d;
}

/**
 * 表單對話框。fields：{ name, label, type, value, options, hint, required, min, max }
 * type：text、textarea、number、datetime、checkbox、select、checks（多選）
 */
export function formDialog({ title, intro, fields, submit = '儲存', danger = false, onsubmit }) {
  const inputs = {};
  const rows = fields.map((f) => {
    const id = `f-${f.name}`;
    const hint = f.hint && h('small', { id: `${id}-hint` }, f.hint);
    const common = { id, required: !!f.required, 'aria-describedby': f.hint ? `${id}-hint` : null };
    if (f.type === 'checks') {
      const boxes = f.options.map(([value, text]) => h('label.check', null,
        h('input', { type: 'checkbox', value, checked: f.value?.includes(value) }), text));
      inputs[f.name] = () => boxes.filter((b) => b.firstChild.checked).map((b) => f.options[boxes.indexOf(b)][0]);
      return h('fieldset', null, h('legend', null, f.label), hint, h('div.checks', null, boxes.length ? boxes : '沒有可選的項目。'));
    }
    if (f.type === 'checkbox') {
      const box = h('input', { ...common, type: 'checkbox', checked: !!f.value });
      inputs[f.name] = () => box.checked;
      return h('div.field', null, h('label.check', null, box, f.label), hint);
    }
    let el;
    if (f.type === 'select') {
      el = h('select', common, f.options.map(([value, text]) => h('option', { value, selected: String(value) === String(f.value ?? '') }, text)));
      inputs[f.name] = () => el.value;
    } else if (f.type === 'textarea') {
      el = h('textarea', { ...common, rows: f.rows ?? 3, value: f.value ?? '', placeholder: f.placeholder ?? '' });
      inputs[f.name] = () => el.value;
    } else if (f.type === 'number') {
      el = h('input', { ...common, type: 'number', inputMode: 'numeric', step: 1, min: f.min ?? 1, max: f.max ?? 100000, value: f.value ?? '' });
      inputs[f.name] = () => (el.value === '' ? null : Number(el.value));
    } else if (f.type === 'datetime') {
      el = h('input', { ...common, type: 'datetime-local', value: toLocalInput(f.value) });
      inputs[f.name] = () => (el.value ? new Date(el.value).toISOString() : null);
    } else {
      el = h('input', { ...common, type: f.type ?? 'text', value: f.value ?? '', autocomplete: 'off', placeholder: f.placeholder ?? '' });
      inputs[f.name] = () => el.value.trim();
    }
    return h('div.field', null, h('label', { htmlFor: id }, f.label), el, hint);
  });
  const error = h('p.error', { role: 'alert', hidden: true });
  const button = h('button.primary', { type: 'submit', className: danger ? 'danger-fill' : 'primary' }, submit);
  const form = h('form', {
    onsubmit: async (ev) => {
      ev.preventDefault();
      button.disabled = true;
      error.hidden = true;
      try {
        await onsubmit(Object.fromEntries(Object.entries(inputs).map(([k, get]) => [k, get()])));
        d.close();
      } catch (e) {
        error.textContent = e.message;
        error.hidden = false;
      } finally { button.disabled = false; }
    },
  }, intro && h('p', null, intro), rows, error,
  h('div.actions', null, h('button', { type: 'button', onclick: () => d.close() }, '取消'), button));
  const d = openDialog(title, form);
  return d;
}

const toLocalInput = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};
const dt = new Intl.DateTimeFormat('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
export const when = (iso) => (iso ? dt.format(new Date(iso)) : '');
export const signed = (n) => (n > 0 ? `+${n}` : `−${Math.abs(n)}`);
export const STATUS = { pending: '待核准', completed: '已完成', rejected: '未核准', cancelled: '已取消', refunded: '已退款' };
export const TASK_TYPE = { quiz: '數位測驗', challenge: '課堂挑戰', reading: '閱讀', service: '服務', competition: '競賽' };
export const statusTag = (s) => h('span.status', { 'data-status': s }, STATUS[s]);

/** 登入畫面；開發模式另外列出測試帳號。 */
export async function loginView(area, code) {
  const error = new URLSearchParams(location.search).get('loginError');
  const cfg = await api('GET', '/auth/config');
  const dev = cfg.devLogin ? await api('GET', '/auth/dev/users') : [];
  return h('main.login', null,
    h('h1', null, '校園無人商店'),
    h('p', null, cfg.lead ?? '用學校的 Google 帳號登入，查看點數和兌換獎勵。'),
    error && h('p.error', { role: 'alert' }, error),
    cfg.google && h('a.button.primary', { href: paths.google(area, code) }, '使用學校 Google 帳號登入'),
    cfg.google && h('p.small', null, '共用平板換人使用前，請先', h('a', { href: 'https://accounts.google.com/Logout' }, '登出 Google 帳號'), '。'),
    dev.length > 0 && h('section.dev', null, h('h2', null, cfg.devTitle ?? '測試登入（僅限本機）'),
      h('div.dev-list', null, dev.map((u) => h('a.button', { href: paths.devLogin(u, code) }, u.label)))));
}

export async function logout() {
  await api('POST', '/auth/logout', {});
  location.href = document.querySelector('.admin') ? paths.admin : paths.student;
}
