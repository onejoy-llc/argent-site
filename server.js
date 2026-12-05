/* ==========================================================
   複数店舗対応サーバー（追加のインストール不要・Node.js だけで動きます）

   /master/            … マスター管理画面（店舗の登録・停止・削除）
   /s/<店舗ID>/        … 各店舗のサイト
   /s/<店舗ID>/admin/  … 各店舗の管理画面

   起動:  node server.js      （ポートは PORT で変更可。既定 8841）
   データ: data/ フォルダ（店舗ごとの内容・写真・パスワード）
   ========================================================== */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const dns = require('dns').promises;

const ROOT = __dirname;
const DATA = process.env.DATA_DIR || path.join(ROOT, 'data');
const SHOPS = path.join(DATA, 'shops');
const TRASH = path.join(DATA, 'trash');
const MASTER_FILE = path.join(DATA, 'master.json');
const PW_FILE = path.join(DATA, '初期パスワード.txt');
const PORT = Number(process.env.PORT) || 8841;
const ID_RE = /^[a-z0-9][a-z0-9-]{1,29}$/;
const DOMAIN_RE = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;
const IP_RE = /^(\d{1,3}\.){3}\d{1,3}$/;
const RESERVED = new Set(['admin', 'master', 'api', 'uploads', 'trash']);
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };
const IMG_EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };

/* ---------- 小道具 ---------- */
const readJson = (f, fb) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return fb; } };
const writeJson = (f, v) => { const t = f + '.tmp'; fs.writeFileSync(t, JSON.stringify(v, null, 2)); fs.renameSync(t, f); };
const now = () => new Date().toISOString();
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
let master;
const saveMaster = () => writeJson(MASTER_FILE, master);
const shopDir = (id) => path.join(SHOPS, id);
const findShop = (id) => master.shops.find((s) => s.id === id);
const adminOn = (s) => s.adminEnabled !== false;
const hostOf = (req) => String(req.headers.host || '').toLowerCase().replace(/:\d+$/, '');
const shopByHost = (host) => (host && master.shops.find((s) => s.domain && s.domain === host)) || null;
function createShop(id, name, pw, grant = true) {
  fs.mkdirSync(path.join(shopDir(id), 'uploads'), { recursive: true });
  const c = readJson(path.join(ROOT, 'content.json'), {});
  if (name) { c.shop = c.shop || {}; c.shop.name = name; }
  writeJson(path.join(shopDir(id), 'content.json'), c);
  const shop = { id, name: name || id, status: 'active', memo: '', adminEnabled: !!grant, domain: '', pw: hashPw(pw), createdAt: now(), updatedAt: now(), lastLogin: null };
  master.shops.push(shop);
  saveMaster();
  return shop;
}
function boot() {
  fs.mkdirSync(SHOPS, { recursive: true });
  master = readJson(MASTER_FILE, null);
  if (master && !master.settings) master.settings = { cnameTarget: '', ip: '' };
  if (!master) {
    // 本番（Render など）では環境変数 MASTER_PASSWORD を最初のマスターパスワードに使います
    const envPw = String(process.env.MASTER_PASSWORD || '');
    const mpw = envPw.length >= 8 ? envPw : randPw(), dpw = randPw();
    master = { pw: hashPw(mpw), settings: { cnameTarget: '', ip: '' }, shops: [] };
    saveMaster();
    createShop('demo', 'ARGENT', dpw);
    fs.writeFileSync(PW_FILE, [
      '初回起動時に自動で作られたパスワードです。ログイン後に必ず変更し、このファイルは削除してください。',
      '',
      `マスター管理画面   /master/          パスワード: ${envPw.length >= 8 ? '（環境変数 MASTER_PASSWORD の値）' : mpw}`,
      `店舗「demo」の管理画面 /s/demo/admin/   パスワード: ${dpw}`,
      '',
    ].join('\n'), { mode: 0o600 });
    console.log(`初期パスワードを作成しました → ${PW_FILE}`);
  }
}

