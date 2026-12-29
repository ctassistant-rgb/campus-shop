import { api, busy, formDialog, h, loginView, logout, openDialog, signed, statusTag, TASK_TYPE, toast, when } from './ui.js';
import { decode, guessColumns, parseCsv, toRows } from './csv.js';
import { loadImage, paths } from './transport.js';

const root = document.getElementById('app');
const state = { me: null, classes: [], settings: {}, pending: 0 };
let main;
let token = 0; // 換頁後，較慢的舊回應不再覆寫畫面

const SECTIONS = [
  ['orders', '兌換核准', orders], ['award', '發點數', award], ['tasks', '任務', tasks], ['students', '學生', students],
  ['groups', '小組', groups], ['products', '商品', products, () => state.me.canShop], ['records', '異動紀錄', records],
  ['manage', '系統管理', manage, () => isAdmin()],
];
const isAdmin = () => state.me.role === 'admin';
const className = (c) => (c ? `${c.grade} 年 ${c.name}` : '');
const classById = (id) => className(state.classes.find((c) => c.id === id));
const activeClasses = () => state.classes.filter((c) => c.active);
const classOptions = () => activeClasses().map((c) => [c.id, className(c)]);
const grades = () => [...new Set(activeClasses().map((c) => c.grade))];
const uuid = () => crypto.randomUUID();

window.addEventListener('logged-out', () => { if (state.me) location.href = paths.admin; });
window.addEventListener('hashchange', route);
start();

async function start() {
  try {
    await boot();
  } catch (e) {
    if (e.status === 403) { location.replace(paths.student); return; }
    root.replaceChildren(e.status === 401 ? await loginView('admin') : h('main.login', null, h('p.error', null, e.message)));
    return;
  }
  main = h('main');
  root.replaceChildren(h('div.admin', null,
    h('header', null, h('strong', null, '無人商店管理'),
      h('nav', { 'aria-label': '管理功能' }, SECTIONS.filter((s) => !s[3] || s[3]()).map(([id, text]) => h('a', { href: `#${id}`, 'data-id': id }, text))),
      h('div.me', null, h('span', null, state.me.label), h('button.quiet', { onclick: busy(logout) }, '登出'))),
    main));
  route();
  setInterval(async () => {
    if (document.hidden) return;
    const old = state.pending;
    try { await boot(true); } catch { return; }
    badge();
    if (state.pending !== old && current()[0] === 'orders' && !document.querySelector('dialog[open]')) route();
  }, 10000);
}
async function boot(background = false) {
  Object.assign(state, await api('GET', '/staff/boot', undefined, { background }));
}
const current = () => SECTIONS.find((s) => s[0] === location.hash.slice(1) && (!s[3] || s[3]())) ?? SECTIONS[0];
function badge() {
  const a = root.querySelector('[data-id=orders]');
  a.replaceChildren('兌換核准', state.pending ? h('span.badge', null, state.pending) : '');
}
async function route() {
  const [id, , view] = current();
  for (const a of root.querySelectorAll('nav a')) a.toggleAttribute('aria-current', a.dataset.id === id);
  badge();
  const mine = ++token;
  try {
    const content = await view();
    if (mine === token) main.replaceChildren(...[content].flat());
  } catch (e) {
    if (mine === token) main.replaceChildren(h('p.error', null, e.message), h('button', { onclick: route }, '重新載入'));
  }
}
const reload = async () => { await boot(); await route(); };

const heading = (title, ...actions) => h('div.heading', null, h('h1', null, title), h('div.tools', null, actions));
const NOWRAP = ['時間', '狀態', '名稱', '代碼', '操作者'];
function table(heads, rows, empty) {
  if (!rows.length) return h('p.empty', null, empty);
  return h('div.table', null, h('table', null,
    h('thead', null, h('tr', null, heads.map((x) => h('th', { scope: 'col', className: x.startsWith('#') ? 'n' : '' }, x.replace('#', ''))))),
    h('tbody', null, rows.map((r) => h('tr', { className: r.off ? 'off' : '' },
      (r.cells ?? r).map((c, i) => h('td', { className: heads[i].startsWith('#') ? 'n' : NOWRAP.includes(heads[i]) ? 'nowrap' : '' }, c)))))));
}
function segmented(options, value, onpick) {
  return h('div.segmented', { role: 'group' }, options.map(([v, text]) =>
    h('button', { type: 'button', 'aria-pressed': String(v === value), onclick: (e) => {
      for (const b of e.currentTarget.parentNode.children) b.setAttribute('aria-pressed', String(b === e.currentTarget));
      onpick(v);
    } }, text)));
}
function pick(label, options, value, onchange) {
  return h('label.pick', null, label, h('select', { onchange: (e) => onchange(e.target.value) },
    options.map(([v, text]) => h('option', { value: v, selected: String(v) === String(value) }, text))));
}
/** 清單較長時，以「載入更多」接續。 */
function paged(heads, load, toRow, empty) {
  const box = h('div');
  let all = [];
  const more = async () => {
    const next = await load(all.at(-1)?.id);
    all = all.concat(next);
    box.replaceChildren(table(heads, all.map(toRow), empty),
      next.length === 100 ? h('button', { onclick: busy(more) }, '載入更多') : '');
  };
  return more().then(() => box);
}

