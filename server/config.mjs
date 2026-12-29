// 讀取並檢查環境變數。設定不完整時直接停止，不以不安全的預設值啟動。
export function loadConfig(env = process.env) {
  const need = (name) => {
    const v = env[name]?.trim();
    if (!v) throw new Error(`缺少環境變數 ${name}，請參考 .env.example`);
    return v;
  };
  const publicUrl = new URL(need('PUBLIC_URL')).origin;
  const { protocol, hostname } = new URL(publicUrl);
  const isLocal = hostname === 'localhost' || hostname === '127.0.0.1';
  if (protocol !== 'https:' && !isLocal) throw new Error('PUBLIC_URL 必須使用 https，只有 localhost 例外。');

  const devLogin = env.DEV_LOGIN === '1';
  if (devLogin && !isLocal) throw new Error('DEV_LOGIN 只能在 localhost 使用，正式環境請移除。');

  const google = env.GOOGLE_CLIENT_ID?.trim()
    ? {
        clientId: need('GOOGLE_CLIENT_ID'),
        clientSecret: need('GOOGLE_CLIENT_SECRET'),
        domains: need('GOOGLE_DOMAIN').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean),
      }
    : null;
  if (!google && !devLogin) throw new Error('尚未設定 Google 登入（GOOGLE_CLIENT_ID）。');

  return {
    databaseUrl: need('DATABASE_URL'),
    publicUrl,
    secure: protocol === 'https:',
    // 測試登入開啟時只接受本機連線。
    host: devLogin ? '127.0.0.1' : env.HOST?.trim() || '127.0.0.1',
    port: Number(env.PORT || 3000),
    tls: env.TLS_CERT_FILE ? { cert: need('TLS_CERT_FILE'), key: need('TLS_KEY_FILE') } : null,
    google,
    devLogin,
  };
}