/* ---------- ログイン状態 ---------- */
const sessions = new Map(); // token → { role, shop, exp }
const fails = new Map();    // ip → { n, until }
const SESSION_MS = 12 * 60 * 60 * 1000;
function cookies(req) {
  const o = {};
  String(req.headers.cookie || '').split(';').forEach((p) => { const i = p.indexOf('='); if (i > 0) o[p.slice(0, i).trim()] = p.slice(i + 1).trim(); });
  return o;
}
function session(req, name) {
  const t = cookies(req)[name], s = t && sessions.get(t);
  if (!s) return null;
  if (s.exp < Date.now()) { sessions.delete(t); return null; }
  return s;
}
function startSession(req, res, name, data) {
  const t = crypto.randomBytes(32).toString('hex');
  sessions.set(t, { ...data, exp: Date.now() + SESSION_MS });
  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${name}=${t}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_MS / 1000}${secure}`);
}
function endSession(req, res, name) {
  const t = cookies(req)[name]; if (t) sessions.delete(t);
  res.setHeader('Set-Cookie', `${name}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`);
}
const isMaster = (req) => !!session(req, 'sid_master');
const canShop = (req, id) => { const s = session(req, 'sid_shop'), sh = findShop(id); return isMaster(req) || !!(s && s.shop === id && sh && adminOn(sh)); };
const dropShopSessions = (id) => sessions.forEach((s, k) => { if (s.shop === id) sessions.delete(k); });
function locked(ip) { const f = fails.get(ip); return !!(f && f.until > Date.now()); }
function fail(ip) {
  const f = fails.get(ip) || { n: 0, until: 0 };
  f.n += 1; if (f.n >= 5) { f.until = Date.now() + 5 * 60 * 1000; f.n = 0; }
  fails.set(ip, f);
}
setInterval(() => { const t = Date.now(); sessions.forEach((s, k) => { if (s.exp < t) sessions.delete(k); }); }, 10 * 60 * 1000).unref();

/* ---------- 応答 ---------- */
const SEC = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'SAMEORIGIN' };
function send(res, code, body, type, extra) {
  res.writeHead(code, { 'Content-Type': type || 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...SEC, ...extra });
  res.end(body);
}
const json = (res, code, v) => send(res, code, JSON.stringify(v), MIME['.json']);
const err = (res, code, msg) => json(res, code, { error: msg });
function file(res, f, base) {
  const full = path.resolve(f);
  if (base && !full.startsWith(path.resolve(base) + path.sep)) return send(res, 404, 'Not Found');
  fs.readFile(full, (e, buf) => {
    if (e) return send(res, 404, 'Not Found');
    send(res, 200, buf, MIME[path.extname(full).toLowerCase()] || 'application/octet-stream');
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
const closed = (name, previewUrl) => `<!DOCTYPE html><html lang="ja"><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>準備中</title>
<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#0a0a0a;color:#7a7a7a;font-family:serif;text-align:center;letter-spacing:.2em">
<div><p style="color:#fff;font-size:28px;letter-spacing:.3em">${String(name).replace(/[&<>"']/g, '')}</p><p style="font-size:13px">ただいま準備中です。</p>${previewUrl ? `<p style="margin-top:40px;font:12px/1.8 sans-serif;letter-spacing:.06em">この店舗は停止中のため、お客様にはこの画面が表示されます。<br><a href="${previewUrl}" style="color:#fff">管理者として内容を確認する</a></p>` : ''}</div></body></html>`;

/* ---------- 独自ドメイン ---------- */
async function checkDomain(domain) {
  const st = master.settings;
  if (!st.cnameTarget && !st.ip) return { status: 'no-target', found: [] };
  const q = (fn) => fn.catch(() => []);
  const [c, a] = await Promise.all([q(dns.resolveCname(domain)), q(dns.resolve4(domain))]);
  const ips = st.ip ? [st.ip] : [];
  if (st.cnameTarget) ips.push(...await q(dns.resolve4(st.cnameTarget)));
  const ok = c.some((x) => x.replace(/\.$/, '').toLowerCase() === st.cnameTarget) || a.some((x) => ips.includes(x));
  return { status: ok ? 'ok' : (a.length || c.length ? 'mismatch' : 'notfound'), found: [...c, ...a] };
}
function domainError(domain, selfId) {
  if (!DOMAIN_RE.test(domain)) return 'ドメインの形式が正しくありません。（例: www.example.com）';
  if (domain === master.settings.cnameTarget) return 'そのドメインは使えません。';
  if (master.shops.some((s) => s.id !== selfId && s.domain === domain)) return 'そのドメインはすでに別の店舗で使われています。';
  return '';
}

/* ---------- API ---------- */
async function api(req, res, parts, ip, hostShop) {
  const m = req.method;
  if (parts[1] === 'host' && m === 'GET') return json(res, 200, { shop: hostShop ? hostShop.id : null });
  if (parts[1] === 'domain-check' && m === 'GET') {
    // 証明書を自動発行するリバースプロキシ（Caddy の on_demand_tls など）からの問い合わせ用
    const d = String(new URL(req.url, 'http://x').searchParams.get('domain') || '').toLowerCase();
    const sh = shopByHost(d);
    return send(res, sh && sh.status === 'active' ? 200 : 404, sh ? 'ok' : 'unknown');
  }
  if (hostShop && !(parts[1] === 'shop' && parts[2] === hostShop.id)) return err(res, 404, 'Not Found');
  /* --- マスター --- */
  if (parts[1] === 'master') {
    const act = parts[2];
    if (act === 'login' && m === 'POST') {
      if (locked(ip)) return err(res, 429, '試行回数が多すぎます。5分ほど待ってからお試しください。');
      const b = await body(req, 1e4);
      if (!checkPw(b.password, master.pw)) { fail(ip); return err(res, 401, 'パスワードが違います。'); }
      startSession(req, res, 'sid_master', { role: 'master' });
      return json(res, 200, { ok: true });
    }
    if (act === 'logout' && m === 'POST') { endSession(req, res, 'sid_master'); return json(res, 200, { ok: true }); }
    if (!isMaster(req)) return err(res, 401, 'ログインが必要です。');
    if (act === 'password' && m === 'POST') {
      const b = await body(req, 1e4);
      if (!checkPw(b.current, master.pw)) return err(res, 400, '現在のパスワードが違います。');
      if (String(b.next || '').length < 8) return err(res, 400, '新しいパスワードは8文字以上にしてください。');
      master.pw = hashPw(b.next); saveMaster();
      return json(res, 200, { ok: true });
    }
    if (act === 'settings' && m === 'GET') return json(res, 200, { settings: master.settings });
    if (act === 'settings' && m === 'PUT') {
      const b = await body(req, 1e4);
      const cn = String(b.cnameTarget || '').trim().toLowerCase().replace(/\.$/, ''), ipv = String(b.ip || '').trim();
      if (cn && !DOMAIN_RE.test(cn)) return err(res, 400, '接続先ホスト名の形式が正しくありません。（例: sites.example.com）');
      if (ipv && !IP_RE.test(ipv)) return err(res, 400, 'IPアドレスの形式が正しくありません。（例: 203.0.113.10）');
      master.settings = { cnameTarget: cn, ip: ipv }; saveMaster();
      return json(res, 200, { ok: true });
    }
    if (act === 'shops') {
      const id = parts[3];
      if (!id && m === 'GET') {
        return json(res, 200, { shops: master.shops.map((s) => {
          const c = readJson(path.join(shopDir(s.id), 'content.json'), {});
          return { id: s.id, name: s.name, status: s.status, memo: s.memo, adminEnabled: adminOn(s), domain: s.domain || '', createdAt: s.createdAt, updatedAt: s.updatedAt, lastLogin: s.lastLogin,
            tel: (c.shop && c.shop.tel) || '', castOn: Array.isArray(c.cast) ? c.cast.filter((x) => x.on !== false).length : 0, castAll: Array.isArray(c.cast) ? c.cast.length : 0 };
        }) });
      }
      if (!id && m === 'POST') {
        const b = await body(req, 1e4);
        const nid = String(b.id || '').trim().toLowerCase();
        if (!ID_RE.test(nid) || RESERVED.has(nid)) return err(res, 400, '店舗IDは半角の英小文字・数字・ハイフンで2〜30文字にしてください。');
        if (findShop(nid) || fs.existsSync(shopDir(nid))) return err(res, 400, 'その店舗IDはすでに使われています。');
        if (!String(b.name || '').trim()) return err(res, 400, '店舗名を入力してください。');
        const grant = b.grantAdmin !== false, pw = randPw();
        createShop(nid, String(b.name).trim().slice(0, 60), pw, grant);
        return json(res, 200, { ok: true, issued: grant ? { id: nid, password: pw } : null });
      }
      const shop = id && findShop(id);
      if (!shop) return err(res, 404, '店舗が見つかりません。');
      if (m === 'PATCH') {
        const b = await body(req, 1e4);
        if (typeof b.name === 'string' && b.name.trim()) shop.name = b.name.trim().slice(0, 60);
        if (typeof b.memo === 'string') shop.memo = b.memo.slice(0, 500);
        if (b.status === 'active' || b.status === 'suspended') shop.status = b.status;
        if (typeof b.domain === 'string') {
          const d = b.domain.trim().toLowerCase();
          if (d) { const e = domainError(d, shop.id); if (e) return err(res, 400, e); }
          shop.domain = d;
        }
        let issued = null;
        if (b.adminEnabled === false) { shop.adminEnabled = false; dropShopSessions(shop.id); }
        // 付与・再発行のたびに新しいパスワードを作り、この応答で一度だけ返します
        if (b.adminEnabled === true || b.reissue === true) {
          const pw = randPw();
          shop.adminEnabled = true; shop.pw = hashPw(pw); dropShopSessions(shop.id);
          issued = { id: shop.id, password: pw };
        }
        saveMaster();
        return json(res, 200, { ok: true, issued });
      }
      if (m === 'DELETE') {
        // 完全には消さず、data/trash/ に退避します（元に戻せるように）
        fs.mkdirSync(TRASH, { recursive: true });
        if (fs.existsSync(shopDir(shop.id))) fs.renameSync(shopDir(shop.id), path.join(TRASH, `${shop.id}-${Date.now()}`));
        master.shops = master.shops.filter((s) => s !== shop); saveMaster();
        dropShopSessions(shop.id);
        return json(res, 200, { ok: true });
      }
    }
    return err(res, 404, 'Not Found');
  }
  /* --- 店舗 --- */
  if (parts[1] === 'shop') {
    const id = parts[2], act = parts[3], shop = ID_RE.test(id || '') && findShop(id);
    if (!shop) return err(res, 404, '店舗が見つかりません。');
    if (act === 'login' && m === 'POST') {
      if (locked(ip)) return err(res, 429, '試行回数が多すぎます。5分ほど待ってからお試しください。');
      if (!adminOn(shop)) return err(res, 403, 'この店舗の管理画面は現在ご利用いただけません。配布元へお問い合わせください。');
      const b = await body(req, 1e4);
      if (!checkPw(b.password, shop.pw)) { fail(ip); return err(res, 401, 'パスワードが違います。'); }
      shop.lastLogin = now(); saveMaster();
      startSession(req, res, 'sid_shop', { role: 'shop', shop: id });
      return json(res, 200, { ok: true });
    }
    if (act === 'logout' && m === 'POST') { endSession(req, res, 'sid_shop'); return json(res, 200, { ok: true }); }
    if (!canShop(req, id)) return err(res, 401, 'ログインが必要です。');
    const cf = path.join(shopDir(id), 'content.json');
    if (act === 'content' && m === 'GET') return json(res, 200, { id, name: shop.name, status: shop.status, domain: shop.domain || '', byMaster: isMaster(req), content: readJson(cf, {}) });
    if (act === 'content' && m === 'PUT') {
      const b = await body(req, 5e5);
      if (!b || typeof b.content !== 'object' || Array.isArray(b.content)) return err(res, 400, '内容の形式が正しくありません。');
      writeJson(cf, b.content);
      if (b.content.shop && typeof b.content.shop.name === 'string' && b.content.shop.name.trim()) shop.name = b.content.shop.name.trim().slice(0, 60);
      shop.updatedAt = now(); saveMaster();
      return json(res, 200, { ok: true });
    }
    if (act === 'domain') {
      const info = async () => ({ domain: shop.domain || '', target: master.settings, check: shop.domain ? await checkDomain(shop.domain) : null });
      if (m === 'GET') return json(res, 200, await info());
      if (m === 'PUT') {
        const b = await body(req, 1e4);
        const d = String(b.domain || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
        if (d) { const e = domainError(d, id); if (e) return err(res, 400, e); }
        shop.domain = d; saveMaster();
        return json(res, 200, await info());
      }
    }
    if (act === 'upload' && m === 'POST') {
      const b = await body(req, 8e6);
      const ext = IMG_EXT[b.type];
      if (!ext) return err(res, 400, '画像は JPEG・PNG・WebP のいずれかにしてください。');
      const buf = Buffer.from(String(b.data || ''), 'base64');
      if (!buf.length || buf.length > 5 * 1024 * 1024) return err(res, 400, '画像は5MB以下にしてください。');
      const name = `${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}${ext}`;
      fs.mkdirSync(path.join(shopDir(id), 'uploads'), { recursive: true });
      fs.writeFileSync(path.join(shopDir(id), 'uploads', name), buf);
      return json(res, 200, { path: `uploads/${name}` });
    }
    if (act === 'password' && m === 'POST') {
      const b = await body(req, 1e4);
      if (!isMaster(req) && !checkPw(b.current, shop.pw)) return err(res, 400, '現在のパスワードが違います。');
      if (String(b.next || '').length < 8) return err(res, 400, '新しいパスワードは8文字以上にしてください。');
      shop.pw = hashPw(b.next); saveMaster();
      return json(res, 200, { ok: true });
    }
    return err(res, 404, 'Not Found');
  }
  return err(res, 404, 'Not Found');
}

/* ---------- ルーティング ---------- */
const SITE_FILES = new Set(['index.html', 'style.css', 'script.js']);
async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  let p;
  try { p = decodeURIComponent(url.pathname); } catch (e) { return send(res, 400, 'Bad Request'); }
  let parts = p.split('/').filter(Boolean);
  // 前段に中継（Render など）があるときは、中継が付けた接続元を使う
  const fwd = process.env.TRUST_PROXY ? String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() : '';
  const ip = fwd || req.socket.remoteAddress || '';
  if (p === '/healthz') return send(res, 200, 'ok');
  const hostShop = shopByHost(hostOf(req));   // 独自ドメインで来たときは、その店舗
  const base = hostShop ? '' : null;          // 独自ドメインでは /s/<ID> を付けない

  if (parts[0] === 'api') {
    try { return await api(req, res, parts, ip, hostShop); }
    catch (e) {
      if (e.message === 'size') return err(res, 413, 'データが大きすぎます。');
      if (e.message === 'type' || e.message === 'json') return err(res, 400, '送信形式が正しくありません。');
      console.error(e); return err(res, 500, 'サーバーでエラーが発生しました。');
    }
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method Not Allowed');
  if (hostShop) { if (parts[0] === 's') return send(res, 404, 'Not Found'); parts = ['s', hostShop.id, ...parts]; }
  else if (parts.length === 0) return send(res, 302, '', undefined, { Location: '/master/' });

  if (parts[0] === 'master' && !hostShop) {
    if (!p.endsWith('/') && parts.length === 1) return send(res, 302, '', undefined, { Location: '/master/' });
    if (parts.length === 1) return file(res, path.join(ROOT, 'master', 'index.html'));
    return file(res, path.join(ROOT, 'master', ...parts.slice(1)), path.join(ROOT, 'master'));
  }
  if (parts[0] === 's' && ID_RE.test(parts[1] || '')) {
    const id = parts[1], shop = findShop(id), rest = parts.slice(2), pre = base === null ? `/s/${id}` : base;
    if (!shop) return send(res, 404, 'Not Found');
    if (rest[0] === 'admin') {
      if (rest.length === 1 && !p.endsWith('/')) return send(res, 302, '', undefined, { Location: `${pre}/admin/` });
      if (rest.length === 1) return file(res, path.join(ROOT, 'admin', 'index.html'));
      return file(res, path.join(ROOT, 'admin', ...rest.slice(1)), path.join(ROOT, 'admin'));
    }
    if (shop.status !== 'active') {
      // 停止中：誰が開いても「準備中」。ログイン中の管理者だけ ?preview=1 で内容を確認できます
      const admin = canShop(req, id);
      const preview = admin && (rest.length > 0 || url.searchParams.get('preview') === '1');
      if (!preview) return send(res, 503, closed(shop.name, admin && rest.length === 0 ? `${pre}/?preview=1` : ''), MIME['.html']);
    }
    if (rest.length === 0 && !p.endsWith('/')) return send(res, 302, '', undefined, { Location: `${pre}/` });
    if (rest.length === 0) return file(res, path.join(ROOT, 'index.html'));
    if (rest.length === 1 && SITE_FILES.has(rest[0])) return file(res, path.join(ROOT, rest[0]));
    if (rest.length === 1 && rest[0] === 'content.json') return file(res, path.join(shopDir(id), 'content.json'));
    if (rest.length === 2 && rest[0] === 'uploads' && /^[\w.-]+$/.test(rest[1])) return file(res, path.join(shopDir(id), 'uploads', rest[1]), path.join(shopDir(id), 'uploads'));
  }
  return send(res, 404, 'Not Found');
}

boot();
http.createServer((req, res) => { handle(req, res).catch((e) => { console.error(e); if (!res.headersSent) send(res, 500, 'Server Error'); }); })
  .listen(PORT, () => console.log(`起動しました → http://localhost:${PORT}/master/`));