//////////////////////////////////////////////////////////// 兌換核准
let orderFilter = 'pending';
async function orders() {
  const list = await paged(['時間', '學生', '商品', '#點數', '狀態', ''],
    (before) => api('GET', `/staff/redemptions?status=${orderFilter}${before ? `&before=${before}` : ''}`),
    (r) => [
      [when(r.created_at), h('small', null, r.code)],
      [r.student, h('small', null, r.group_name ? `使用「${r.group_name}」點數` : `${r.grade} 年 ${r.class_name}`)],
      r.product_name, r.cost,
      [statusTag(r.status), r.decided_by && h('small', null, `${r.decided_by}・${when(r.decided_at)}`), r.decision_note && h('small', null, r.decision_note)],
      h('div.row-actions', null,
        r.status === 'pending' && h('button.danger', { onclick: () => reasonFor(r, 'reject') }, '駁回'),
        r.status === 'pending' && h('button.primary', {
          onclick: busy(async () => { await api('POST', `/staff/redemptions/${r.id}/approve`, {}); toast(`已核准 ${r.student} 的「${r.product_name}」。`); await reload(); }),
        }, '核准'),
        r.status === 'completed' && h('button.small', { onclick: () => reasonFor(r, 'refund') }, '退款')),
    ],
    orderFilter === 'pending' ? '目前沒有等待核准的兌換。學生送出後會自動出現在這裡。' : '沒有符合的兌換紀錄。');
  return [heading('兌換核准', segmented([['pending', '待核准'], ['completed', '已完成'], ['', '全部']], orderFilter, (v) => { orderFilter = v; route(); })), list];
}
function reasonFor(r, action) {
  const refund = action === 'refund';
  formDialog({
    title: refund ? '退款' : '駁回兌換',
    intro: `${r.student}・${r.product_name}・${r.cost} 點。${refund ? '點數會退回原帳戶。' : '點數和庫存都會退回。'}`,
    fields: [
      { name: 'note', label: '原因（學生看得到）', required: true, placeholder: refund ? '例如：商品損壞' : '例如：商品未帶到現場' },
      ...(refund ? [{ name: 'restock', label: '商品已收回，可以再兌換（庫存加 1）', type: 'checkbox' }] : []),
    ],
    submit: refund ? '確認退款' : '確認駁回', danger: true,
    onsubmit: async (v) => { await api('POST', `/staff/redemptions/${r.id}/${action}`, v); toast(refund ? '已退款並退回點數。' : '已駁回並退回點數。'); await reload(); },
  });
}

