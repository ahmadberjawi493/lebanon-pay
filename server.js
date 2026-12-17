// لبنان باي — نسخة تجريبية مشتركة (أموال وهمية فقط)
// No external dependencies: only Node.js built-ins.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const DB_FILE = path.join(__dirname, 'data.json');

let db = { users: {}, sessions: {}, transfers: [], notifications: [] };
try { db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); } catch (e) { /* fresh */ }
function save() { try { fs.writeFileSync(DB_FILE, JSON.stringify(db)); } catch (e) {} }

function hashPin(pin, salt) { return crypto.createHash('sha256').update(salt + ':' + pin).digest('hex'); }
function token() { return crypto.randomBytes(24).toString('hex'); }
function ref() { return 'LB-' + crypto.randomBytes(3).toString('hex').toUpperCase(); }
function normPhone(p) { return String(p || '').replace(/[\s()-]/g, '').replace(/^00/, '+'); }
function validPhone(p) { return /^\+\d{8,15}$/.test(p); }
function pubUser(u) { return { name: u.name, phone: u.phone, usd: u.usd, lbp: u.lbp }; }

function send(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}
function readBody(req) {
  return new Promise(resolve => {
    let data = '';
    req.on('data', c => { data += c; if (data.length > 1e6) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch (e) { resolve({}); } });
  });
}
function authUser(req) {
  const t = (req.headers.authorization || '').replace('Bearer ', '');
  const phone = db.sessions[t];
  return phone ? db.users[phone] : null;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;

  if (p === '/' || p === '/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store, no-cache, must-revalidate' });
    return res.end(HTML);
  }
  if (p === '/manifest.json') {
    res.writeHead(200, { 'Content-Type': 'application/manifest+json' });
    return res.end(JSON.stringify({
      name: 'لبنان باي — تجريبي', short_name: 'لبنان باي', start_url: '/', display: 'standalone',
      background_color: '#ffffff', theme_color: '#0a7d3b', dir: 'rtl', lang: 'ar',
      icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }]
    }));
  }
  if (p === '/icon.svg') {
    res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
    return res.end('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" rx="20" fill="#0a7d3b"/><text x="50" y="68" font-size="52" text-anchor="middle" fill="#fff" font-family="sans-serif" font-weight="bold">ل</text></svg>');
  }
  if (p === '/sw.js') {
    res.writeHead(200,{'Content-Type':'application/javascript','Cache-Control':'no-store'});
    return res.end("self.addEventListener('install',function(e){self.skipWaiting();});self.addEventListener('activate',function(e){e.waitUntil(caches.keys().then(function(k){return Promise.all(k.map(function(c){return caches.delete(c);}));}).then(function(){return self.registration.unregister();}).then(function(){return self.clients.matchAll();}).then(function(cs){cs.forEach(function(c){c.navigate(c.url);});}));});");
  }

  if (p === '/api/register' && req.method === 'POST') {
    const b = await readBody(req);
    const phone = normPhone(b.phone);
    if (!b.name || !validPhone(phone)) return send(res, 400, { error: 'أدخل الاسم ورقم هاتف صحيح مع رمز البلد' });
    if (!/^\d{4}$/.test(String(b.pin || ''))) return send(res, 400, { error: 'الرمز السري يجب أن يكون 4 أرقام' });
    if (db.users[phone]) return send(res, 400, { error: 'هذا الرقم مسجّل من قبل، سجّل دخولك' });
    const salt = crypto.randomBytes(8).toString('hex');
    db.users[phone] = { name: String(b.name).slice(0, 60), phone, salt, pinHash: hashPin(b.pin, salt), usd: 500, lbp: 20000000, createdAt: Date.now() };
    const t = token(); db.sessions[t] = phone; save();
    return send(res, 200, { token: t, user: pubUser(db.users[phone]) });
  }

  if (p === '/api/login' && req.method === 'POST') {
    const b = await readBody(req);
    const phone = normPhone(b.phone);
    const u = db.users[phone];
    if (!u || u.pinHash !== hashPin(String(b.pin || ''), u.salt)) return send(res, 400, { error: 'الرقم أو الرمز السري غير صحيح' });
    const t = token(); db.sessions[t] = phone; save();
    return send(res, 200, { token: t, user: pubUser(u) });
  }

  const me = authUser(req);
  if (p.startsWith('/api/') && !me) return send(res, 401, { error: 'سجّل دخولك أولًا' });

  if (p === '/api/me') {
    const notifs = db.notifications.filter(n => n.to === me.phone).slice(-50).reverse();
    const history = db.transfers.filter(t => t.from === me.phone || t.to === me.phone).slice(-50).reverse();
    return send(res, 200, { user: pubUser(me), notifications: notifs, unread: notifs.filter(n => !n.read).length, history });
  }

  if (p === '/api/notifications/read' && req.method === 'POST') {
    db.notifications.forEach(n => { if (n.to === me.phone) n.read = true; });
    save();
    return send(res, 200, { ok: true });
  }

  if (p === '/api/transfer' && req.method === 'POST') {
    const b = await readBody(req);
    const to = normPhone(b.to);
    const amount = Number(b.amount);
    const currency = b.currency === 'LBP' ? 'lbp' : 'usd';
    if (!validPhone(to)) return send(res, 400, { error: 'أدخل رقم المستلم مع رمز البلد' });
    if (to === me.phone) return send(res, 400, { error: 'لا يمكنك التحويل لنفسك' });
    if (!db.users[to]) return send(res, 400, { error: 'هذا الرقم غير مسجّل بعد. اطلب منه فتح الرابط والتسجيل أولًا' });
    if (!amount || amount <= 0) return send(res, 400, { error: 'أدخل مبلغًا صحيحًا' });
    const fee = Math.round(amount * 0.01 * 100) / 100;
    const total = amount + fee;
    if (me[currency] < total) return send(res, 400, { error: 'رصيدك التجريبي لا يكفي (المبلغ + رسم 1%)' });
    me[currency] = Math.round((me[currency] - total) * 100) / 100;
    const rcpt = db.users[to];
    rcpt[currency] = Math.round((rcpt[currency] + amount) * 100) / 100;
    const tr = { type: 'transfer', ref: ref(), from: me.phone, fromName: me.name, to, toName: rcpt.name, amount, fee, currency: currency.toUpperCase(), at: Date.now() };
    db.transfers.push(tr);
    db.notifications.push({ to, text: 'وصلك تحويل', detail: amount + ' ' + tr.currency + ' من ' + me.name, ref: tr.ref, at: Date.now(), read: false });
    save();
    return send(res, 200, { ok: true, transfer: tr, user: pubUser(me) });
  }


  if (p === '/api/bill' && req.method === 'POST') {
    const b = await readBody(req);
    const providers = ['Touch', 'Alfa', 'كهرباء لبنان', 'Ogero', 'مياه', 'اشتراك مولّد'];
    const provider = String(b.provider || '');
    const account = String(b.account || '').trim();
    const amount = Number(b.amount);
    const currency = b.currency === 'LBP' ? 'lbp' : 'usd';
    if (!providers.includes(provider)) return send(res, 400, { error: 'اختر شركة الفاتورة' });
    if (account.length < 3) return send(res, 400, { error: 'أدخل رقم الهاتف أو رقم الحساب' });
    if (!amount || amount <= 0) return send(res, 400, { error: 'أدخل مبلغًا صحيحًا' });
    if (me[currency] < amount) return send(res, 400, { error: 'رصيدك التجريبي لا يكفي لدفع هذه الفاتورة' });
    me[currency] = Math.round((me[currency] - amount) * 100) / 100;
    const tr = { type: 'bill', ref: ref(), from: me.phone, fromName: me.name, to: provider, toName: provider, provider, account, amount, fee: 0, currency: currency.toUpperCase(), at: Date.now() };
    db.transfers.push(tr);
    db.notifications.push({ to: me.phone, text: 'تم دفع فاتورة', detail: provider + ' — ' + amount + ' ' + tr.currency, ref: tr.ref, at: Date.now(), read: false });
    save();
    return send(res, 200, { ok: true, bill: tr, user: pubUser(me) });
  }

  if (p === '/api/agent' && req.method === 'POST') {
    const b = await readBody(req);
    const agents = ['بيروت', 'طرابلس', 'صيدا', 'زحلة', 'بعلبك', 'النبطية'];
    const agent = String(b.agent || '');
    const action = b.action === 'withdraw' ? 'withdraw' : 'deposit';
    const amount = Number(b.amount);
    const currency = b.currency === 'LBP' ? 'lbp' : 'usd';
    if (!agents.includes(agent)) return send(res, 400, { error: 'اختر الوكيل' });
    if (!amount || amount <= 0) return send(res, 400, { error: 'أدخل مبلغًا صحيحًا' });
    if (action === 'withdraw' && me[currency] < amount) return send(res, 400, { error: 'رصيدك التجريبي لا يكفي للسحب' });
    me[currency] = Math.round((me[currency] + (action === 'deposit' ? amount : -amount)) * 100) / 100;
    const label = (action === 'deposit' ? 'إيداع نقدي' : 'سحب نقدي') + ' — وكيل ' + agent;
    const tr = { type: 'agent', ref: ref(), from: action === 'deposit' ? 'agent:' + agent : me.phone, fromName: label, to: action === 'deposit' ? me.phone : 'agent:' + agent, toName: label, agent, action, amount, fee: 0, currency: currency.toUpperCase(), at: Date.now() };
    db.transfers.push(tr);
    db.notifications.push({ to: me.phone, text: label, detail: amount + ' ' + tr.currency, ref: tr.ref, at: Date.now(), read: false });
    save();
    return send(res, 200, { ok: true, operation: tr, user: pubUser(me) });
  }

  if (p === '/api/recharge' && req.method === 'POST') {
    const b = await readBody(req);
    const carriers = ['Touch', 'Alfa'];
    const denoms = [1, 3, 5, 10, 20];
    const RATE = 89500;
    const carrier = String(b.carrier || '');
    const denom = Number(b.denomination);
    const phone = normPhone(b.phone);
    const currency = b.currency === 'LBP' ? 'lbp' : 'usd';
    if (!carriers.includes(carrier)) return send(res, 400, { error: 'اختر الشركة: Touch أو Alfa' });
    if (!denoms.includes(denom)) return send(res, 400, { error: 'اختر فئة البطاقة' });
    if (!validPhone(phone)) return send(res, 400, { error: 'أدخل رقم الهاتف المراد شحنه مع رمز البلد' });
    const amount = currency === 'lbp' ? denom * RATE : denom;
    if (me[currency] < amount) return send(res, 400, { error: 'رصيدك التجريبي لا يكفي لشراء هذه البطاقة' });
    me[currency] = Math.round((me[currency] - amount) * 100) / 100;
    let digits = '';
    for (let i = 0; i < 14; i++) digits += crypto.randomInt(0, 10);
    const code = digits.replace(/(\d{4})(\d{4})(\d{4})(\d{2})/, '$1-$2-$3-$4');
    const tr = { type: 'recharge', ref: ref(), from: me.phone, fromName: me.name, to: carrier, toName: 'بطاقة شحن ' + carrier, carrier, phone, denomination: denom, code, amount, fee: 0, currency: currency.toUpperCase(), at: Date.now() };
    db.transfers.push(tr);
    db.notifications.push({ to: me.phone, text: 'اشتريت بطاقة شحن ' + carrier, detail: 'بطاقة $' + denom + ' للرقم ' + phone + ' — كود تجريبي ' + code, ref: tr.ref, at: Date.now(), read: false });
    save();
    return send(res, 200, { ok: true, recharge: tr, user: pubUser(me) });
  }

  res.writeHead(404); res.end('not found');
});

