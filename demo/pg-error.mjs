// PGlite 的 worker 只轉送錯誤訊息；把錯誤代碼一併放進訊息，另一端再還原。
const MARK = 'PGERROR:';

export function packError(e) {
  if (!e?.code) return e;
  return new Error(MARK + JSON.stringify({ message: e.message, code: e.code, detail: e.detail, constraint: e.constraint }));
}
export function unpackError(e) {
  if (!e?.message?.startsWith(MARK)) return e;
  const { message, ...rest } = JSON.parse(e.message.slice(MARK.length));
  return Object.assign(new Error(message), rest);
}