//////////////////////////////////////////////////////////// 發點數
const aw = { task: '', cls: null, sign: 1 };
async function award() {
  const [taskList, groupList] = await Promise.all([api('GET', '/staff/tasks'), api('GET', '/staff/groups')]);
  const open = taskList.filter((t) => t.status === 'open');
  const task = open.find((t) => String(t.id) === String(aw.task));
  if (!task) aw.task = '';
  const usable = activeClasses().filter((c) => !task || ((!task.class_id || task.class_id === c.id) && (!task.grade || task.grade === c.grade)));
  const toGroups = task ? task.award_to === 'group' : aw.cls === 'groups';
  if (!toGroups && !usable.some((c) => String(c.id) === String(aw.cls))) aw.cls = usable[0]?.id ?? 'groups';
  const people = toGroups
    ? groupList.filter((g) => g.active && (!task || ((!task.class_id || task.class_id === g.class_id)
        && (!task.grade || task.grade === (g.grade ?? state.classes.find((c) => c.id === g.class_id)?.grade)))))
    : aw.cls && aw.cls !== 'groups' ? (await api('GET', `/staff/students?class=${aw.cls}`)).filter((s) => s.active) : [];

  const boxes = people.map((p) => h('label.person', null, h('input', { type: 'checkbox', onchange: count }),
    h('span', null, h('b', null, p.label ?? p.name), h('small', null, `${p.balance} 點`))));
  const checked = () => people.filter((_, i) => boxes[i].firstChild.checked);
  const points = h('input', { type: 'number', id: 'pts', min: 1, max: 10000, step: 1, inputMode: 'numeric', value: task?.points ?? '', oninput: count });
  const reason = h('input', { id: 'why', maxLength: 200, placeholder: task ? `不填就使用「${task.name}」` : '例如：主動協助整理教室', oninput: count });
  const submit = h('button.primary', { onclick: busy(send) }, '發點數');
  let key = uuid();
  function count() {
    key = uuid();
    const n = checked().length;
    submit.textContent = `${aw.sign > 0 ? '發給' : '扣除'} ${n} ${toGroups ? '組' : '位'}${n && points.value ? `，各 ${points.value} 點` : ''}`;
  }
  async function send() {
    const list = checked();
    if (!list.length) throw new Error('請先勾選對象。');
    if (!points.checkValidity() || !points.value) throw new Error('請輸入 1 到 10000 的整數點數。');
    const r = await api('POST', '/staff/award', {
      task: task?.id ?? null, reason: reason.value, key,
      items: list.map((p) => ({ account: p.account_id, points: Number(points.value) * (task ? 1 : aw.sign) })),
    });
    toast(`完成 ${r.awarded} 筆${r.skipped ? `，略過 ${r.skipped} 筆（已領過）` : ''}。`);
    await route();
  }
  if (task) aw.sign = 1;
  count();

  return [
    heading('發點數', h('button', { onclick: () => importDialog(open) }, '匯入 Google 表單成績')),
    h('div.award', null,
      h('div.panel', null,
        pick('任務', [['', '不屬於任務（手動加減點）'], ...open.map((t) => [t.id, t.name])], aw.task, (v) => { aw.task = v; aw.cls = null; route(); }),
        task && h('p.small', null, '每個對象在同一任務只會得到一次點數，已領過的會自動略過。'),
        !task && segmented([[1, '加點'], [-1, '扣點更正']], aw.sign, (v) => { aw.sign = v; count(); }),
        h('div.field', null, h('label', { htmlFor: 'pts' }, '每個對象的點數'), points),
        h('div.field', null, h('label', { htmlFor: 'why' }, task ? '說明（選填）' : '原因（必填，學生看得到）'), reason),
        submit),
      h('div.panel', null,
        h('div.tools', null,
          !(task && toGroups) && pick('對象', [...usable.map((c) => [c.id, className(c)]), ...(task ? [] : [['groups', '小組']])], aw.cls, (v) => { aw.cls = v; route(); }),
          h('button', { onclick: () => { const all = boxes.every((b) => b.firstChild.checked); boxes.forEach((b) => { b.firstChild.checked = !all; }); count(); } }, '全選／取消')),
        boxes.length ? h('div.people', null, boxes) : h('p.empty', null, toGroups ? '沒有符合的小組。' : '這個班級還沒有學生。')))];
}

