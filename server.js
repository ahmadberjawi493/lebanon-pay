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
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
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
    res.writeHead(200, { 'Content-Type': 'application/javascript' });
    return res.end("self.addEventListener('install',e=>self.skipWaiting());self.addEventListener('fetch',e=>{});");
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

  res.writeHead(404); res.end('not found');
});

server.listen(PORT, () => console.log('Lebanon Pay trial listening on port ' + PORT));

const HTML = `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>لبنان باي — نسخة تجريبية</title>
<link rel="manifest" href="/manifest.json">
<meta name="theme-color" content="#0a7d3b">
<style>
*{box-sizing:border-box;font-family:system-ui,-apple-system,"Segoe UI",Tahoma,Arial,sans-serif}
body{margin:0;background:#eef5f0;color:#123}
.wrap{max-width:480px;margin:0 auto;padding:16px}
.card{background:#fff;border-radius:18px;padding:20px;margin:14px 0;box-shadow:0 2px 10px rgba(0,0,0,.08)}
h1{color:#0a7d3b;text-align:center;margin:10px 0 2px}
h3{margin:4px 0 8px}
.sub{text-align:center;color:#555;margin:0 0 8px}
.badge{display:block;text-align:center;background:#fff3cd;color:#7a5b00;border-radius:10px;padding:8px;font-weight:bold}
label{display:block;margin:14px 0 6px;font-weight:bold}
input,select{width:100%;padding:14px;font-size:18px;border:2px solid #cfe3d4;border-radius:12px;background:#fff}
.row{display:flex;gap:8px}.row select{width:42%}.row input{flex:1}
button{width:100%;padding:16px;font-size:19px;font-weight:bold;border:0;border-radius:14px;background:#0a7d3b;color:#fff;margin-top:16px;cursor:pointer}
button.secondary{background:#e6f2e9;color:#0a7d3b}
.balanceCard{background:linear-gradient(135deg,#0a7d3b,#065c2b);color:#fff;border-radius:18px;padding:20px;margin:14px 0;box-shadow:0 2px 10px rgba(0,0,0,.15)}
.balance{font-size:34px;font-weight:bold;text-align:center}
.balance2{font-size:20px;text-align:center;opacity:.95}
.rate{text-align:center;background:rgba(255,255,255,.18);border-radius:10px;padding:6px;margin-top:10px;font-size:15px}
.eye{background:none;border:0;font-size:24px;cursor:pointer;padding:4px;width:auto;margin:0}
.err{color:#b00020;text-align:center;font-weight:bold;min-height:22px}
.ok{color:#0a7d3b;text-align:center;font-weight:bold}
.item{border-bottom:1px solid #eee;padding:10px 2px}
.small{color:#666;font-size:14px}
.bell{position:relative;display:inline-block;font-size:22px}
.dot{position:absolute;top:-6px;left:-12px;background:#d00;color:#fff;border-radius:50%;min-width:22px;height:22px;line-height:22px;text-align:center;font-size:13px;font-weight:bold}
.hidden{display:none}
.tabs{display:flex;gap:8px}.tabs button{margin-top:0}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:14px 0}
.grid button{margin-top:0;padding:20px 6px;font-size:20px;background:#fff;color:#0a7d3b;border:2px solid #cfe3d4;box-shadow:0 2px 8px rgba(0,0,0,.06)}
.grid button .ic{display:block;font-size:32px;margin-bottom:6px}
.curToggle{display:flex;gap:8px;margin:14px 0}
.curToggle button{margin-top:0;background:#fff;color:#333;border:2px solid #cfe3d4}
.curToggle button.active{background:#0a7d3b;color:#fff;border-color:#0a7d3b}
.chips{display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px}
.chips button{margin-top:0;padding:14px 4px;font-size:16px;background:#e6f2e9;color:#065c2b}
.chips button.active{background:#0a7d3b;color:#fff}
.agent{display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #eee;padding:12px 2px}
.agent button{width:auto;margin-top:0;padding:10px 16px;font-size:16px}
.qr{width:170px;height:170px;margin:12px auto;display:grid;grid-template-columns:repeat(12,1fr);grid-template-rows:repeat(12,1fr);border:8px solid #fff;outline:2px solid #0a7d3b;background:#fff}
.qr div.on{background:#123}
.bigPhone{font-size:26px;font-weight:bold;text-align:center;direction:ltr}
.qard{background:#fff8e1;border:2px solid #e6c65c}
.tag{display:inline-block;background:#e6c65c;color:#5b4700;border-radius:8px;padding:3px 10px;font-weight:bold;font-size:14px}
</style>
</head>
<body>
<div class="wrap">
<h1>🇱🇧 لبنان باي</h1>
<p class="sub">تحويل أموال داخل لبنان — نسخة مشتركة للتجربة</p>
<span class="badge">⚠️ أموال وهمية للتجربة فقط — لا تتحرك أموال حقيقية</span>

<div id="auth" class="card">
  <div class="tabs">
    <button id="tabReg" onclick="mode('reg')">حساب جديد</button>
    <button id="tabLog" class="secondary" onclick="mode('log')">تسجيل دخول</button>
  </div>
  <div id="nameBox"><label>الاسم</label><input id="name" placeholder="مثال: علي"></div>
  <label>رقم الهاتف</label>
  <div class="row">
    <select id="cc"></select>
    <input id="phone" inputmode="tel" placeholder="رقمك بدون الصفر الأول">
  </div>
  <label>رمز سري من 4 أرقام</label>
  <input id="pin" inputmode="numeric" maxlength="4" placeholder="••••">
  <p class="err" id="authErr"></p>
  <button id="authBtn" onclick="doAuth()">إنشاء الحساب التجريبي</button>
  <p class="small">عند التسجيل تحصل على رصيد وهمي $500 و20,000,000 ل.ل. للتجربة.</p>
</div>

<div id="app" class="hidden">
  <div class="balanceCard">
    <p style="text-align:center;margin:0">أهلًا <b id="myName"></b> <span id="myPhone" style="opacity:.85"></span>
      <button class="eye" id="eyeBtn" onclick="toggleEye()" title="إظهار/إخفاء الرصيد">👁️</button>
      <span class="bell">🔔<span class="dot hidden" id="dot"></span></span>
    </p>
    <p style="text-align:center;margin:8px 0 0;opacity:.9">رصيدك التجريبي — دولار أمريكي</p>
    <div class="balance" id="balUsd"></div>
    <div class="balance2" id="balLbp"></div>
    <div class="rate">سعر الصرف التجريبي: 1$ = 89,500 ل.ل.</div>
  </div>
  <div class="card" id="notifCard"><div id="notifs"></div></div>

  <div class="curToggle">
    <button id="curUsd" class="active" onclick="setCur('USD')">عمليات بالدولار $</button>
    <button id="curLbp" onclick="setCur('LBP')">عمليات بالليرة ل.ل.</button>
  </div>

  <div class="grid">
    <button onclick="showSec('sendSec')"><span class="ic">✈️</span>إرسال</button>
    <button onclick="showSec('recvSec')"><span class="ic">⬇️</span>استلام</button>
    <button onclick="showSec('billsSec')"><span class="ic">🧾</span>فواتير</button>
    <button onclick="showSec('agentsSec')"><span class="ic">📍</span>الوكلاء</button>
  </div>

  <div class="card sec" id="sendSec">
    <h3>إرسال حوالة تجريبية</h3>
    <label>رقم المستلم</label>
    <div class="row">
      <select id="cc2"></select>
      <input id="toPhone" inputmode="tel" placeholder="رقم المستلم بدون الصفر الأول">
    </div>
    <label>المبلغ (<span class="curName">دولار $</span>)</label>
    <input id="amount" inputmode="decimal" placeholder="مثال: 50">
    <p class="small">رسم تجريبي 1% يضاف على المبلغ.</p>
    <p class="err" id="sendErr"></p>
    <p class="ok" id="sendOk"></p>
    <button onclick="doSend()">إرسال الآن</button>
  </div>

  <div class="card sec hidden" id="recvSec">
    <h3>استلام حوالة</h3>
    <p class="small">شارك رقمك مع المرسل، وبعد تسجيله يحوّل لك ويصلك إشعار «وصلك تحويل».</p>
    <div class="qr" id="qr"></div>
    <div class="bigPhone" id="recvPhone"></div>
    <p class="ok" id="copyOk"></p>
    <button onclick="shareNumber()">مشاركة رقمي</button>
  </div>

  <div class="card sec hidden" id="billsSec">
    <h3>دفع فواتير (تجريبي)</h3>
    <div class="chips" id="billChips"></div>
    <label>رقم الهاتف / رقم الحساب</label>
    <input id="billAccount" inputmode="tel" placeholder="مثال: 70123456">
    <label>المبلغ (<span class="curName">دولار $</span>)</label>
    <input id="billAmount" inputmode="decimal" placeholder="مثال: 20">
    <p class="err" id="billErr"></p>
    <p class="ok" id="billOk"></p>
    <button onclick="doBill()">دفع الفاتورة</button>
  </div>

  <div class="card sec hidden" id="agentsSec">
    <h3>الوكلاء — إيداع وسحب نقدي (تجريبي)</h3>
    <label>المبلغ (<span class="curName">دولار $</span>)</label>
    <input id="agentAmount" inputmode="decimal" placeholder="مثال: 100">
    <div id="agentsList"></div>
    <p class="err" id="agentErr"></p>
    <p class="ok" id="agentOk"></p>
  </div>

  <div class="card qard">
    <h3>الربط المقترح مع القرض الحسن</h3>
    <span class="tag">تصوّر مقترح — قيد الدراسة</span>
    <p>الفكرة أن ترتبط المحفظة بحسابك في جمعية القرض الحسن، فتكون الجمعية هي الجهة الأساسية للإيداع والسحب والقروض الحسنة بلا فوائد — لتيسير أمور الناس داخل لبنان.</p>
    <p class="small">هذا تصوّر مقترح فقط، وليس اتفاقًا قائمًا مع الجمعية.</p>
    <h4>حاسبة قرض حسن تجريبية (بلا فوائد)</h4>
    <label>مبلغ القرض ($)</label>
    <input id="loanAmt" inputmode="decimal" placeholder="مثال: 1000">
    <label>عدد الأشهر</label>
    <input id="loanMonths" inputmode="numeric" placeholder="مثال: 10">
    <p class="ok" id="loanOut"></p>
    <button class="secondary" onclick="calcLoan()">احسب القسط الشهري</button>
  </div>

  <div class="card">
    <h3>سجل العمليات</h3>
    <div id="history"><p class="small">لا عمليات بعد</p></div>
    <button class="secondary" onclick="logout()">تسجيل الخروج</button>
  </div>
</div>
<p class="small" style="text-align:center">نموذج تجريبي لعرض الفكرة. الإطلاق الحقيقي يحتاج ترخيص مصرف لبنان واتفاقًا رسميًا مع الجهة المالية الشريكة.</p>
</div>
<script>
var COUNTRIES=[["لبنان","+961"],["ألمانيا","+49"],["فرنسا","+33"],["بريطانيا","+44"],["أمريكا","+1"],["كندا","+1"],["السعودية","+966"],["الإمارات","+971"],["قطر","+974"],["الكويت","+965"],["الأردن","+962"],["سوريا","+963"],["مصر","+20"],["العراق","+964"],["تركيا","+90"],["السويد","+46"],["هولندا","+31"],["بلجيكا","+32"],["سويسرا","+41"],["أستراليا","+61"]];
var BILLS=["Touch","Alfa","كهرباء لبنان","Ogero","مياه","اشتراك مولّد"];
var AGENTS=["بيروت","طرابلس","صيدا","زحلة","بعلبك","النبطية"];
var curMode='reg', curCur='USD', billProvider='Touch', hideBal=false, lastUser=null;
function fillCc(id){var s=document.getElementById(id);COUNTRIES.forEach(function(c){var o=document.createElement('option');o.value=c[1];o.textContent=c[0]+' '+c[1];s.appendChild(o);});}
fillCc('cc');fillCc('cc2');
(function(){var c=document.getElementById('billChips');
 BILLS.forEach(function(b,i){var btn=document.createElement('button');btn.textContent=b;if(i===0)btn.className='active';
  btn.onclick=function(){billProvider=b;Array.prototype.forEach.call(c.children,function(x){x.className='';});btn.className='active';};
  c.appendChild(btn);});
 var al=document.getElementById('agentsList');
 AGENTS.forEach(function(a){var d=document.createElement('div');d.className='agent';
  d.innerHTML='<b>📍 وكيل '+a+'</b>';
  var b1=document.createElement('button');b1.textContent='إيداع';b1.onclick=function(){doAgent(a,'deposit');};
  var b2=document.createElement('button');b2.textContent='سحب';b2.className='secondary';b2.onclick=function(){doAgent(a,'withdraw');};
  var sp=document.createElement('span');sp.appendChild(b1);sp.appendChild(b2);d.appendChild(sp);al.appendChild(d);});
})();
function mode(m){curMode=m;
 document.getElementById('nameBox').style.display=m==='reg'?'block':'none';
 document.getElementById('authBtn').textContent=m==='reg'?'إنشاء الحساب التجريبي':'تسجيل الدخول';
 document.getElementById('tabReg').className=m==='reg'?'':'secondary';
 document.getElementById('tabLog').className=m==='log'?'':'secondary';}
function setCur(c){curCur=c;
 document.getElementById('curUsd').className=c==='USD'?'active':'';
 document.getElementById('curLbp').className=c==='LBP'?'active':'';
 Array.prototype.forEach.call(document.querySelectorAll('.curName'),function(e){e.textContent=c==='USD'?'دولار $':'ليرة ل.ل.';});}
function showSec(id){Array.prototype.forEach.call(document.querySelectorAll('.sec'),function(e){e.classList.add('hidden');});
 document.getElementById(id).classList.remove('hidden');
 document.getElementById(id).scrollIntoView({behavior:'smooth',block:'start'});}
function toggleEye(){hideBal=!hideBal;document.getElementById('eyeBtn').textContent=hideBal?'🙈':'👁️';renderBal();}
function renderBal(){if(!lastUser)return;
 document.getElementById('balUsd').textContent=hideBal?'$ ••••':'$'+fmt(lastUser.usd);
 document.getElementById('balLbp').textContent=hideBal?'•••• ل.ل.':fmt(lastUser.lbp)+' ل.ل.';}
function fullPhone(ccId,phoneId){var n=document.getElementById(phoneId).value.replace(/[\s()-]/g,'').replace(/^0+/,'');return document.getElementById(ccId).value+n;}
function api(path,body){return fetch(path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json','Authorization':'Bearer '+(localStorage.getItem('token')||'')},body:body?JSON.stringify(body):undefined}).then(function(r){return r.json();});}
function doAuth(){
 var body={name:document.getElementById('name').value,phone:fullPhone('cc','phone'),pin:document.getElementById('pin').value};
 api(curMode==='reg'?'/api/register':'/api/login',body).then(function(d){
  if(d.error){document.getElementById('authErr').textContent=d.error;return;}
  localStorage.setItem('token',d.token);showApp();refresh();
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
  drawQr(d.user.phone);renderBal();
  var dot=document.getElementById('dot');
  if(d.unread>0){dot.textContent=d.unread;dot.classList.remove('hidden');
    if(navigator.vibrate)navigator.vibrate(200);
  }else dot.classList.add('hidden');
  document.getElementById('notifs').innerHTML=d.notifications.length?d.notifications.slice(0,5).map(function(n){
    return '<div class="item">🔔 <b>'+n.text+'</b> — '+n.detail+'<div class="small">'+new Date(n.at).toLocaleString()+'</div></div>';}).join(''):'<p class="small">لا إشعارات بعد</p>';
  document.getElementById('history').innerHTML=d.history.length?d.history.map(function(t){
    var label;
    if(t.type==='bill')label='🧾 دفعت فاتورة '+t.provider+' ('+t.account+')';
    else if(t.type==='agent')label='📍 '+t.toName;
    else label=(t.from===d.user.phone?'⬆️ أرسلت إلى '+t.toName:'⬇️ وصلك من '+t.fromName);
    return '<div class="item">'+label+' — <b>'+fmt(t.amount)+' '+t.currency+'</b><div class="small">مرجع '+t.ref+' • '+new Date(t.at).toLocaleString()+'</div></div>';}).join(''):'<p class="small">لا عمليات بعد</p>';
 });}
function doSend(){
 document.getElementById('sendErr').textContent='';document.getElementById('sendOk').textContent='';
 api('/api/transfer',{to:fullPhone('cc2','toPhone'),amount:Number(document.getElementById('amount').value),currency:curCur}).then(function(d){
  if(d.error){document.getElementById('sendErr').textContent=d.error;return;}
  document.getElementById('sendOk').textContent='✅ تم الإرسال! رقم المرجع '+d.transfer.ref;
  refresh();
 });}
function doBill(){
 document.getElementById('billErr').textContent='';document.getElementById('billOk').textContent='';
 api('/api/bill',{provider:billProvider,account:document.getElementById('billAccount').value,amount:Number(document.getElementById('billAmount').value),currency:curCur}).then(function(d){
  if(d.error){document.getElementById('billErr').textContent=d.error;return;}
  document.getElementById('billOk').textContent='✅ تم دفع فاتورة '+d.bill.provider+'! رقم المرجع '+d.bill.ref;
  refresh();
 });}
function doAgent(agent,action){
 document.getElementById('agentErr').textContent='';document.getElementById('agentOk').textContent='';
 api('/api/agent',{agent:agent,action:action,amount:Number(document.getElementById('agentAmount').value),currency:curCur}).then(function(d){
  if(d.error){document.getElementById('agentErr').textContent=d.error;return;}
  document.getElementById('agentOk').textContent='✅ '+d.operation.toName+' — مرجع '+d.operation.ref;
  refresh();
 });}
function shareNumber(){var phone=lastUser?lastUser.phone:'';
 var text='حوّل لي على لبنان باي (تجريبي) على رقمي: '+phone;
 if(navigator.share){navigator.share({text:text});}
 else if(navigator.clipboard){navigator.clipboard.writeText(phone);document.getElementById('copyOk').textContent='✅ تم نسخ رقمك';}}
function calcLoan(){var a=Number(document.getElementById('loanAmt').value),m=Number(document.getElementById('loanMonths').value);
 if(!a||!m||a<=0||m<=0){document.getElementById('loanOut').textContent='أدخل المبلغ وعدد الأشهر';return;}
 document.getElementById('loanOut').textContent='القسط الشهري التجريبي: $'+fmt(Math.round(a/m*100)/100)+' لمدة '+m+' شهرًا، بلا فوائد.';}
function logout(){localStorage.removeItem('token');location.reload();}
if(localStorage.getItem('token')){showApp();refresh();}
setInterval(function(){if(localStorage.getItem('token'))refresh();},5000);
if('serviceWorker' in navigator)navigator.serviceWorker.register('/sw.js');
</script>
</body>
</html>`;
