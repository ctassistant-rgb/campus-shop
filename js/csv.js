// 讀取 Google 表單匯出的 CSV，並把分數換算成點數。
export function decode(buffer) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buffer); } catch { return new TextDecoder('big5').decode(buffer); }
}

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const s = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.map((r) => r.map((x) => x.trim())).filter((r) => r.some(Boolean));
}

/** 「85 / 100」「85.00」都取第一個數字；空白或文字回傳 null。 */
export function scoreOf(text) {
  const m = /^(-?\d+(?:\.\d+)?)\s*(?:\/\s*\d+(?:\.\d+)?)?$/.exec(text ?? '');
  return m ? Number(m[1]) : null;
}

export function guessColumns(header) {
  const find = (...res) => {
    for (const re of res) { const i = header.findIndex((x) => re.test(x)); if (i >= 0) return i; }
    return 0;
  };
  return {
    who: find(/電子郵件|e-?mail/i, /使用者名稱|username/i, /學生代碼|代碼/),
    score: find(/^(總分|分數|score|total score)$/i, /點數|分數|總分|score/i),
  };
}

/** tiers：[{ min, points }]；取符合的最高門檻。沒有達到任何門檻為 0 點。 */
export function pointsFor(score, tiers) {
  let best = null;
  for (const t of tiers) if (score >= t.min && (!best || t.min > best.min)) best = t;
  return best ? best.points : 0;
}

/** 同一人多次作答時只取最高分。 */
export function toRows(data, columns, tiers) {
  const best = new Map();
  const invalid = [];
  for (const r of data) {
    const who = r[columns.who] ?? '';
    const score = scoreOf(r[columns.score]);
    if (!who || score === null) { invalid.push(who || '（空白）'); continue; }
    const k = who.toLowerCase();
    if (!best.has(k) || best.get(k).score < score) best.set(k, { who, score });
  }
  return { rows: [...best.values()].map((r) => ({ ...r, points: tiers ? pointsFor(r.score, tiers) : Math.trunc(r.score) })), invalid };
}
