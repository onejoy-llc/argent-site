/* ==========================================================
   ホームページ ＋ 管理画面（追加のインストール不要・Node.js だけで動きます）

   /         … ホームページ
   /admin/   … 管理画面（掲載内容の編集）

   起動:  node server.js      （ポートは PORT で変更可。既定 8841）
   データ: data/ フォルダ（掲載内容・写真・パスワード）
   ========================================================== */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = __dirname;
const DATA = process.env.DATA_DIR || path.join(ROOT, 'data');
const UPLOADS = path.join(DATA, 'uploads');
const CONTENT_FILE = path.join(DATA, 'content.json');
const ADMIN_FILE = path.join(DATA, 'admin.json');
const PW_FILE = path.join(DATA, '初期パスワード.txt');
const PORT = Number(process.env.PORT) || 8841;
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };
const IMG_EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };

/* ---------- 小道具 ---------- */
const readJson = (f, fb) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return fb; } };
const writeJson = (f, v) => { const t = f + '.tmp'; fs.writeFileSync(t, JSON.stringify(v, null, 2)); fs.renameSync(t, f); };
const randPw = () => crypto.randomBytes(9).toString('base64url');
function hashPw(pw) {
  const salt = crypto.randomBytes(16);
  return `scrypt$${salt.toString('hex')}$${crypto.scryptSync(String(pw), salt, 32).toString('hex')}`;
}
function checkPw(pw, stored) {
  const [k, s, h] = String(stored || '').split('$');
  if (k !== 'scrypt' || !s || !h) return false;
  const a = crypto.scryptSync(String(pw), Buffer.from(s, 'hex'), 32), b = Buffer.from(h, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/* ---------- データ ---------- */
let admin;
const saveAdmin = () => writeJson(ADMIN_FILE, admin);
function boot() {
  fs.mkdirSync(UPLOADS, { recursive: true });
  // 掲載内容がまだ無ければ、ひな形（content.json）から作る
  if (!fs.existsSync(CONTENT_FILE)) writeJson(CONTENT_FILE, readJson(path.join(ROOT, 'content.json'), {}));
  admin = readJson(ADMIN_FILE, null);
  if (!admin) {
    // 本番（Render など）では環境変数 ADMIN_PASSWORD を最初のパスワードに使います
    const envPw = String(process.env.ADMIN_PASSWORD || '');
    const pw = envPw.length >= 8 ? envPw : randPw();
    admin = { pw: hashPw(pw), lastLogin: null };
    saveAdmin();
    fs.writeFileSync(PW_FILE, [
      '初回起動時に自動で作られたパスワードです。ログイン後に必ず変更し、このファイルは削除してください。',
      '',
      `管理画面  /admin/   パスワード: ${envPw.length >= 8 ? '（環境変数 ADMIN_PASSWORD の値）' : pw}`,
      '',
    ].join('\n'), { mode: 0o600 });
    console.log(`初期パスワードを作成しました → ${PW_FILE}`);
  }
}

/* ---------- ログイン状態 ---------- */
const sessions = new Map(); // token → 有効期限
const fails = new Map();    // ip → { n, until }
const SESSION_MS = 12 * 60 * 60 * 1000;
const COOKIE = 'sid_admin';
function token(req) {
  const m = String(req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([a-f0-9]+)`));
  return m ? m[1] : '';
}
function loggedIn(req) {
  const t = token(req), exp = t && sessions.get(t);
  if (!exp) return false;
  if (exp < Date.now()) { sessions.delete(t); return false; }
  return true;
}
function startSession(req, res) {
  const t = crypto.randomBytes(32).toString('hex');
  sessions.set(t, Date.now() + SESSION_MS);
  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${COOKIE}=${t}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_MS / 1000}${secure}`);
}
function endSession(req, res) {
  sessions.delete(token(req));
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`);
}
function locked(ip) { const f = fails.get(ip); return !!(f && f.until > Date.now()); }
function fail(ip) {
  const f = fails.get(ip) || { n: 0, until: 0 };
  f.n += 1; if (f.n >= 5) { f.until = Date.now() + 5 * 60 * 1000; f.n = 0; }
  fails.set(ip, f);
}
setInterval(() => { const t = Date.now(); sessions.forEach((exp, k) => { if (exp < t) sessions.delete(k); }); }, 10 * 60 * 1000).unref();

/* ---------- 応答 ---------- */
const SEC = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'SAMEORIGIN' };
function send(res, code, body, type, extra) {
  res.writeHead(code, { 'Content-Type': type || 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...SEC, ...extra });
  res.end(body);
}
const json = (res, code, v) => send(res, code, JSON.stringify(v), MIME['.json']);
const err = (res, code, msg) => json(res, code, { error: msg });
function file(res, f) {
  fs.readFile(f, (e, buf) => {
    if (e) return send(res, 404, 'Not Found');
    send(res, 200, buf, MIME[path.extname(f).toLowerCase()] || 'application/octet-stream');
  });
}
function body(req, limit) {
  return new Promise((resolve, reject) => {
    if (!/^application\/json/.test(req.headers['content-type'] || '')) return reject(new Error('type'));
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('size')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch (e) { reject(new Error('json')); } });
    req.on('error', reject);
  });
}

/* ---------- API ---------- */
async function api(req, res, act, ip) {
  const m = req.method;
  if (act === 'login' && m === 'POST') {
    if (locked(ip)) return err(res, 429, '試行回数が多すぎます。5分ほど待ってからお試しください。');
    const b = await body(req, 1e4);
    if (!checkPw(b.password, admin.pw)) { fail(ip); return err(res, 401, 'パスワードが違います。'); }
    admin.lastLogin = new Date().toISOString(); saveAdmin();
    startSession(req, res);
    return json(res, 200, { ok: true });
  }
  if (act === 'logout' && m === 'POST') { endSession(req, res); return json(res, 200, { ok: true }); }
  if (!loggedIn(req)) return err(res, 401, 'ログインが必要です。');

  if (act === 'content' && m === 'GET') return json(res, 200, { content: readJson(CONTENT_FILE, {}) });
  if (act === 'content' && m === 'PUT') {
    const b = await body(req, 5e5);
    if (!b || typeof b.content !== 'object' || b.content === null || Array.isArray(b.content)) return err(res, 400, '内容の形式が正しくありません。');
    writeJson(CONTENT_FILE, b.content);
    return json(res, 200, { ok: true });
  }
  if (act === 'upload' && m === 'POST') {
    const b = await body(req, 8e6);
    const ext = IMG_EXT[b.type];
    if (!ext) return err(res, 400, '画像は JPEG・PNG・WebP のいずれかにしてください。');
    const buf = Buffer.from(String(b.data || ''), 'base64');
    if (!buf.length || buf.length > 5 * 1024 * 1024) return err(res, 400, '画像は5MB以下にしてください。');
    const name = `${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}${ext}`;
    fs.writeFileSync(path.join(UPLOADS, name), buf);
    return json(res, 200, { path: `uploads/${name}` });
  }
  if (act === 'password' && m === 'POST') {
    const b = await body(req, 1e4);
    if (!checkPw(b.current, admin.pw)) return err(res, 400, '現在のパスワードが違います。');
    if (String(b.next || '').length < 8) return err(res, 400, '新しいパスワードは8文字以上にしてください。');
    admin.pw = hashPw(b.next); saveAdmin();
    const keep = token(req);
    sessions.forEach((_, k) => { if (k !== keep) sessions.delete(k); }); // ほかの端末はログアウト
    return json(res, 200, { ok: true });
  }
  return err(res, 404, 'Not Found');
}

/* ---------- ルーティング ---------- */
const SITE_FILES = { '/': 'index.html', '/index.html': 'index.html', '/style.css': 'style.css', '/script.js': 'script.js' };
async function handle(req, res) {
  let p;
  try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch (e) { return send(res, 400, 'Bad Request'); }
  // 前段に中継（Render など）があるときは、中継が付けた接続元を使う
  const fwd = process.env.TRUST_PROXY ? String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() : '';
  const ip = fwd || req.socket.remoteAddress || '';

  const a = p.match(/^\/api\/([a-z]+)$/);
  if (a) {
    try { return await api(req, res, a[1], ip); }
    catch (e) {
      if (e.message === 'size') return err(res, 413, 'データが大きすぎます。');
      if (e.message === 'type' || e.message === 'json') return err(res, 400, '送信形式が正しくありません。');
      console.error(e); return err(res, 500, 'サーバーでエラーが発生しました。');
    }
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method Not Allowed');
  if (p === '/healthz') return send(res, 200, 'ok');
  if (SITE_FILES[p]) return file(res, path.join(ROOT, SITE_FILES[p]));
  if (p === '/content.json') return file(res, CONTENT_FILE);
  if (p === '/admin') return send(res, 302, '', undefined, { Location: '/admin/' });
  if (p === '/admin/') return file(res, path.join(ROOT, 'admin', 'index.html'));
  const u = p.match(/^\/uploads\/([\w.-]+)$/);
  if (u && !u[1].includes('..')) return file(res, path.join(UPLOADS, u[1]));
  return send(res, 404, 'Not Found');
}

boot();
http.createServer((req, res) => { handle(req, res).catch((e) => { console.error(e); if (!res.headersSent) send(res, 500, 'Server Error'); }); })
  .listen(PORT, () => console.log(`起動しました → http://localhost:${PORT}/  （管理画面: http://localhost:${PORT}/admin/）`));