const IMPORT_STATUS = {
  ok: '將發點', zero: '未達門檻', awarded: '已領過', unknown: '找不到學生', duplicate: '重複', scope: '不在任務範圍', inactive: '帳號已停用',
};
function importDialog(taskList) {
  const usable = taskList.filter((t) => t.award_method === 'csv');
  const body = h('div.import');
  const d = openDialog('匯入 Google 表單成績', body, { wide: true });
  if (!usable.length) {
    body.append(h('p', null, '請先到「任務」新增一項任務，並把核發方式設為「匯入成績」。'),
      h('div.actions', null, h('a.button.primary', { href: '#tasks', onclick: () => d.close() }, '前往任務')));
    return;
  }
  let task = usable[0];
  let sheet = null;
  let cols;
  let mode = 'tiers';
  const tiers = [{ min: 90, points: task.points }, { min: 60, points: Math.max(1, Math.round(task.points / 2)) }];

  const file = h('input', {
    type: 'file', id: 'csv', accept: '.csv,text/csv',
    onchange: async () => {
      if (!file.files[0]) return;
      const rows = parseCsv(decode(await file.files[0].arrayBuffer()));
      if (rows.length < 2) { toast('檔案沒有可用的資料，請確認是 CSV 格式。', 'error'); return; }
      sheet = { header: rows[0], data: rows.slice(1) };
      cols = guessColumns(sheet.header);
      draw();
    },
  });
  const result = h('div');
  const settings = h('div.import-settings');

  body.append(
    h('p.small', null, '在 Google 表單的「回覆」連結試算表後，選「檔案 → 下載 → 逗號分隔值 (.csv)」。表單需開啟收集電子郵件地址。'),
    pick('任務', usable.map((t) => [t.id, t.name]), task.id, (v) => { task = usable.find((t) => String(t.id) === v); result.replaceChildren(); }),
    h('div.field', null, h('label', { htmlFor: 'csv' }, 'CSV 檔案'), file), settings, result);

  function draw() {
    result.replaceChildren();
    const columns = sheet.header.map((x, i) => [i, x || `第 ${i + 1} 欄`]);
    const num = (t, k, label) => h('label.pick', null, label, h('input', {
      type: 'number', step: 1, min: 0, value: t[k], oninput: (e) => { t[k] = Number(e.target.value); result.replaceChildren(); } }));
    settings.replaceChildren(
      h('div.tools', null,
        pick('學生欄位', columns, cols.who, (v) => { cols.who = Number(v); result.replaceChildren(); }),
        pick('分數欄位', columns, cols.score, (v) => { cols.score = Number(v); result.replaceChildren(); })),
      segmented([['tiers', '依分數門檻換點'], ['direct', '分數就是點數']], mode, (v) => { mode = v; draw(); }),
      mode === 'tiers' ? h('div.tiers', null, tiers.map((t, i) => h('div.tools', null, num(t, 'min', '達到分數'), num(t, 'points', '得到點數'),
        tiers.length > 1 && h('button.small', { onclick: () => { tiers.splice(i, 1); draw(); } }, '移除'))),
      h('button.small', { onclick: () => { tiers.push({ min: 0, points: 1 }); draw(); } }, '新增門檻')) : '',
      h('div.actions', null, h('button.primary', { onclick: busy(preview) }, '檢查名單')));
  }
  async function preview() {
    const { rows, invalid } = toRows(sheet.data, cols, mode === 'tiers' ? tiers : null);
    if (!rows.length) throw new Error('讀不到分數，請確認學生欄位和分數欄位。');
    const key = uuid();
    const send = (commit) => api('POST', '/staff/import', { task: task.id, key, commit, rows: rows.map(({ who, points }) => ({ who, points })) });
    const r = await send(false);
    const good = r.rows.filter((x) => x.status === 'ok');
    result.replaceChildren(
      h('p', null, h('b', null, `${good.length} 位將得到點數，共 ${good.reduce((a, x) => a + x.points, 0)} 點。`),
        r.rows.length > good.length ? `另外 ${r.rows.length - good.length} 筆不會發點。` : '', invalid.length ? `${invalid.length} 筆沒有分數，已略過。` : ''),
      table(['學生', '#分數', '#點數', '結果'], r.rows.map((x, i) => ({
        off: x.status !== 'ok', cells: [[x.student ?? x.who], rows[i].score, x.points, IMPORT_STATUS[x.status]] })), ''),
      h('div.actions', null, h('button', { onclick: () => d.close() }, '取消'), h('button.primary', {
        disabled: !good.length,
        onclick: busy(async () => { const done = await send(true); d.close(); toast(`已發點給 ${done.result.awarded} 位學生。`); await route(); }),
      }, `發點給 ${good.length} 位`)));
    result.scrollIntoView({ block: 'start' });
  }
}

//////////////////////////////////////////////////////////// 任務
const scopeText = (t) => (t.class_id ? classById(t.class_id) : t.grade ? `${t.grade} 年級` : '全校');
async function tasks() {
  const list = await api('GET', '/staff/tasks');
  const canEdit = (t) => isAdmin() || state.classes.some((c) => c.id === t.class_id);
  return [heading('任務', h('button.primary', { onclick: () => taskForm() }, '新增任務')),
    table(['任務', '對象', '期間', '#點數', '#已發', '狀態', ''], list.map((t) => ({
      off: t.status === 'closed',
      cells: [
        [h('b', null, t.name), h('small', null, `${TASK_TYPE[t.type]}・${t.award_method === 'csv' ? '匯入成績' : '手動核發'}`)],
        [scopeText(t), t.award_to === 'group' && h('small', null, '發給小組')],
        t.starts_at || t.ends_at ? `${when(t.starts_at) || '即日'} – ${when(t.ends_at) || '不限'}` : '不限',
        t.points, t.awarded, t.status === 'open' ? '進行中' : '已結束',
        canEdit(t) && h('div.row-actions', null,
          h('button.small', { onclick: () => taskForm(t) }, '編輯'),
          h('button.small', { onclick: busy(async () => { await api('PATCH', `/staff/tasks/${t.id}`, { status: t.status === 'open' ? 'closed' : 'open' }); await route(); }) }, t.status === 'open' ? '結束' : '重新開放')),
      ],
    })), '還沒有任務。新增任務後，就能依完成情形發點數。')];
}
function taskForm(t) {
  const scopes = [...classOptions().map(([v, x]) => [`c${v}`, x]), ...(isAdmin() ? [...grades().map((g) => [`g${g}`, `${g} 年級`]), ['all', '全校']] : [])];
  formDialog({
    title: t ? '編輯任務' : '新增任務',
    fields: [
      { name: 'name', label: '名稱', required: true, value: t?.name },
      { name: 'description', label: '說明', type: 'textarea', value: t?.description },
      { name: 'type', label: '類型', type: 'select', options: Object.entries(TASK_TYPE), value: t?.type },
      ...(t ? [] : [
        { name: 'scope', label: '適用對象', type: 'select', options: scopes },
        { name: 'award', label: '核發方式', type: 'select', options: [['student', '手動發給個人'], ['group', '手動發給小組'], ['csv', '匯入成績（Google 表單）']] }]),
      { name: 'points', label: '點數', type: 'number', max: 10000, required: true, value: t?.points },
      { name: 'starts_at', label: '開始時間（選填）', type: 'datetime', value: t?.starts_at },
      { name: 'ends_at', label: '結束時間（選填）', type: 'datetime', value: t?.ends_at, hint: '結束後學生不再看到任務，老師仍可發點。' },
    ],
    onsubmit: async ({ scope, award: how, ...v }) => {
      if (v.starts_at && v.ends_at && v.ends_at <= v.starts_at) throw new Error('結束時間要晚於開始時間。');
      if (t) await api('PATCH', `/staff/tasks/${t.id}`, v);
      else {
        await api('POST', '/staff/tasks', { ...v, award_to: how === 'group' ? 'group' : 'student', award_method: how === 'csv' ? 'csv' : 'manual',
          class_id: scope[0] === 'c' ? Number(scope.slice(1)) : null, grade: scope[0] === 'g' ? Number(scope.slice(1)) : null });
      }
      toast('任務已儲存。');
      await route();
    },
  });
}

