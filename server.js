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
    const tr = { ref: ref(), from: me.phone, fromName: me.name, to, toName: rcpt.name, amount, fee, currency: currency.toUpperCase(), at: Date.now() };
    db.transfers.push(tr);
    db.notifications.push({ to, text: 'وصلك تحويل', detail: amount + ' ' + tr.currency + ' من ' + me.name, ref: tr.ref, at: Date.now(), read: false });
    save();
    return send(res, 200, { ok: true, transfer: tr, user: pubUser(me) });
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
.sub{text-align:center;color:#555;margin:0 0 8px}
.badge{display:block;text-align:center;background:#fff3cd;color:#7a5b00;border-radius:10px;padding:8px;font-weight:bold}
label{display:block;margin:14px 0 6px;font-weight:bold}
input,select{width:100%;padding:14px;font-size:18px;border:2px solid #cfe3d4;border-radius:12px;background:#fff}
.row{display:flex;gap:8px}.row select{width:42%}.row input{flex:1}
button{width:100%;padding:16px;font-size:19px;font-weight:bold;border:0;border-radius:14px;background:#0a7d3b;color:#fff;margin-top:16px;cursor:pointer}
button.secondary{background:#e6f2e9;color:#0a7d3b}
.balance{font-size:30px;font-weight:bold;color:#0a7d3b;text-align:center}
.balance2{font-size:20px;text-align:center;color:#333}
.err{color:#b00020;text-align:center;font-weight:bold;min-height:22px}
.ok{color:#0a7d3b;text-align:center;font-weight:bold}
.item{border-bottom:1px solid #eee;padding:10px 2px}
.small{color:#666;font-size:14px}
.bell{position:relative;display:inline-block}
.dot{position:absolute;top:-6px;left:-10px;background:#d00;color:#fff;border-radius:50%;min-width:22px;height:22px;line-height:22px;text-align:center;font-size:13px;font-weight:bold}
.hidden{display:none}
.tabs{display:flex;gap:8px}.tabs button{margin-top:0}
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
  <div class="card">
    <p style="text-align:center;margin:0">أهلًا <b id="myName"></b> <span class="small" id="myPhone"></span></p>
    <div class="balance" id="balUsd"></div>
    <div class="balance2" id="balLbp"></div>
    <p style="text-align:center"><span class="bell">🔔<span class="dot hidden" id="dot"></span></span></p>
    <div id="notifs"></div>
  </div>

  <div class="card">
    <h3>إرسال حوالة تجريبية</h3>
    <label>رقم المستلم</label>
    <div class="row">
      <select id="cc2"></select>
      <input id="toPhone" inputmode="tel" placeholder="رقم المستلم بدون الصفر الأول">
    </div>
    <label>المبلغ</label>
    <div class="row">
      <select id="cur"><option value="USD">دولار $</option><option value="LBP">ليرة ل.ل.</option></select>
      <input id="amount" inputmode="decimal" placeholder="مثال: 50">
    </div>
    <p class="small">رسم تجريبي 1% يضاف على المبلغ.</p>
    <p class="err" id="sendErr"></p>
    <p class="ok" id="sendOk"></p>
    <button onclick="doSend()">إرسال الآن</button>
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
function fillCc(id){var s=document.getElementById(id);COUNTRIES.forEach(function(c){var o=document.createElement('option');o.value=c[1];o.textContent=c[0]+' '+c[1];s.appendChild(o);});}
fillCc('cc');fillCc('cc2');
var curMode='reg';
function mode(m){curMode=m;
 document.getElementById('nameBox').style.display=m==='reg'?'block':'none';
 document.getElementById('authBtn').textContent=m==='reg'?'إنشاء الحساب التجريبي':'تسجيل الدخول';
 document.getElementById('tabReg').className=m==='reg'?'':'secondary';
 document.getElementById('tabLog').className=m==='log'?'':'secondary';}
function fullPhone(ccId,phoneId){var n=document.getElementById(phoneId).value.replace(/[\\s()-]/g,'').replace(/^0+/,'');return document.getElementById(ccId).value+n;}
function api(path,body){return fetch(path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json','Authorization':'Bearer '+(localStorage.getItem('token')||'')},body:body?JSON.stringify(body):undefined}).then(function(r){return r.json();});}
function doAuth(){
 var body={name:document.getElementById('name').value,phone:fullPhone('cc','phone'),pin:document.getElementById('pin').value};
 api(curMode==='reg'?'/api/register':'/api/login',body).then(function(d){
  if(d.error){document.getElementById('authErr').textContent=d.error;return;}
  localStorage.setItem('token',d.token);showApp();refresh();
 });}
function fmt(n){return Number(n).toLocaleString('en-US');}
function showApp(){document.getElementById('auth').classList.add('hidden');document.getElementById('app').classList.remove('hidden');}
function refresh(){
 api('/api/me').then(function(d){
  if(d.error)return;
  document.getElementById('myName').textContent=d.user.name;
  document.getElementById('myPhone').textContent=d.user.phone;
  document.getElementById('balUsd').textContent='$'+fmt(d.user.usd);
  document.getElementById('balLbp').textContent=fmt(d.user.lbp)+' ل.ل.';
  var dot=document.getElementById('dot');
  if(d.unread>0){dot.textContent=d.unread;dot.classList.remove('hidden');
    if(navigator.vibrate)navigator.vibrate(200);
  }else dot.classList.add('hidden');
  document.getElementById('notifs').innerHTML=d.notifications.slice(0,5).map(function(n){
    return '<div class="item">🔔 <b>'+n.text+'</b> — '+n.detail+'<div class="small">'+new Date(n.at).toLocaleString()+'</div></div>';}).join('');
  document.getElementById('history').innerHTML=d.history.length?d.history.map(function(t){
    var mine=t.from===d.user.phone;
    return '<div class="item">'+(mine?'⬆️ أرسلت إلى '+t.toName:'⬇️ وصلك من '+t.fromName)+' — <b>'+fmt(t.amount)+' '+t.currency+'</b><div class="small">مرجع '+t.ref+' • '+new Date(t.at).toLocaleString()+'</div></div>';}).join(''):'<p class="small">لا عمليات بعد</p>';
 });}
function doSend(){
 document.getElementById('sendErr').textContent='';document.getElementById('sendOk').textContent='';
 api('/api/transfer',{to:fullPhone('cc2','toPhone'),amount:Number(document.getElementById('amount').value),currency:document.getElementById('cur').value}).then(function(d){
  if(d.error){document.getElementById('sendErr').textContent=d.error;return;}
  document.getElementById('sendOk').textContent='✅ تم الإرسال! رقم المرجع '+d.transfer.ref;
  refresh();
 });}
function logout(){localStorage.removeItem('token');location.reload();}
if(localStorage.getItem('token')){showApp();refresh();}
setInterval(function(){if(localStorage.getItem('token'))refresh();},5000);
if('serviceWorker' in navigator)navigator.serviceWorker.register('/sw.js');
</script>
</body>
</html>`;