server.listen(PORT, () => console.log('Lebanon Pay trial listening on port ' + PORT));

const HTML = `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>لبنان باي — نسخة تجريبية</title>
<link rel="manifest" href="/manifest.json">
<meta name="theme-color" content="#075e2e">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Tajawal:wght@400;500;700;800;900&display=swap" rel="stylesheet">
<style>
:root{--green:#0a7d3b;--deep:#075e2e;--deep2:#043d1e;--mint:#eef7f1;--mint2:#e2f1e7;--ink:#14231a;--muted:#6b7a70;--line:#e7ede9;--gold:#c9a227;--cream:#fdf6e3;--red:#c62828}
*{box-sizing:border-box;font-family:"Tajawal",system-ui,-apple-system,"Segoe UI",Tahoma,Arial,sans-serif;-webkit-tap-highlight-color:transparent}
html,body{margin:0;padding:0}
body{background:#f7f9f7;color:var(--ink);font-size:17px;line-height:1.55}
.wrap{max-width:480px;margin:0 auto;padding:0 18px 110px}
.hidden{display:none!important}
button{cursor:pointer;border:0;font-family:inherit;touch-action:manipulation;-webkit-tap-highlight-color:transparent}
#toast{position:fixed;left:16px;right:16px;bottom:24px;z-index:200;background:#b71c1c;color:#fff;font-weight:800;font-size:16px;text-align:center;padding:15px 18px;border-radius:16px;box-shadow:0 12px 30px rgba(0,0,0,.3);display:none}
input,select{width:100%;padding:15px 16px;font-size:18px;border:1.5px solid var(--line);border-radius:16px;background:#fff;color:var(--ink);outline:none;transition:border-color .15s,box-shadow .15s}
input:focus,select:focus{border-color:var(--green);box-shadow:0 0 0 4px rgba(10,125,59,.12)}
label{display:block;margin:16px 0 7px;font-weight:700;font-size:15.5px}
.row{display:flex;gap:9px}.row select{width:44%;font-weight:700}.row input{flex:1;min-width:0}
.primary{width:100%;padding:17px;font-size:19px;font-weight:800;border-radius:18px;background:linear-gradient(135deg,#0d8a43,var(--deep));color:#fff;margin-top:20px;box-shadow:0 10px 24px rgba(7,94,46,.28)}
.primary:active{transform:scale(.985)}
.secondary{width:100%;padding:15px;font-size:17px;font-weight:800;border-radius:16px;background:var(--mint);color:var(--deep);margin-top:14px}
.card{background:#fff;border-radius:24px;padding:22px;margin:16px 0;box-shadow:0 6px 24px rgba(20,35,26,.06);border:1px solid rgba(231,237,233,.7)}
h2{font-size:21px;font-weight:900;margin:0 0 6px}
h3{font-size:18px;font-weight:800;margin:0 0 8px}
.small{color:var(--muted);font-size:14.5px}
.err{color:var(--red);text-align:center;font-weight:700;min-height:24px;margin:10px 0 0}
.ok{color:var(--green);text-align:center;font-weight:800;margin:10px 0 0}
/* Login */
.hero{margin:0 -18px;padding:44px 24px 74px;background:radial-gradient(420px 300px at 85% -40px,rgba(255,255,255,.22),transparent 60%),radial-gradient(360px 280px at 5% 115%,rgba(255,255,255,.14),transparent 60%),linear-gradient(150deg,#0d8a43,var(--deep) 55%,var(--deep2));color:#fff;text-align:center;border-radius:0 0 34px 34px;position:relative;overflow:hidden}
.hero .logo{width:76px;height:76px;margin:0 auto 14px;background:rgba(255,255,255,.14);border:1.5px solid rgba(255,255,255,.35);border-radius:24px;display:flex;align-items:center;justify-content:center;font-size:40px;font-weight:900;backdrop-filter:blur(4px)}
.hero h1{margin:0;font-size:38px;font-weight:900;letter-spacing:.2px}
.hero p{margin:6px 0 0;opacity:.92;font-size:16.5px}
.hero .trial{display:inline-block;margin-top:16px;background:rgba(255,255,255,.16);border:1px solid rgba(255,255,255,.4);padding:6px 16px;border-radius:999px;font-weight:700;font-size:14.5px}
.authCard{margin-top:-46px;position:relative;z-index:2}
.tabs{display:flex;background:var(--mint);border-radius:16px;padding:5px;gap:5px}
.tabs button{flex:1;padding:13px;font-size:17px;font-weight:800;border-radius:12px;background:transparent;color:var(--muted)}
.tabs button.on{background:#fff;color:var(--deep);box-shadow:0 3px 10px rgba(20,35,26,.10)}
/* Header */
.topbar{display:flex;align-items:center;gap:13px;padding:22px 2px 4px}
.avatar{width:56px;height:56px;border-radius:50%;background:linear-gradient(140deg,#0d8a43,var(--deep));color:#fff;display:flex;align-items:center;justify-content:center;font-size:25px;font-weight:900;box-shadow:0 8px 18px rgba(7,94,46,.30);flex:none}
.topbar .who{flex:1;min-width:0}
.topbar .hello{font-size:19px;font-weight:900;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.topbar .phone{color:var(--muted);font-size:15px;direction:ltr;text-align:right;font-weight:500}
.iconBtn{width:50px;height:50px;border-radius:16px;background:#fff;border:1px solid var(--line);display:flex;align-items:center;justify-content:center;box-shadow:0 4px 14px rgba(20,35,26,.06);color:var(--deep);flex:none;position:relative}
.iconBtn svg{width:25px;height:25px}
.dot{position:absolute;top:-6px;inset-inline-end:-6px;background:#d32f2f;color:#fff;border-radius:999px;min-width:23px;height:23px;line-height:23px;text-align:center;font-size:13px;font-weight:800;padding:0 5px;border:2px solid #f7f9f7}
/* Balance */
.balanceCard{position:relative;overflow:hidden;background:radial-gradient(340px 240px at 92% -60px,rgba(255,255,255,.20),transparent 62%),linear-gradient(145deg,#0c8540,var(--deep) 58%,var(--deep2));color:#fff;border-radius:26px;padding:26px 24px 24px;margin:18px 0 16px;box-shadow:0 16px 34px rgba(7,94,46,.32)}
.balanceCard:before,.balanceCard:after{content:"";position:absolute;border-radius:50%;background:rgba(255,255,255,.07)}
.balanceCard:before{width:230px;height:230px;inset-inline-start:-80px;bottom:-130px}
.balanceCard:after{width:150px;height:150px;inset-inline-start:38px;bottom:-105px}
.balanceCard .lbl{opacity:.92;font-size:16px;font-weight:500;position:relative;z-index:1}
.balance{font-size:47px;font-weight:900;line-height:1.15;direction:ltr;text-align:right;position:relative;z-index:1}
.balance2{font-size:20px;font-weight:700;opacity:.95;position:relative;z-index:1}
.rate{display:inline-block;background:rgba(255,255,255,.17);border:1px solid rgba(255,255,255,.22);border-radius:999px;padding:6px 16px;margin-top:16px;font-size:15px;font-weight:700;position:relative;z-index:1}
/* Currency toggle */
.curToggle{display:flex;gap:10px;margin:4px 0 18px}
.curToggle button{flex:1;padding:15px 6px;font-size:16.5px;font-weight:800;border-radius:999px;background:#fff;color:var(--ink);border:1.5px solid var(--line);box-shadow:0 4px 14px rgba(20,35,26,.05)}
.curToggle button.active{background:var(--mint2);color:var(--deep);border-color:var(--green)}
/* Action tiles */
.tiles{display:grid;grid-template-columns:repeat(4,1fr);gap:11px;margin:0 0 8px}
.tile{background:var(--mint);border:1px solid rgba(10,125,59,.08);border-radius:22px;padding:18px 2px 14px;text-align:center;color:var(--deep);font-size:16px;font-weight:800;box-shadow:0 5px 16px rgba(20,35,26,.05)}
.tile:active{transform:scale(.96)}
.tile svg{width:30px;height:30px;display:block;margin:0 auto 8px}
/* Sections */
.secTitle{font-size:21px;font-weight:900;margin:26px 2px 12px}
.qard{background:linear-gradient(160deg,#fffaf0,var(--cream));border:1px solid #f0e2b6;border-radius:24px;padding:22px;box-shadow:0 6px 24px rgba(160,125,20,.08)}
.qard h3{font-size:19px}
.tag{display:inline-block;background:linear-gradient(135deg,#e3bc3f,var(--gold));color:#fff;border-radius:999px;padding:4px 15px;font-weight:800;font-size:14px;margin-bottom:12px;box-shadow:0 4px 10px rgba(201,162,39,.35)}
.qard p{margin:0 0 10px;color:#4a4230}
.chips{display:grid;grid-template-columns:1fr 1fr 1fr;gap:9px;margin-bottom:4px}
.chips button{padding:15px 4px;font-size:16px;font-weight:800;border-radius:16px;background:var(--mint);color:var(--deep);border:1.5px solid transparent}
.chips button.active{background:var(--green);color:#fff;box-shadow:0 8px 18px rgba(10,125,59,.28)}
.agent{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:15px 0;border-bottom:1px solid var(--line)}
.agent:last-child{border-bottom:0}
.agent .nm{font-weight:800;display:flex;align-items:center;gap:8px}
.agent .nm svg{width:21px;height:21px;color:var(--green)}
.agent .btns{display:flex;gap:7px}
.agent .btns button{padding:10px 18px;font-size:15.5px;font-weight:800;border-radius:12px;background:var(--green);color:#fff}
.agent .btns button.wd{background:var(--mint);color:var(--deep)}
.item{display:flex;gap:13px;align-items:flex-start;padding:15px 0;border-bottom:1px solid var(--line)}
.item:last-child{border-bottom:0}
.item .ic{width:46px;height:46px;border-radius:15px;background:var(--mint);color:var(--deep);display:flex;align-items:center;justify-content:center;flex:none}
.item .ic svg{width:23px;height:23px}
.item .tx{flex:1;min-width:0}
.item .amt{font-weight:900;white-space:nowrap}
.qr{width:180px;height:180px;margin:16px auto;display:grid;grid-template-columns:repeat(12,1fr);grid-template-rows:repeat(12,1fr);border:10px solid #fff;outline:2px solid var(--green);border-radius:8px;background:#fff}
.qr div.on{background:#14231a}
.bigPhone{font-size:27px;font-weight:900;text-align:center;direction:ltr;letter-spacing:.5px}
.backBtn{background:none;color:var(--deep);font-weight:800;font-size:16px;padding:18px 0 0;display:flex;align-items:center;gap:6px}
.backBtn svg{width:20px;height:20px}
.foot{text-align:center;color:var(--muted);font-size:13.5px;margin-top:26px;padding:0 8px}
.credit{text-align:center;margin:18px auto 4px;font-size:15.5px;font-weight:800;color:var(--deep)}
.credit span{color:var(--gold)}
.credit:before,.credit:after{content:"";display:inline-block;vertical-align:middle;width:34px;height:1.5px;background:linear-gradient(90deg,transparent,var(--gold));margin:0 10px}
.credit:after{background:linear-gradient(90deg,var(--gold),transparent)}
.row .ccBtn{width:47%;flex:none;min-height:56px;padding:12px 10px;font-size:17px;font-weight:800;border:2px solid var(--green);border-radius:16px;background:var(--mint);color:var(--deep);display:flex;align-items:center;justify-content:center;gap:6px;box-shadow:0 4px 14px rgba(10,125,59,.12)}
.row .ccBtn:active{transform:scale(.97)}
.row .ccBtn .flag{font-size:22px;line-height:1}
.row .ccBtn .code{direction:ltr}
.row .ccBtn .chev{font-size:13px;color:var(--green)}
.ccOverlay.hidden{display:none!important;pointer-events:none!important}
.ccOverlay{position:fixed;inset:0;background:rgba(10,25,16,.55);z-index:100;display:flex;align-items:flex-end;justify-content:center}
.ccSheet{background:#fff;width:100%;max-width:480px;max-height:82vh;border-radius:26px 26px 0 0;padding:20px 18px calc(16px + env(safe-area-inset-bottom));display:flex;flex-direction:column;box-shadow:0 -12px 40px rgba(0,0,0,.25)}
.ccSheet h3{font-size:20px;text-align:center;margin-bottom:14px}
.ccSearch{margin-bottom:12px}
.ccList{overflow-y:auto;-webkit-overflow-scrolling:touch}
.ccItem{width:100%;display:flex;align-items:center;gap:13px;padding:15px 12px;font-size:18px;font-weight:700;background:#fff;border-bottom:1px solid var(--line);color:var(--ink);text-align:right;border-radius:12px}
.ccItem:active,.ccItem.sel{background:var(--mint)}
.ccItem .flag{font-size:27px;line-height:1}
.ccItem .nm{flex:1}
.ccItem .code{direction:ltr;color:var(--deep);font-weight:900}
.ccItem .tick{color:var(--green);font-weight:900;width:22px;text-align:center}
.ccClose{width:100%;padding:15px;font-size:17px;font-weight:800;border-radius:16px;background:var(--mint);color:var(--deep);margin-top:14px}
/* Bottom nav */
.bottomNav{position:fixed;bottom:0;left:0;right:0;background:rgba(255,255,255,.97);border-top:1px solid var(--line);display:flex;max-width:480px;margin:0 auto;padding:8px 6px calc(8px + env(safe-area-inset-bottom));z-index:50;box-shadow:0 -6px 24px rgba(20,35,26,.06)}
.bottomNav button{flex:1;background:none;color:#93a198;font-size:13px;font-weight:700;padding:6px 0 2px;position:relative;border-radius:14px}
.bottomNav button svg{width:25px;height:25px;display:block;margin:0 auto 3px}
.bottomNav button.active{color:var(--green)}
.bottomNav .dot{top:0;inset-inline-end:calc(50% - 24px)}
.tile.wide{width:100%;display:flex;align-items:center;justify-content:center;gap:11px;padding:17px;font-size:17.5px;margin:0 0 8px}
.tile.wide svg{margin:0;width:27px;height:27px}
.chips.two{grid-template-columns:1fr 1fr}
.denoms{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-bottom:4px}
.denoms button{padding:16px 4px 13px;border-radius:18px;background:var(--mint);color:var(--deep);border:1.5px solid transparent;text-align:center}
.denoms button .d{font-size:23px;font-weight:900;display:block;line-height:1.15;direction:ltr}
.denoms button .l{font-size:13px;font-weight:700;color:var(--muted)}
.denoms button.active{background:linear-gradient(145deg,#0c8540,var(--deep));color:#fff;box-shadow:0 10px 22px rgba(7,94,46,.30)}
.denoms button.active .l{color:rgba(255,255,255,.85)}
.codeCard{background:linear-gradient(150deg,#0c8540,var(--deep) 60%,var(--deep2));color:#fff;border-radius:22px;padding:24px 18px;text-align:center;margin-top:18px;box-shadow:0 14px 30px rgba(7,94,46,.30)}
.codeCard .ct{font-weight:800;font-size:16px;opacity:.94}
.codeCard .code{font-size:27px;font-weight:900;letter-spacing:2px;direction:ltr;margin:12px 0 4px;font-variant-numeric:tabular-nums}
.codeCard .cs{font-size:14px;opacity:.88}
.codeCard .secondary{background:rgba(255,255,255,.16);color:#fff;border:1px solid rgba(255,255,255,.4)}
</style>
</head>
<body>
<div class="wrap">

<!-- AUTH -->
<div id="auth">
  <div class="hero">
    <div class="logo">ل</div>
    <h1>لبنان باي</h1>
    <p>تحويل أموال داخل لبنان — بسرعة وأمان</p>
    <span class="trial">نسخة تجريبية — أموال وهمية فقط</span>
  </div>
  <div class="card authCard">
    <div class="tabs">
      <button type="button" id="tabReg" class="on" onclick="mode('reg')">حساب جديد</button>
      <button type="button" id="tabLog" onclick="mode('log')">تسجيل دخول</button>
    </div>
    <div id="nameBox"><label>الاسم</label><input id="name" placeholder="مثال: علي"></div>
    <label>رقم الهاتف</label>
    <div class="row">
      <input type="hidden" id="cc" value="+961"><button type="button" class="ccBtn" id="ccBtn" onclick="openCc('cc')"><span class="flag">🇱🇧</span><span>لبنان</span><span class="code">+961</span><span class="chev">▾</span></button>
      <input id="phone" inputmode="tel" placeholder="رقمك بدون الصفر الأول">
    </div>
    <label>رمز سري من 4 أرقام</label>
    <input id="pin" inputmode="numeric" maxlength="4" placeholder="••••" style="text-align:center;letter-spacing:8px;font-size:22px">
    <p class="err" id="authErr"></p>
    <button type="button" class="primary" id="authBtn" onclick="doAuth()">إنشاء الحساب التجريبي</button>
    <p class="small" style="text-align:center;margin-top:14px">عند التسجيل تحصل على رصيد وهمي $500 و20,000,000 ل.ل. للتجربة.</p>
  </div>
  <p class="foot">نموذج تجريبي لعرض الفكرة. الإطلاق الحقيقي يحتاج ترخيص مصرف لبنان واتفاقًا رسميًا مع الجهة المالية الشريكة.</p>
  <div class="credit">صُمّم هذا التطبيق على يد <span>أحمد برجاوي</span></div>
</div>

<!-- APP -->
<div id="app" class="hidden">

  <!-- HOME -->
  <div class="view" id="view-home">
    <div class="topbar">
      <div class="avatar" id="avatar">ل</div>
      <div class="who">
        <div class="hello">أهلًا، <span id="myName"></span></div>
        <div class="phone" id="myPhone"></div>
      </div>
      <button type="button" class="iconBtn" id="eyeBtn" onclick="toggleEye()" title="إظهار/إخفاء الرصيد"></button>
    </div>

    <div class="balanceCard">
      <div class="lbl">رصيدك التجريبي — دولار أمريكي</div>
      <div class="balance" id="balUsd"></div>
      <div class="balance2" id="balLbp"></div>
      <span class="rate">سعر الصرف التجريبي: 1$ = 89,500 ل.ل.</span>
    </div>

    <div class="curToggle">
      <button type="button" id="curUsd" class="active" onclick="setCur('USD')">عمليات بالدولار $</button>
      <button type="button" id="curLbp" onclick="setCur('LBP')">عمليات بالليرة ل.ل.</button>
    </div>

    <div class="tiles">
      <button type="button" class="tile" onclick="go('send')"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M22 2 11 13"/><path d="M22 2 15 22l-4-9-9-4Z"/></svg>إرسال</button>
      <button type="button" class="tile" onclick="go('recv')"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12"/><path d="m7 11 5 5 5-5"/><path d="M4 21h16"/></svg>استلام</button>
      <button type="button" class="tile" onclick="go('bills')"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 2h12v20l-2-1.5L14 22l-2-1.5L10 22l-2-1.5L6 22Z"/><path d="M9 7h6M9 11h6"/></svg>فواتير</button>
      <button type="button" class="tile" onclick="go('agents')"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s-7-5.5-7-11a7 7 0 0 1 14 0c0 5.5-7 11-7 11Z"/><circle cx="12" cy="10" r="2.6"/></svg>الوكلاء</button>
    </div>
    <button type="button" class="tile wide" onclick="go('recharge')"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M10.5 18.5h3"/><path d="M12.8 6.5 10 11h2.2l-.9 3.5L14 10h-2.2Z"/></svg>بطاقات شحن Touch وAlfa</button>

    <div class="secTitle">الربط المقترح مع القرض الحسن</div>
    <div class="qard">
      <span class="tag">تصوّر مقترح — قيد الدراسة</span>
      <h3>حسابك الأساسي لدى جمعية القرض الحسن</h3>
      <p>الفكرة أن ترتبط المحفظة بحسابك في جمعية القرض الحسن، فتكون الجمعية هي الجهة الأساسية للإيداع والسحب والقروض الحسنة بلا فوائد — لتيسير أمور الناس داخل لبنان.</p>
      <p class="small">هذا تصوّر مقترح فقط، وليس اتفاقًا قائمًا مع الجمعية.</p>
      <label>حاسبة قرض حسن تجريبية — مبلغ القرض ($)</label>
      <input id="loanAmt" inputmode="decimal" placeholder="مثال: 1000">
      <label>عدد الأشهر</label>
      <input id="loanMonths" inputmode="numeric" placeholder="مثال: 10">
      <p class="ok" id="loanOut"></p>
      <button type="button" class="secondary" onclick="calcLoan()">احسب القسط الشهري</button>
    </div>
    <p class="foot">أموال وهمية للتجربة فقط — لا تتحرك أموال حقيقية.</p>
    <div class="credit">صُمّم هذا التطبيق على يد <span>أحمد برجاوي</span></div>
  </div>

  <!-- SEND -->
  <div class="view hidden" id="view-send">
    <button type="button" class="backBtn" onclick="go('home')"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 5 7 7-7 7"/></svg>رجوع</button>
    <div class="card">
      <h2>إرسال حوالة تجريبية</h2>
      <p class="small">حوّل لأي رقم مسجّل في التطبيق، ويصله إشعار فورًا.</p>
      <label>رقم المستلم</label>
      <div class="row">
        <input type="hidden" id="cc2" value="+961"><button type="button" class="ccBtn" id="cc2Btn" onclick="openCc('cc2')"><span class="flag">🇱🇧</span><span>لبنان</span><span class="code">+961</span><span class="chev">▾</span></button>
        <input id="toPhone" inputmode="tel" placeholder="رقم المستلم بدون الصفر الأول">
      </div>
      <label>المبلغ (<span class="curName">دولار $</span>)</label>
      <input id="amount" inputmode="decimal" placeholder="مثال: 50" style="font-size:24px;font-weight:800;text-align:center">
      <p class="small" style="text-align:center">رسم تجريبي 1% يضاف على المبلغ.</p>
      <p class="err" id="sendErr"></p>
      <p class="ok" id="sendOk"></p>
      <button type="button" class="primary" onclick="doSend()">إرسال الآن</button>
    </div>
  </div>

  <!-- RECEIVE -->
  <div class="view hidden" id="view-recv">
    <button type="button" class="backBtn" onclick="go('home')"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 5 7 7-7 7"/></svg>رجوع</button>
    <div class="card" style="text-align:center">
      <h2>استلام حوالة</h2>
      <p class="small">شارك رقمك مع المرسل، وبعد تسجيله يحوّل لك ويصلك إشعار «وصلك تحويل».</p>
      <div class="qr" id="qr"></div>
      <div class="bigPhone" id="recvPhone"></div>
      <p class="ok" id="copyOk"></p>
      <button type="button" class="primary" onclick="shareNumber()">مشاركة رقمي</button>
    </div>
  </div>

  <!-- BILLS -->
  <div class="view hidden" id="view-bills">
    <button type="button" class="backBtn" onclick="go('home')"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 5 7 7-7 7"/></svg>رجوع</button>
    <div class="card">
      <h2>دفع فواتير (تجريبي)</h2>
      <p class="small">اختر الشركة وادفع من رصيدك الوهمي.</p>
      <div style="height:10px"></div>
      <div class="chips" id="billChips"></div>
      <label>رقم الهاتف / رقم الحساب</label>
      <input id="billAccount" inputmode="tel" placeholder="مثال: 70123456">
      <label>المبلغ (<span class="curName">دولار $</span>)</label>
      <input id="billAmount" inputmode="decimal" placeholder="مثال: 20" style="font-size:22px;font-weight:800;text-align:center">
      <p class="err" id="billErr"></p>
      <p class="ok" id="billOk"></p>
      <button type="button" class="primary" onclick="doBill()">دفع الفاتورة</button>
    </div>
  </div>

  <!-- AGENTS -->
  <div class="view hidden" id="view-agents">
    <button type="button" class="backBtn" onclick="go('home')"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 5 7 7-7 7"/></svg>رجوع</button>
    <div class="card">
      <h2>الوكلاء</h2>
      <p class="small">إيداع وسحب نقدي تجريبي عند وكلاء معتمدين.</p>
      <label>المبلغ (<span class="curName">دولار $</span>)</label>
      <input id="agentAmount" inputmode="decimal" placeholder="مثال: 100" style="font-size:22px;font-weight:800;text-align:center">
      <div id="agentsList" style="margin-top:8px"></div>
      <p class="err" id="agentErr"></p>
      <p class="ok" id="agentOk"></p>
    </div>
  </div>

  <!-- RECHARGE -->
  <div class="view hidden" id="view-recharge">
    <button type="button" class="backBtn" onclick="go('home')"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 5 7 7-7 7"/></svg>رجوع</button>
    <div class="card">
      <h2>بطاقات شحن (تجريبي)</h2>
      <p class="small">اشترِ بطاقة تعبئة رصيد Touch أو Alfa من رصيدك الوهمي، وبيوصلك كود شحن تجريبي.</p>
      <label>الشركة</label>
      <div class="chips two" id="carrierChips"></div>
      <label>فئة البطاقة</label>
      <div class="denoms" id="denomGrid"></div>
      <label>رقم الهاتف المراد شحنه</label>
      <div class="row">
        <input type="hidden" id="cc3" value="+961"><button type="button" class="ccBtn" id="cc3Btn" onclick="openCc('cc3')"><span class="flag">🇱🇧</span><span>لبنان</span><span class="code">+961</span><span class="chev">▾</span></button>
        <input id="rechargePhone" inputmode="tel" placeholder="رقم الهاتف بدون الصفر الأول">
      </div>
      <p class="small" style="text-align:center;margin-top:12px">الدفع من رصيدك التجريبي بعملة العمليات المختارة (<span class="curName">دولار $</span>) — سعر الصرف التجريبي 1$ = 89,500 ل.ل.</p>
      <p class="err" id="rechargeErr"></p>
      <button type="button" class="primary" onclick="doRecharge()">شراء البطاقة</button>
      <div class="codeCard hidden" id="codeCard">
        <div class="ct" id="codeTitle"></div>
        <div class="code" id="codeVal"></div>
        <div class="cs">كود شحن تجريبي — لا يشحن رصيدًا حقيقيًا</div>
        <div class="cs" id="codeRef"></div>
        <button type="button" class="secondary" onclick="copyCode()">نسخ الكود</button>
        <p class="ok" id="copyCodeOk" style="color:#fff"></p>
      </div>
    </div>
  </div>

  <!-- NOTIFICATIONS -->
  <div class="view hidden" id="view-notifs">
    <div class="secTitle" style="margin-top:22px">الإشعارات</div>
    <div class="card"><div id="notifs"><p class="small">لا إشعارات بعد</p></div></div>
  </div>

  <!-- HISTORY -->
  <div class="view hidden" id="view-history">
    <div class="secTitle" style="margin-top:22px">سجل العمليات</div>
    <div class="card"><div id="history"><p class="small">لا عمليات بعد</p></div></div>
  </div>

  <!-- ACCOUNT -->
  <div class="view hidden" id="view-account">
    <div class="secTitle" style="margin-top:22px">حسابي</div>
    <div class="card" style="text-align:center">
      <div class="avatar" id="avatar2" style="margin:6px auto 12px;width:72px;height:72px;font-size:32px">ل</div>
      <div style="font-size:21px;font-weight:900" id="accName"></div>
      <div class="bigPhone" style="font-size:19px;color:var(--muted)" id="accPhone"></div>
      <p class="small" style="margin-top:14px">حساب تجريبي بأموال وهمية. الإطلاق الحقيقي يحتاج ترخيص مصرف لبنان.</p>
      <button type="button" class="secondary" onclick="logout()">تسجيل الخروج</button>
      <div class="credit">صُمّم هذا التطبيق على يد <span>أحمد برجاوي</span></div>
    </div>
  </div>

  <!-- BOTTOM NAV -->
  <nav class="bottomNav" id="bottomNav">
    <button type="button" data-nav="home" class="active" onclick="go('home')"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m3 10.5 9-7.5 9 7.5"/><path d="M5 9.5V21h14V9.5"/><path d="M9.5 21v-6h5v6"/></svg>الرئيسية</button>
    <button type="button" data-nav="send" onclick="go('send')"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M22 2 11 13"/><path d="M22 2 15 22l-4-9-9-4Z"/></svg>إرسال</button>
    <button type="button" data-nav="notifs" onclick="go('notifs')"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M18 9a6 6 0 1 0-12 0c0 6-2.5 7-2.5 7h17S18 15 18 9Z"/><path d="M10 20a2.2 2.2 0 0 0 4 0"/></svg>الإشعارات<span class="dot hidden" id="dot"></span></button>
    <button type="button" data-nav="history" onclick="go('history')"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 2.6-6.4L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3.5 2"/></svg>السجل</button>
    <button type="button" data-nav="account" onclick="go('account')"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-3.6 4.5-5.5 8-5.5s6.5 1.9 8 5.5"/></svg>حسابي</button>
  </nav>
</div>
</div>
<div id="toast"></div>
<div class="ccOverlay hidden" id="ccOverlay" onclick="if(event.target===this)closeCc()">
  <div class="ccSheet">
    <h3>اختر بلدك</h3>
    <input class="ccSearch" id="ccSearch" placeholder="ابحث عن أي بلد في العالم… مثال: ألمانيا أو 49" oninput="renderCcList()">
    <div class="ccList" id="ccList"></div>
    <button type="button" class="ccClose" onclick="closeCc()">إغلاق</button>
  </div>
</div>
<script>
var _mem={};
function storeGet(k){try{return window.localStorage.getItem(k);}catch(e){return _mem[k]||null;}}
function storeSet(k,v){try{window.localStorage.setItem(k,v);}catch(e){_mem[k]=v;}}
function storeDel(k){try{window.localStorage.removeItem(k);}catch(e){delete _mem[k];}}
function showToast(msg){try{var t=document.getElementById('toast');if(!t)return;t.textContent=msg;t.style.display='block';setTimeout(function(){t.style.display='none';},4500);}catch(e){}}
function showErr(detail){try{var t=document.getElementById('toast');if(!t)return;t.innerHTML='حدث خطأ، حدّث الصفحة وحاول مرة أخرى'+(detail?'<div style="font-size:11px;font-weight:400;opacity:.85;margin-top:4px;direction:ltr">'+String(detail).replace(/</g,'&lt;').slice(0,160)+'</div>':'');t.style.display='block';setTimeout(function(){t.style.display='none';},8000);}catch(e){}}
window.onerror=function(msg,src,line){showErr(msg+(line?' (line '+line+')':''));return false;};
if(window.addEventListener)window.addEventListener('unhandledrejection',function(ev){var r=ev&&ev.reason;showErr(r&&(r.message||r)||'promise rejected');});
</script>
<script>
var COUNTRIES=[["لبنان","+961","🇱🇧"],["ألمانيا","+49","🇩🇪"],["سوريا","+963","🇸🇾"],["فلسطين","+970","🇵🇸"],["الأردن","+962","🇯🇴"],["مصر","+20","🇪🇬"],["السعودية","+966","🇸🇦"],["الإمارات","+971","🇦🇪"],["قطر","+974","🇶🇦"],["الكويت","+965","🇰🇼"],["فرنسا","+33","🇫🇷"],["أمريكا","+1","🇺🇸"],["آيسلندا","+354","🇮🇸"],["إثيوبيا","+251","🇪🇹"],["أذربيجان","+994","🇦🇿"],["أرمينيا","+374","🇦🇲"],["أروبا","+297","🇦🇼"],["إريتريا","+291","🇪🇷"],["إسبانيا","+34","🇪🇸"],["أستراليا","+61","🇦🇺"],["إستونيا","+372","🇪🇪"],["إسرائيل","+972","🇮🇱"],["إسواتيني","+268","🇸🇿"],["أفغانستان","+93","🇦🇫"],["إقليم المحيط الهندي البريطاني","+246","🇮🇴"],["الأرجنتين","+54","🇦🇷"],["الإكوادور","+593","🇪🇨"],["ألبانيا","+355","🇦🇱"],["البحرين","+973","🇧🇭"],["البرازيل","+55","🇧🇷"],["البرتغال","+351","🇵🇹"],["البوسنة والهرسك","+387","🇧🇦"],["التشيك","+420","🇨🇿"],["الجبل الأسود","+382","🇲🇪"],["الجزائر","+213","🇩🇿"],["الدانمرك","+45","🇩🇰"],["الرأس الأخضر","+238","🇨🇻"],["السلفادور","+503","🇸🇻"],["السنغال","+221","🇸🇳"],["السودان","+249","🇸🇩"],["السويد","+46","🇸🇪"],["الصحراء الغربية","+212","🇪🇭"],["الصومال","+252","🇸🇴"],["الصين","+86","🇨🇳"],["العراق","+964","🇮🇶"],["الغابون","+241","🇬🇦"],["الفاتيكان","+379","🇻🇦"],["الفلبين","+63","🇵🇭"],["القارة القطبية الجنوبية","+672","🇦🇶"],["الكاميرون","+237","🇨🇲"],["الكونغو","+242","🇨🇬"],["الكونغو الديمقراطية","+243","🇨🇩"],["المغرب","+212","🇲🇦"],["المكسيك","+52","🇲🇽"],["النرويج","+47","🇳🇴"],["النمسا","+43","🇦🇹"],["النيجر","+227","🇳🇪"],["الهند","+91","🇮🇳"],["اليابان","+81","🇯🇵"],["اليمن","+967","🇾🇪"],["اليونان","+30","🇬🇷"],["أنتيغوا وبربودا","+1268","🇦🇬"],["أندورا","+376","🇦🇩"],["إندونيسيا","+62","🇮🇩"],["أنغولا","+244","🇦🇴"],["أنغويلا","+1264","🇦🇮"],["أورغواي","+598","🇺🇾"],["أوزبكستان","+998","🇺🇿"],["أوغندا","+256","🇺🇬"],["أوكرانيا","+380","🇺🇦"],["إيران","+98","🇮🇷"],["أيرلندا","+353","🇮🇪"],["إيطاليا","+39","🇮🇹"],["بابوا غينيا الجديدة","+675","🇵🇬"],["باراغواي","+595","🇵🇾"],["باكستان","+92","🇵🇰"],["بالاو","+680","🇵🇼"],["بربادوس","+1246","🇧🇧"],["برمودا","+1441","🇧🇲"],["بروناي","+673","🇧🇳"],["بريطانيا","+44","🇬🇧"],["بلجيكا","+32","🇧🇪"],["بلغاريا","+359","🇧🇬"],["بليز","+501","🇧🇿"],["بنغلاديش","+880","🇧🇩"],["بنما","+507","🇵🇦"],["بنين","+229","🇧🇯"],["بوتان","+975","🇧🇹"],["بوتسوانا","+267","🇧🇼"],["بورتوريكو","+1787","🇵🇷"],["بوركينا فاسو","+226","🇧🇫"],["بوروندي","+257","🇧🇮"],["بولندا","+48","🇵🇱"],["بوليفيا","+591","🇧🇴"],["بولينيزيا الفرنسية","+689","🇵🇫"],["بونير","+599","🇧🇶"],["بيتكيرن","+64","🇵🇳"],["بيرو","+51","🇵🇪"],["بيلاروس","+375","🇧🇾"],["تايلاند","+66","🇹🇭"],["تايوان","+886","🇹🇼"],["تركمانستان","+993","🇹🇲"],["تركيا","+90","🇹🇷"],["ترينيداد وتوباغو","+1868","🇹🇹"],["تشاد","+235","🇹🇩"],["تشيلي","+56","🇨🇱"],["تنزانيا","+255","🇹🇿"],["توغو","+228","🇹🇬"],["توفالو","+688","🇹🇻"],["توكيلاو","+690","🇹🇰"],["تونس","+216","🇹🇳"],["تونغا","+676","🇹🇴"],["تيمور الشرقية","+670","🇹🇱"],["جامايكا","+1876","🇯🇲"],["جبل طارق","+350","🇬🇮"],["جزر البهاما","+1242","🇧🇸"],["جزر العذراء الأمريكية","+1340","🇻🇮"],["جزر العذراء البريطانية","+1284","🇻🇬"],["جزر القمر","+269","🇰🇲"],["جزر المالديف","+960","🇲🇻"],["جزر أولاند","+358","🇦🇽"],["جزر توركس وكايكوس","+1649","🇹🇨"],["جزر سليمان","+677","🇸🇧"],["جزر فارو","+298","🇫🇴"],["جزر فوكلاند","+500","🇫🇰"],["جزر كايمان","+1345","🇰🇾"],["جزر كوك","+682","🇨🇰"],["جزر كوكوس","+61","🇨🇨"],["جزر مارشال","+692","🇲🇭"],["جزر ماريانا الشمالية","+1670","🇲🇵"],["جزيرة الكريسماس","+61","🇨🇽"],["جزيرة مان","+441624","🇮🇲"],["جزيرة نورفولك","+672","🇳🇫"],["جمهورية أفريقيا الوسطى","+236","🇨🇫"],["جمهورية الدومينيكان","+1809","🇩🇴"],["جنوب أفريقيا","+27","🇿🇦"],["جنوب السودان","+211","🇸🇸"],["جورجيا","+995","🇬🇪"],["جورجيا الجنوبية","+500","🇬🇸"],["جيبوتي","+253","🇩🇯"],["جيرزي","+441534","🇯🇪"],["دومينيكا","+1767","🇩🇲"],["رواندا","+250","🇷🇼"],["روسيا","+7","🇷🇺"],["رومانيا","+40","🇷🇴"],["ريونيون","+262","🇷🇪"],["زامبيا","+260","🇿🇲"],["زيمبابوي","+263","🇿🇼"],["ساحل العاج","+225","🇨🇮"],["ساموا","+685","🇼🇸"],["ساموا الأمريكية","+1684","🇦🇸"],["سان بارتليمي","+590","🇧🇱"],["سان بيير وميكلون","+508","🇵🇲"],["سان مارتن","+590","🇲🇫"],["سان مارينو","+378","🇸🇲"],["سانت فنسنت وجزر غرينادين","+1784","🇻🇨"],["سانت كيتس ونيفيس","+1869","🇰🇳"],["سانت لوسيا","+1758","🇱🇨"],["سانت هيلينا","+290","🇸🇭"],["ساو تومي وبرينسيبي","+239","🇸🇹"],["سريلانكا","+94","🇱🇰"],["سفالبارد","+47","🇸🇯"],["سلوفاكيا","+421","🇸🇰"],["سلوفينيا","+386","🇸🇮"],["سنغافورة","+65","🇸🇬"],["سورينام","+597","🇸🇷"],["سويسرا","+41","🇨🇭"],["سيراليون","+232","🇸🇱"],["سيشل","+248","🇸🇨"],["سينت مارتن","+1721","🇸🇽"],["صربيا","+381","🇷🇸"],["طاجيكستان","+992","🇹🇯"],["عُمان","+968","🇴🇲"],["غامبيا","+220","🇬🇲"],["غانا","+233","🇬🇭"],["غرينادا","+1473","🇬🇩"],["غرينلاند","+299","🇬🇱"],["غواتيمالا","+502","🇬🇹"],["غوادلوب","+590","🇬🇵"],["غوام","+1671","🇬🇺"],["غويانا الفرنسية","+594","🇬🇫"],["غيانا","+592","🇬🇾"],["غيرنزي","+441481","🇬🇬"],["غينيا","+224","🇬🇳"],["غينيا الاستوائية","+240","🇬🇶"],["غينيا بيساو","+245","🇬🇼"],["فانواتو","+678","🇻🇺"],["فنزويلا","+58","🇻🇪"],["فنلندا","+358","🇫🇮"],["فيتنام","+84","🇻🇳"],["فيجي","+679","🇫🇯"],["قبرص","+357","🇨🇾"],["قيرغيزستان","+996","🇰🇬"],["كازاخستان","+7","🇰🇿"],["كاليدونيا الجديدة","+687","🇳🇨"],["كرواتيا","+385","🇭🇷"],["كمبوديا","+855","🇰🇭"],["كندا","+1","🇨🇦"],["كوبا","+53","🇨🇺"],["كوراساو","+599","🇨🇼"],["كوريا الجنوبية","+82","🇰🇷"],["كوريا الشمالية","+850","🇰🇵"],["كوستاريكا","+506","🇨🇷"],["كوسوفو","+383","🇽🇰"],["كولومبيا","+57","🇨🇴"],["كيريباتي","+686","🇰🇮"],["كينيا","+254","🇰🇪"],["لاتفيا","+371","🇱🇻"],["لاوس","+856","🇱🇦"],["لوكسمبورغ","+352","🇱🇺"],["ليبيا","+218","🇱🇾"],["ليبيريا","+231","🇱🇷"],["ليتوانيا","+370","🇱🇹"],["ليختنشتاين","+423","🇱🇮"],["ليسوتو","+266","🇱🇸"],["مارتينيك","+596","🇲🇶"],["ماكاو","+853","🇲🇴"],["مالطا","+356","🇲🇹"],["مالي","+223","🇲🇱"],["ماليزيا","+60","🇲🇾"],["مايوت","+262","🇾🇹"],["مدغشقر","+261","🇲🇬"],["مقدونيا الشمالية","+389","🇲🇰"],["ملاوي","+265","🇲🇼"],["منغوليا","+976","🇲🇳"],["موريتانيا","+222","🇲🇷"],["موريشيوس","+230","🇲🇺"],["موزمبيق","+258","🇲🇿"],["مولدوفا","+373","🇲🇩"],["موناكو","+377","🇲🇨"],["مونتسرات","+1664","🇲🇸"],["ميانمار (بورما)","+95","🇲🇲"],["ميكرونيزيا","+691","🇫🇲"],["ناميبيا","+264","🇳🇦"],["ناورو","+674","🇳🇷"],["نيبال","+977","🇳🇵"],["نيجيريا","+234","🇳🇬"],["نيكاراغوا","+505","🇳🇮"],["نيوزيلندا","+64","🇳🇿"],["نيوي","+683","🇳🇺"],["هايتي","+509","🇭🇹"],["هندوراس","+504","🇭🇳"],["هنغاريا","+36","🇭🇺"],["هولندا","+31","🇳🇱"],["هونغ كونغ","+852","🇭🇰"],["واليس وفوتونا","+681","🇼🇫"]];
var BILLS=["Touch","Alfa","كهرباء لبنان","Ogero","مياه","اشتراك مولّد"];
var AGENTS=["بيروت","طرابلس","صيدا","زحلة","بعلبك","النبطية"];
var EYE='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 12S6 5 12 5s9.5 7 9.5 7-3.5 7-9.5 7S2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="3"/></svg>';
var EYEOFF='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3l18 18"/><path d="M10.6 6.1A9.8 9.8 0 0 1 12 6c6 0 9.5 6 9.5 6a17.6 17.6 0 0 1-3.2 3.7M6.6 6.9A16.9 16.9 0 0 0 2.5 12S6 18 12 18c1.5 0 2.9-.4 4.1-1"/></svg>';
var IC_BELL='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M18 9a6 6 0 1 0-12 0c0 6-2.5 7-2.5 7h17S18 15 18 9Z"/><path d="M10 20a2.2 2.2 0 0 0 4 0"/></svg>';
var IC_SEND='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M22 2 11 13"/><path d="M22 2 15 22l-4-9-9-4Z"/></svg>';
var IC_RECV='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12"/><path d="m7 11 5 5 5-5"/><path d="M4 21h16"/></svg>';
var IC_BILL='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M6 2h12v20l-2-1.5L14 22l-2-1.5L10 22l-2-1.5L6 22Z"/><path d="M9 7h6M9 11h6"/></svg>';
var IC_PIN='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s-7-5.5-7-11a7 7 0 0 1 14 0c0 5.5-7 11-7 11Z"/><circle cx="12" cy="10" r="2.6"/></svg>';
var IC_CARD='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M10.5 18.5h3"/><path d="M12.8 6.5 10 11h2.2l-.9 3.5L14 10h-2.2Z"/></svg>';
var CARRIERS=['Touch','Alfa'], DENOMS=[1,3,5,10,20], RATE=89500, carrier='Touch', denom=5, lastCode='';
var curMode='reg', curCur='USD', billProvider='Touch', hideBal=false, lastUser=null, lastUnread=0;
var ccTarget='cc';
function countryByCode(code,name){if(name)for(var i=0;i<COUNTRIES.length;i++)if(COUNTRIES[i][1]===code&&COUNTRIES[i][0]===name)return COUNTRIES[i];
 for(var j=0;j<COUNTRIES.length;j++)if(COUNTRIES[j][1]===code)return COUNTRIES[j];return COUNTRIES[0];}
function setCc(id,code,name){var inp=document.getElementById(id),btn=document.getElementById(id+'Btn');if(!inp||!btn)return;inp.value=code;var c=countryByCode(code,name);
 btn.setAttribute('data-name',c[0]);
 btn.innerHTML='<span class="flag">'+c[2]+'</span><span>'+c[0]+'</span><span class="code">'+c[1]+'</span><span class="chev">▾</span>';}
function normAr(t){return String(t||'').replace(/[\\u064B-\\u0652]/g,'').replace(/[إأآ]/g,'ا').replace(/ة/g,'ه').replace(/ى/g,'ي').replace(/ؤ/g,'و').replace(/ئ/g,'ي').trim().toLowerCase();}
function openCc(id){ccTarget=id;document.getElementById('ccSearch').value='';
 document.getElementById('ccOverlay').classList.remove('hidden');renderCcList();}
function closeCc(){document.getElementById('ccOverlay').classList.add('hidden');}
function renderCcList(){var q=normAr(document.getElementById('ccSearch').value);
 var cur=document.getElementById(ccTarget).value;
 var curBtn=document.getElementById(ccTarget+'Btn');
 var curName=curBtn?curBtn.getAttribute('data-name'):'';
 var list=document.getElementById('ccList');list.innerHTML='';
 COUNTRIES.forEach(function(c){
  if(q&&normAr(c[0]).indexOf(q)===-1&&c[1].indexOf(q)===-1&&c[1].slice(1).indexOf(q)===-1)return;
  var sel=(c[1]===cur&&(!curName||c[0]===curName));
  var b=document.createElement('button');b.type='button';b.className='ccItem'+(sel?' sel':'');
  b.innerHTML='<span class="flag">'+c[2]+'</span><span class="nm">'+c[0]+'</span><span class="code">'+c[1]+'</span><span class="tick">'+(sel?'✓':'')+'</span>';
  b.onclick=(function(cc){return function(){setCc(ccTarget,cc[1],cc[0]);closeCc();};})(c);
  list.appendChild(b);});
 if(!list.children.length)list.innerHTML='<p class="small" style="text-align:center;padding:18px">لا توجد نتائج — جرّب اسمًا آخر</p>';}
try{setCc('cc','+961');setCc('cc2','+961');setCc('cc3','+961');}catch(e){}
try{document.getElementById('eyeBtn').innerHTML=EYE;}catch(e){}
(function(){try{var c=document.getElementById('billChips');
 BILLS.forEach(function(b,i){var btn=document.createElement('button');btn.textContent=b;if(i===0)btn.className='active';
  btn.onclick=function(){billProvider=b;Array.prototype.forEach.call(c.children,function(x){x.className='';});btn.className='active';};
  c.appendChild(btn);});
 var al=document.getElementById('agentsList');
 AGENTS.forEach(function(a){var d=document.createElement('div');d.className='agent';
  d.innerHTML='<span class="nm">'+IC_PIN+'وكيل '+a+'</span>';
  var b1=document.createElement('button');b1.textContent='إيداع';b1.onclick=function(){doAgent(a,'deposit');};
  var b2=document.createElement('button');b2.textContent='سحب';b2.className='wd';b2.onclick=function(){doAgent(a,'withdraw');};
  var sp=document.createElement('span');sp.className='btns';sp.appendChild(b1);sp.appendChild(b2);d.appendChild(sp);al.appendChild(d);});
 var cc=document.getElementById('carrierChips');
 CARRIERS.forEach(function(car,i){var btn=document.createElement('button');btn.textContent=car;if(i===0)btn.className='active';
  btn.onclick=function(){carrier=car;Array.prototype.forEach.call(cc.children,function(x){x.className='';});btn.className='active';};
  cc.appendChild(btn);});
 var dg=document.getElementById('denomGrid');
 DENOMS.forEach(function(dn){var btn=document.createElement('button');if(dn===denom)btn.className='active';
  btn.innerHTML='<span class="d">$'+dn+'</span><span class="l">'+fmt(dn*RATE)+' ل.ل.</span>';
  btn.onclick=function(){denom=dn;Array.prototype.forEach.call(dg.children,function(x){x.className='';});btn.className='active';};
  dg.appendChild(btn);});}catch(e){}})();
function mode(m){curMode=m;
 document.getElementById('nameBox').style.display=m==='reg'?'block':'none';
 document.getElementById('authBtn').textContent=m==='reg'?'إنشاء الحساب التجريبي':'تسجيل الدخول';
 document.getElementById('tabReg').className=m==='reg'?'on':'';
 document.getElementById('tabLog').className=m==='log'?'on':'';}
function setCur(c){curCur=c;
 document.getElementById('curUsd').className=c==='USD'?'active':'';
 document.getElementById('curLbp').className=c==='LBP'?'active':'';
 Array.prototype.forEach.call(document.querySelectorAll('.curName'),function(e){e.textContent=c==='USD'?'دولار $':'ليرة ل.ل.';});}
function go(v){Array.prototype.forEach.call(document.querySelectorAll('.view'),function(e){e.classList.add('hidden');});
 document.getElementById('view-'+v).classList.remove('hidden');
 var navMap={home:'home',send:'send',recv:'send',bills:'home',agents:'home',recharge:'home',notifs:'notifs',history:'history',account:'account'};
 Array.prototype.forEach.call(document.querySelectorAll('#bottomNav button'),function(b){b.className=b.getAttribute('data-nav')===navMap[v]?'active':'';});
 try{window.scrollTo(0,0);}catch(e){}
 if(v==='recharge'&&lastUser&&!document.getElementById('rechargePhone').value){
  var ph=lastUser.phone,best=null;
  COUNTRIES.forEach(function(c){if(ph.indexOf(c[1])===0&&(!best||c[1].length>best[1].length))best=c;});
  if(best){setCc('cc3',best[1]);document.getElementById('rechargePhone').value=ph.slice(best[1].length);}
  else{document.getElementById('rechargePhone').value=ph.replace(/^\\+/,'');}}
 if(v==='notifs'){api('/api/notifications/read',{}).then(function(){refresh();});}}
function toggleEye(){hideBal=!hideBal;document.getElementById('eyeBtn').innerHTML=hideBal?EYEOFF:EYE;renderBal();}
function renderBal(){if(!lastUser)return;
 document.getElementById('balUsd').textContent=hideBal?'$ ••••':'$'+fmt(lastUser.usd);
 document.getElementById('balLbp').textContent=hideBal?'•••• ل.ل.':fmt(lastUser.lbp)+' ل.ل.';}
function fullPhone(ccId,phoneId){var n=document.getElementById(phoneId).value.replace(/[\\s()-]/g,'').replace(/^0+/,'');return document.getElementById(ccId).value+n;}
function api(path,body){
 var req;
 try{req=fetch(path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json','Authorization':'Bearer '+(storeGet('token')||'')},body:body?JSON.stringify(body):undefined});}
 catch(e){return Promise.resolve({error:'تعذّر الاتصال بالخادم، تحقق من الإنترنت وحاول مرة أخرى'});}
 var timeout=new Promise(function(resolve){setTimeout(function(){resolve({error:'الخادم بطيء الآن (قد يكون نائمًا)، انتظر لحظة واضغط مرة أخرى'});},60000);});
 return Promise.race([req.then(function(r){return r.json();}),timeout]).catch(function(){return{error:'تعذّر الاتصال بالخادم، تحقق من الإنترنت وحاول مرة أخرى'};});}
function doAuth(){
 var err=document.getElementById('authErr');err.textContent='';
 var name=document.getElementById('name').value.trim();
 var num=document.getElementById('phone').value.replace(/[^0-9]/g,'');
 var pin=document.getElementById('pin').value.trim();
 if(curMode==='reg'&&!name){err.textContent='اكتب اسمك أولًا';return;}
 if(num.length<6){err.textContent='اكتب رقم هاتفك بدون الصفر الأول';return;}
 if(!/^[0-9]{4}$/.test(pin)){err.textContent='الرمز السري يجب أن يكون 4 أرقام';return;}
 var btn=document.getElementById('authBtn');var old=btn.textContent;btn.textContent='جارٍ الاتصال… انتظر لحظة';btn.disabled=true;
 var body={name:name,phone:fullPhone('cc','phone'),pin:pin};
 api(curMode==='reg'?'/api/register':'/api/login',body).then(function(d){
  btn.textContent=old;btn.disabled=false;
  if(!d||d.error){err.textContent=(d&&d.error)||'حدث خطأ، حاول مرة أخرى';return;}
  storeSet('token',d.token);showApp();refresh();
 });}
function fmt(n){return Number(n).toLocaleString('en-US');}
function showApp(){document.getElementById('auth').classList.add('hidden');document.getElementById('app').classList.remove('hidden');}
function drawQr(phone){var q=document.getElementById('qr');q.innerHTML='';var seed=0;
 for(var i=0;i<phone.length;i++)seed=(seed*31+phone.charCodeAt(i))>>>0;
 for(var j=0;j<144;j++){seed=(seed*1103515245+12345)>>>0;var d=document.createElement('div');
  if((seed>>16)%2)d.className='on';q.appendChild(d);}}
function refresh(){
 api('/api/me').then(function(d){
  if(d.error)return;
  lastUser=d.user;
  document.getElementById('myName').textContent=d.user.name;
  document.getElementById('myPhone').textContent=d.user.phone;
  document.getElementById('recvPhone').textContent=d.user.phone;
  document.getElementById('accName').textContent=d.user.name;
  document.getElementById('accPhone').textContent=d.user.phone;
  var ini=(d.user.name||'ل').trim().charAt(0).toUpperCase();
  document.getElementById('avatar').textContent=ini;
  document.getElementById('avatar2').textContent=ini;
  drawQr(d.user.phone);renderBal();
  var dot=document.getElementById('dot');
  if(d.unread>0){dot.textContent=d.unread;dot.classList.remove('hidden');
    if(d.unread>lastUnread&&navigator.vibrate)navigator.vibrate(200);
  }else dot.classList.add('hidden');
  lastUnread=d.unread;
  document.getElementById('notifs').innerHTML=d.notifications.length?d.notifications.map(function(n){
    return '<div class="item"><span class="ic">'+IC_BELL+'</span><div class="tx"><b>'+n.text+'</b><div>'+n.detail+'</div><div class="small">'+new Date(n.at).toLocaleString()+'</div></div></div>';}).join(''):'<p class="small">لا إشعارات بعد</p>';
  document.getElementById('history').innerHTML=d.history.length?d.history.map(function(t){
    var label,ic,sign;
    if(t.type==='recharge'){label='بطاقة شحن '+t.carrier+' $'+t.denomination+' ('+t.phone+')';ic=IC_CARD;sign='−';}
    else if(t.type==='bill'){label='دفعت فاتورة '+t.provider+' ('+t.account+')';ic=IC_BILL;sign='−';}
    else if(t.type==='agent'){label=t.toName;ic=IC_PIN;sign=(t.action==='deposit'?'+':'−');}
    else if(t.from===d.user.phone){label='أرسلت إلى '+t.toName;ic=IC_SEND;sign='−';}
    else{label='وصلك من '+t.fromName;ic=IC_RECV;sign='+';}
    return '<div class="item"><span class="ic">'+ic+'</span><div class="tx"><b>'+label+'</b><div class="small">مرجع '+t.ref+' • '+new Date(t.at).toLocaleString()+'</div></div><div class="amt">'+sign+fmt(t.amount)+' '+t.currency+'</div></div>';}).join(''):'<p class="small">لا عمليات بعد</p>';
 });}
function doSend(){
 document.getElementById('sendErr').textContent='';document.getElementById('sendOk').textContent='';
 api('/api/transfer',{to:fullPhone('cc2','toPhone'),amount:Number(document.getElementById('amount').value),currency:curCur}).then(function(d){
  if(d.error){document.getElementById('sendErr').textContent=d.error;return;}
  document.getElementById('sendOk').textContent='تم الإرسال بنجاح! رقم المرجع '+d.transfer.ref;
  refresh();
 });}
function doBill(){
 document.getElementById('billErr').textContent='';document.getElementById('billOk').textContent='';
 api('/api/bill',{provider:billProvider,account:document.getElementById('billAccount').value,amount:Number(document.getElementById('billAmount').value),currency:curCur}).then(function(d){
  if(d.error){document.getElementById('billErr').textContent=d.error;return;}
  document.getElementById('billOk').textContent='تم دفع فاتورة '+d.bill.provider+'! رقم المرجع '+d.bill.ref;
  refresh();
 });}
function doAgent(agent,action){
 document.getElementById('agentErr').textContent='';document.getElementById('agentOk').textContent='';
 api('/api/agent',{agent:agent,action:action,amount:Number(document.getElementById('agentAmount').value),currency:curCur}).then(function(d){
  if(d.error){document.getElementById('agentErr').textContent=d.error;return;}
  document.getElementById('agentOk').textContent=d.operation.toName+' — مرجع '+d.operation.ref;
  refresh();
 });}
function doRecharge(){
 document.getElementById('rechargeErr').textContent='';document.getElementById('copyCodeOk').textContent='';
 api('/api/recharge',{carrier:carrier,denomination:denom,phone:fullPhone('cc3','rechargePhone'),currency:curCur}).then(function(d){
  if(d.error){document.getElementById('rechargeErr').textContent=d.error;return;}
  lastCode=d.recharge.code;
  document.getElementById('codeTitle').textContent='بطاقة شحن '+d.recharge.carrier+' — $'+d.recharge.denomination+' للرقم '+d.recharge.phone;
  document.getElementById('codeVal').textContent=d.recharge.code;
  document.getElementById('codeRef').textContent='رقم المرجع '+d.recharge.ref;
  document.getElementById('codeCard').classList.remove('hidden');
  refresh();
 });}
function copyCode(){
 if(navigator.clipboard&&lastCode){navigator.clipboard.writeText(lastCode);
  document.getElementById('copyCodeOk').textContent='تم نسخ الكود التجريبي';}}
function shareNumber(){var phone=lastUser?lastUser.phone:'';
 var text='حوّل لي على لبنان باي (تجريبي) على رقمي: '+phone;
 if(navigator.share){navigator.share({text:text});}
 else if(navigator.clipboard){navigator.clipboard.writeText(phone);document.getElementById('copyOk').textContent='تم نسخ رقمك';}}
function calcLoan(){var a=Number(document.getElementById('loanAmt').value),m=Number(document.getElementById('loanMonths').value);
 if(!a||!m||a<=0||m<=0){document.getElementById('loanOut').textContent='أدخل المبلغ وعدد الأشهر';return;}
 document.getElementById('loanOut').textContent='القسط الشهري التجريبي: $'+fmt(Math.round(a/m*100)/100)+' لمدة '+m+' شهرًا، بلا فوائد.';}
function logout(){storeDel('token');location.reload();}
try{if(storeGet('token')){showApp();refresh();}}catch(e){}
setInterval(function(){try{if(storeGet('token'))refresh();}catch(e){}},5000);
try{if('serviceWorker' in navigator&&navigator.serviceWorker.getRegistrations)navigator.serviceWorker.getRegistrations().then(function(rs){rs.forEach(function(r){r.unregister();});});}catch(e){}
</script>
</body>
</html>`;