//////////////////////////////////////////////////////////// 學生
let studentClass = null;
async function students() {
  if (!activeClasses().length) return [heading('學生'), h('p.empty', null, isAdmin() ? '請先到「系統管理」新增班級。' : '管理員還沒有指派班級給您。')];
  if (!activeClasses().some((c) => String(c.id) === String(studentClass))) studentClass = activeClasses()[0].id;
  const list = await api('GET', `/staff/students?class=${studentClass}`);
  return [heading('學生', pick('班級', classOptions(), studentClass, (v) => { studentClass = v; route(); }), h('button.primary', { onclick: addStudents }, '新增學生')),
    table(['代碼', '學校帳號', '#點數', '狀態', ''], list.map((s) => ({
      off: !s.active,
      cells: [h('b', null, s.label), s.email, s.balance, !s.active ? '已停用' : s.linked ? '已登入過' : '尚未登入',
        h('div.row-actions', null,
          h('button.small', { onclick: () => accountLedger(s.label, s.account_id) }, '點數紀錄'),
          h('button.small', { onclick: () => editStudent(s) }, '編輯'),
          h('button.small', { onclick: busy(async () => { await api('PATCH', `/staff/students/${s.id}`, { active: !s.active }); await route(); }) }, s.active ? '停用' : '啟用'),
          isAdmin() && !s.active && h('button.small.danger', { onclick: () => anonymize(s) }, '移除個資'))],
    })), '這個班級還沒有學生。')];
}
function addStudents() {
  formDialog({
    title: `新增學生：${classById(Number(studentClass))}`,
    intro: '一行一位，填「代碼,學校帳號電子郵件」。代碼請用匿名編號，不要使用姓名或學號。可直接從試算表貼上兩欄。',
    fields: [{ name: 'list', label: '學生名單', type: 'textarea', rows: 9, required: true, placeholder: '501-01,student01@school.example' }],
    submit: '新增',
    onsubmit: async ({ list }) => {
      const rows = list.split('\n').map((l) => l.trim()).filter(Boolean).map((l, i) => {
        const [label, email, ...rest] = l.split(/[,\t，]/).map((x) => x.trim());
        if (!label || !email?.includes('@') || rest.some(Boolean)) throw new Error(`第 ${i + 1} 行格式不正確：${l}`);
        return { label, email };
      });
      const r = await api('POST', '/staff/students', { class_id: Number(studentClass), rows });
      toast(`已新增 ${r.added} 位學生。`);
      await route();
    },
  });
}
function editStudent(s) {
  formDialog({
    title: `編輯 ${s.label}`,
    fields: [
      { name: 'label', label: '代碼', required: true, value: s.label },
      { name: 'email', label: '學校帳號電子郵件', type: 'email', required: true, value: s.email, hint: '更改後，學生需要用新的帳號重新登入。' },
      { name: 'class_id', label: '班級', type: 'select', options: classOptions(), value: s.class_id, hint: '轉班後會離開原班級的小組，點數保留。' },
    ],
    onsubmit: async (v) => { await api('PATCH', `/staff/students/${s.id}`, { ...v, class_id: Number(v.class_id) }); toast('已儲存。'); await route(); },
  });
}
function anonymize(s) {
  formDialog({
    title: `移除 ${s.label} 的個資`,
    intro: '會清除代碼、電子郵件與 Google 帳號連結，且無法復原。點數與兌換紀錄會保留，但不再能對應到這位學生。',
    fields: [{ name: 'confirm', label: `請輸入代碼「${s.label}」確認`, required: true }],
    submit: '永久移除個資', danger: true,
    onsubmit: async ({ confirm }) => {
      if (confirm !== s.label) throw new Error('輸入的代碼不一致。');
      await api('POST', `/staff/students/${s.id}/anonymize`, {});
      toast('已移除個資。');
      await route();
    },
  });
}
const KIND = { task: '任務', manual: '加點', adjust: '更正', redeem: '兌換', return: '退回', initial: '初始', restock: '補貨' };
const POINT_HEADS = ['時間', '對象', '類型', '原因', '#異動', '#餘額', '操作者'];
const pointRow = (l) => [when(l.created_at), [l.student ?? l.group_name, l.grade && h('small', null, `${l.grade} 年 ${l.class_name}`)],
  KIND[l.kind], l.reason, h('b', { className: l.delta > 0 ? 'plus' : '' }, signed(l.delta)), l.balance_after, l.actor];
