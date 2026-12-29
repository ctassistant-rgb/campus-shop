import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decode, guessColumns, parseCsv, scoreOf, toRows } from '../public/js/csv.js';

test('讀取 Google 表單 CSV：引號、換行、BOM 與欄位判斷', () => {
  const rows = parseCsv('\uFEFF時間戳記,電子郵件地址,分數,"第一題, 說明"\r\n2026/12/29 上午 9:00:00,A@x.test,85 / 100,"多行\n""答案"""\r\n\r\n');
  assert.equal(rows.length, 2);
  assert.equal(rows[1][3], '多行\n"答案"');
  assert.deepEqual(guessColumns(rows[0]), { who: 1, score: 2 });
  assert.deepEqual(guessColumns(['時間戳記', '使用者名稱', '總分', '題目 [分數]']), { who: 1, score: 2 });
});

test('分數換算：門檻、多次作答取最高分、無效分數', () => {
  assert.deepEqual(['85 / 100', '85.50 / 100', '7', '', '缺考'].map(scoreOf), [85, 85.5, 7, null, null]);
  const data = [['a@x', '60 / 100'], ['A@x', '95 / 100'], ['b@x', '59'], ['c@x', '缺考']];
  const out = toRows(data, { who: 0, score: 1 }, [{ min: 60, points: 5 }, { min: 90, points: 10 }]);
  assert.deepEqual(out.rows.map((r) => r.points), [10, 0]);
  assert.deepEqual(out.invalid, ['c@x']);
  assert.equal(decode(Uint8Array.from([0xa4, 0xc0, 0xbc, 0xc6]).buffer), '分數');
});
