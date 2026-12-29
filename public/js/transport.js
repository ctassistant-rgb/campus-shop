// 與伺服器溝通的方式及網址。公開體驗版會換成 demo/transport.js，在瀏覽器內執行。
const enc = encodeURIComponent;

export const paths = {
  student: '/',
  admin: '/admin',
  product: (code) => `${location.origin}/r/${code}`,
  scanned: () => /^\/r\/(\w{8})$/.exec(location.pathname)?.[1] ?? null,
  google: (area, code) => `/auth/google?next=${enc(area === 'admin' ? '/admin' : code ? `/r/${code}` : '/')}`,
  devLogin: (user, code) => `/auth/dev/login?email=${enc(user.email)}&next=${enc(user.role !== 'student' ? '/admin' : code ? `/r/${code}` : '/')}`,
};

export function loadImage(img, product) {
  img.src = `/api/products/${product.id}/image`;
}

export async function send(method, path, body, background) {
  const isFile = body instanceof Blob;
  const r = await fetch(path.startsWith('/auth') ? path : `/api${path}`, {
    method,
    headers: {
      'X-App': '1',
      ...(background ? { 'X-Background': '1' } : {}),
      ...(body === undefined ? {} : { 'Content-Type': isFile ? body.type : 'application/json' }),
    },
    body: body === undefined ? undefined : isFile ? body : JSON.stringify(body),
  });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}