async function accountLedger(title, account) {
  try {
    openDialog(`${title} 的點數紀錄`, await paged(POINT_HEADS, (b) => api('GET', `/staff/ledger?account=${account}${b ? `&before=${b}` : ''}`), pointRow, '還沒有點數紀錄。'), { wide: true });
  } catch (e) { toast(e.message, 'error'); }
}

//////////////////////////////////////////////////////////// 小組
async function groups() {
  const list = await api('GET', '/staff/groups');
  return [heading('小組', h('button.primary', { onclick: () => groupForm() }, '新增小組')),
    table(['小組', '組員', '#點數', '兌換', ''], list.map((g) => ({
      off: !g.active,
      cells: [
        [h('b', null, g.name), h('small', null, g.class_id ? classById(g.class_id) : `${g.grade} 年級`)],
        g.members.map((m) => m.label).join('、') || '尚無組員', g.balance, !g.active ? '已停用' : g.can_redeem ? '開放' : '不開放',
        h('div.row-actions', null,
          h('button.small', { onclick: busy(() => membersForm(g)) }, '組員'),
          h('button.small', { onclick: () => accountLedger(g.name, g.account_id) }, '點數紀錄'),
          h('button.small', { onclick: () => groupForm(g) }, '編輯')),
      ],
    })), '還沒有小組。')];
}
function groupForm(g) {
  const scopes = [...classOptions().map(([v, x]) => [`c${v}`, x]), ...(isAdmin() ? grades().map((x) => [`g${x}`, `${x} 年級（跨班）`]) : [])];
  formDialog({
    title: g ? '編輯小組' : '新增小組',
    fields: [
      { name: 'name', label: '名稱', required: true, value: g?.name },
      ...(g ? [] : [{ name: 'scope', label: '範圍', type: 'select', options: scopes }]),
      { name: 'can_redeem', label: '組員可以用小組點數兌換', type: 'checkbox', value: g?.can_redeem ?? true },
      ...(g ? [{ name: 'active', label: '啟用中', type: 'checkbox', value: g.active }] : []),
    ],
    onsubmit: async ({ scope, ...v }) => {
      if (g) await api('PATCH', `/staff/groups/${g.id}`, v);
      else await api('POST', '/staff/groups', { ...v, class_id: scope[0] === 'c' ? Number(scope.slice(1)) : null, grade: scope[0] === 'g' ? Number(scope.slice(1)) : null });
      toast('小組已儲存。');
      await route();
    },
  });
}
async function membersForm(g) {
  const all = await api('GET', `/staff/students${g.class_id ? `?class=${g.class_id}` : ''}`);
  const inScope = all.filter((s) => s.active && (g.class_id || state.classes.find((c) => c.id === s.class_id)?.grade === g.grade));
  formDialog({
    title: `${g.name} 的組員`,
    fields: [{ name: 'students', label: '勾選組員', type: 'checks', options: inScope.map((s) => [s.id, s.label]), value: g.members.map((m) => m.id) }],
    onsubmit: async (v) => { await api('PUT', `/staff/groups/${g.id}/members`, v); toast('組員已更新。'); await route(); },
  });
}

//////////////////////////////////////////////////////////// 商品
async function products() {
  const list = await api('GET', '/staff/products');
  return [heading('商品', h('button', { onclick: () => labels(list.filter((p) => p.listed)), disabled: !list.some((p) => p.listed) }, '列印上架商品標籤'),
    h('button.primary', { onclick: () => productForm() }, '新增商品')),
  table(['商品', '#點數', '#庫存', '限制', '狀態', ''], list.map((p) => ({
    off: !p.listed,
    cells: [
      h('div.product-cell', null, p.has_image ? thumb(p) : h('span.thumb', null, p.name.slice(0, 1)), h('b', null, p.name)),
      p.cost, h('b', { className: p.stock === 0 ? 'zero' : '' }, p.stock),
      [p.per_day_limit && `每人每日 ${p.per_day_limit} 件`, p.total_limit && `每人共 ${p.total_limit} 件`,
        (p.available_from || p.available_until) && `${when(p.available_from) || '即日'} – ${when(p.available_until) || '不限'}`].filter(Boolean).map((x) => h('small', null, x)),
      p.listed ? '上架中' : '未上架',
      h('div.row-actions', null,
        h('button.small', { onclick: busy(async () => { await api('PATCH', `/staff/products/${p.id}`, { listed: !p.listed }); toast(p.listed ? `「${p.name}」已下架。` : `「${p.name}」已上架。`); await route(); }) }, p.listed ? '下架' : '上架'),
        h('button.small', { onclick: () => stockForm(p) }, '庫存'),
        h('button.small', { onclick: () => productForm(p) }, '編輯'),
        h('button.small', { onclick: () => labels([p]) }, 'QR 標籤')),
    ],
  })), '還沒有商品。新增後先確認內容，再按「上架」讓學生看到。')];
}
function thumb(p) {
  const img = h('img', { alt: '' });
  loadImage(img, p);
  return img;
}
function productForm(p) {
  const file = h('input', { type: 'file', id: 'photo', accept: 'image/*' });
  const d = formDialog({
    title: p ? '編輯商品' : '新增商品',
    fields: [
      { name: 'name', label: '名稱', required: true, value: p?.name },
      { name: 'description', label: '說明（選填）', type: 'textarea', rows: 2, value: p?.description },
      { name: 'cost', label: '兌換點數', type: 'number', required: true, value: p?.cost },
      ...(p ? [] : [{ name: 'stock', label: '初始庫存', type: 'number', min: 0, required: true }]),
      { name: 'show_stock', label: '讓學生看到剩餘數量', type: 'checkbox', value: p?.show_stock ?? true },
      { name: 'per_day_limit', label: '每人每日上限（選填）', type: 'number', value: p?.per_day_limit },
      { name: 'total_limit', label: '每人活動期間上限（選填）', type: 'number', value: p?.total_limit },
      { name: 'available_from', label: '開放時間（選填）', type: 'datetime', value: p?.available_from },
      { name: 'available_until', label: '結束時間（選填）', type: 'datetime', value: p?.available_until },
    ],
    onsubmit: async (v) => {
      if (v.available_from && v.available_until && v.available_until <= v.available_from) throw new Error('結束時間要晚於開放時間。');
      const photo = file.files[0] ? await shrink(file.files[0]) : null;
      const id = p ? (await api('PATCH', `/staff/products/${p.id}`, v), p.id) : (await api('POST', '/staff/products', v)).id;
      if (photo) await api('PUT', `/staff/products/${id}/image`, photo);
      toast(p ? '商品已儲存。' : '商品已新增，確認後請按「上架」。');
      await route();
    },
  });
  d.querySelector('.field:nth-of-type(2)').after(h('div.field', null, h('label', { htmlFor: 'photo' }, '圖片（選填，請勿使用學生照片）'), file));
}
/** 在瀏覽器縮圖並重新編碼，同時去除照片內的拍攝資訊。 */
async function shrink(file) {
  let img;
  try { img = await createImageBitmap(file); } catch { throw new Error('無法讀取這張圖片，請改用 JPG 或 PNG。'); }
  const k = Math.min(1, 640 / Math.max(img.width, img.height));
  const c = h('canvas', { width: Math.round(img.width * k), height: Math.round(img.height * k) });
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(img, 0, 0, c.width, c.height);
  return new Promise((ok) => { c.toBlob(ok, 'image/jpeg', 0.85); });
}
function stockForm(p) {
  formDialog({
    title: `${p.name} 的庫存`, intro: `目前庫存 ${p.stock} 件。`,
    fields: [
      { name: 'kind', label: '操作', type: 'select', options: [['restock', '補貨（增加）'], ['add', '盤點更正（增加）'], ['remove', '盤點更正（減少）']] },
      { name: 'n', label: '數量', type: 'number', required: true },
      { name: 'reason', label: '原因', required: true, placeholder: '例如：12 月進貨' },
    ],
    onsubmit: async ({ kind, n, reason }) => {
      const r = await api('POST', `/staff/products/${p.id}/stock`, { kind: kind === 'restock' ? 'restock' : 'adjust', delta: kind === 'remove' ? -n : n, reason });
      toast(`庫存已更新為 ${r.stock} 件。`);
      await route();
    },
  });
}
function qrSvg(text) {
  const qr = window.qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  let path = '';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.isDark(y, x)) path += `M${x + 4} ${y + 4}h1v1h-1z`;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${n + 8} ${n + 8}`);
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', '商品 QR Code');
  svg.setAttribute('shape-rendering', 'crispEdges');
  const el = document.createElementNS(ns, 'path');
  el.setAttribute('d', path);
  svg.append(el);
  return svg;
}
function labels(list) {
  openDialog('商品標籤', h('div', null,
    h('div.actions.no-print', null, h('button.primary', { onclick: () => window.print() }, '列印')),
    h('div.labels', null, list.map((p) => h('div.label', null, qrSvg(paths.product(p.qr_code)),
      h('div', null, h('b', null, p.name), h('strong', null, `${p.cost} 點`), h('small', null, p.qr_code)))))), { wide: true });
}

//////////////////////////////////////////////////////////// 紀錄
let recordTab = 'points';
async function records() {
  const more = (b) => (b ? `?before=${b}` : '');
  const body = recordTab === 'points'
    ? await paged(POINT_HEADS, (b) => api('GET', `/staff/ledger${more(b)}`), pointRow, '還沒有點數異動。')
    : await paged(['時間', '商品', '類型', '原因', '#異動', '#庫存', '操作者'], (b) => api('GET', `/staff/stock-ledger${more(b)}`),
      (l) => [when(l.created_at), l.product, KIND[l.kind], l.reason, h('b', { className: l.delta > 0 ? 'plus' : '' }, signed(l.delta)), l.stock_after, l.actor], '還沒有庫存異動。');
  return [heading('異動紀錄', state.me.canShop && segmented([['points', '點數'], ['stock', '庫存']], recordTab, (v) => { recordTab = v; route(); })), body];
}

//////////////////////////////////////////////////////////// 系統管理
async function manage() {
  const staff = await api('GET', '/admin/staff');
  const limit = state.settings.daily_redeem_limit;
  return [heading('系統管理'),
    h('section', null, h('div.heading', null, h('h2', null, '兌換規則'), h('button', {
      onclick: () => formDialog({
        title: '每日兌換上限', fields: [{ name: 'daily_redeem_limit', label: '每位學生每日最多兌換次數', type: 'number', value: limit, hint: '留空代表不限制。' }],
        onsubmit: async (v) => { await api('PATCH', '/admin/settings', v); toast('已更新。'); await reload(); },
      }) }, '修改')), h('p', null, limit ? `每位學生每日最多兌換 ${limit} 次。` : '目前不限制每日兌換次數。')),
    h('section', null, h('div.heading', null, h('h2', null, '班級'), h('button', { onclick: () => classForm() }, '新增班級')),
      table(['班級', '狀態', ''], state.classes.map((c) => ({ off: !c.active, cells: [className(c), c.active ? '使用中' : '已停用',
        h('div.row-actions', null, h('button.small', { onclick: () => classForm(c) }, '編輯'))] })), '還沒有班級。')),
    h('section', null, h('div.heading', null, h('h2', null, '教師與管理員'), h('button', { onclick: () => staffForm() }, '新增教職員')),
      table(['名稱', '學校帳號', '權限', '班級', '狀態', ''], staff.map((u) => ({
        off: !u.active,
        cells: [h('b', null, u.label), u.email, u.role === 'admin' ? '全校管理員' : u.can_manage_shop ? '教師＋商品管理' : '教師',
          u.role === 'admin' ? '全部' : u.classes.map(classById).join('、') || '尚未指派',
          !u.active ? '已停用' : u.linked ? '已登入過' : '尚未登入',
          h('div.row-actions', null, h('button.small', { onclick: () => staffForm(u) }, '編輯'))],
      })), ''))];
}
function classForm(c) {
  formDialog({
    title: c ? '編輯班級' : '新增班級',
    fields: [{ name: 'grade', label: '年級', type: 'number', min: 1, max: 12, required: true, value: c?.grade }, { name: 'name', label: '班級名稱', required: true, value: c?.name, placeholder: '1班' },
      ...(c ? [{ name: 'active', label: '使用中', type: 'checkbox', value: c.active }] : [])],
    onsubmit: async (v) => { await api(c ? 'PATCH' : 'POST', `/admin/classes${c ? `/${c.id}` : ''}`, v); toast('班級已儲存。'); await reload(); },
  });
}
function staffForm(u) {
  formDialog({
    title: u ? `編輯 ${u.label}` : '新增教職員',
    fields: [
      { name: 'label', label: '顯示名稱', required: true, value: u?.label },
      { name: 'email', label: '學校帳號電子郵件', type: 'email', required: true, value: u?.email },
      { name: 'role', label: '身分', type: 'select', options: [['teacher', '教師'], ['admin', '全校管理員']], value: u?.role },
      { name: 'can_manage_shop', label: '可以管理商品與庫存', type: 'checkbox', value: u?.can_manage_shop },
      { name: 'classes', label: '負責的班級', type: 'checks', options: classOptions(), value: u?.classes },
      ...(u ? [{ name: 'active', label: '啟用中', type: 'checkbox', value: u.active }] : []),
    ],
    onsubmit: async (v) => { await api(u ? 'PATCH' : 'POST', `/admin/staff${u ? `/${u.id}` : ''}`, v); toast('已儲存。'); await reload(); },
  });
}
