"""咔咔创客 · 阿飞本地演示引擎的作品模板（原创实现，纯 HTML/CSS/JS，可离线运行）。"""
from __future__ import annotations

CATCH = r'''<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>__TITLE__</title>
<style>
:root { --bg: __BG__; --glow: #ffd166; --pink: #ff7aa8; --mint: #72f1b8; }
* { box-sizing: border-box; }
html, body { margin: 0; height: 100%; overflow: hidden; font-family: "PingFang SC", "Microsoft YaHei", system-ui, sans-serif; }
body { background: radial-gradient(circle at 20% 15%, #3c2a8f 0%, transparent 45%), radial-gradient(circle at 85% 80%, #0f6f8f 0%, transparent 45%), var(--bg); color: #fff; display: grid; place-items: center; }
.stars { position: fixed; inset: 0; pointer-events: none; background-image: radial-gradient(2px 2px at 15% 25%, #fff, transparent), radial-gradient(1.5px 1.5px at 65% 12%, #fff8, transparent), radial-gradient(2px 2px at 40% 70%, #fff6, transparent), radial-gradient(1.5px 1.5px at 82% 48%, #fff7, transparent), radial-gradient(2px 2px at 28% 88%, #fff5, transparent); animation: twinkle 3s ease-in-out infinite alternate; }
@keyframes twinkle { from { opacity: .45; } to { opacity: 1; } }
.wrap { position: relative; width: min(94vw, 760px); padding: 18px 0; z-index: 1; }
.top { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 10px; }
.top h1 { margin: 0; font-size: clamp(20px, 3vw, 28px); letter-spacing: 1px; text-shadow: 0 0 18px #ffd16688; }
.badge { background: #ffffff1c; border: 1px solid #ffffff33; border-radius: 999px; padding: 7px 14px; font-weight: 700; font-size: 15px; backdrop-filter: blur(8px); }
.badge b { color: var(--glow); font-size: 19px; margin-left: 6px; }
.board { position: relative; width: 100%; aspect-ratio: 3 / 2; border-radius: 24px; overflow: hidden; background: linear-gradient(180deg, #ffffff12, #00000030); border: 2px solid #ffffff2b; box-shadow: 0 24px 60px #00000066, inset 0 0 50px #7c5cff22; cursor: none; touch-action: none; }
canvas { width: 100%; height: 100%; display: block; }
.overlay { position: absolute; inset: 0; display: grid; place-items: center; text-align: center; background: #090d2acc; backdrop-filter: blur(6px); padding: 20px; }
.overlay.hide { display: none; }
.overlay h2 { font-size: clamp(24px, 4vw, 36px); margin: 0 0 10px; color: var(--glow); text-shadow: 0 0 22px #ffd16688; }
.overlay p { margin: 0 0 18px; color: #d6dcff; font-size: 15px; line-height: 1.7; }
.btn { border: none; border-radius: 999px; padding: 12px 30px; font-size: 16px; font-weight: 800; color: #28124f; cursor: pointer; background: linear-gradient(135deg, #ffe29a, #ffb86b); box-shadow: 0 10px 24px #ffb86b55; transition: transform .16s; }
.btn:hover { transform: translateY(-2px) scale(1.04); }
.tips { text-align: center; color: #b9c4f5; font-size: 13px; margin-top: 10px; }
</style>
</head>
<body>
<div class="stars"></div>
<div class="wrap">
  <div class="top"><h1>✨ 接住小星星</h1><div class="badge">得分<b id="score">0</b></div><div class="badge">生命<b id="lives">❤❤❤</b></div></div>
  <div class="board" id="board">
    <canvas id="game" width="900" height="600"></canvas>
    <div class="overlay" id="overlay">
      <div><h2 id="ovTitle">准备好了吗？</h2><p id="ovText">移动鼠标或用 ← → 键移动小篮子<br>接住掉下来的星星，别让星星摔到地上哦！</p><button class="btn" id="startBtn">开始游戏</button></div>
    </div>
  </div>
  <div class="tips">💡 鼠标 / 手指拖动 · 键盘 ← → 也可以移动</div>
</div>
<script>
const cvs = document.getElementById('game'); const ctx = cvs.getContext('2d');
const W = 900, H = 600; const scoreEl = document.getElementById('score'); const livesEl = document.getElementById('lives');
const overlay = document.getElementById('overlay'); const ovTitle = document.getElementById('ovTitle'); const ovText = document.getElementById('ovText'); const startBtn = document.getElementById('startBtn');
let player = { x: W / 2, w: 130, h: 26 }; let stars = []; let particles = []; let score = 0, lives = 3, playing = false, last = 0, spawnTimer = 0, elapsed = 0;
const keys = {};
window.addEventListener('keydown', e => { keys[e.key] = true; if (['ArrowLeft', 'ArrowRight', ' '].includes(e.key)) e.preventDefault(); });
window.addEventListener('keyup', e => { keys[e.key] = false; });
const board = document.getElementById('board');
function movePlayer(clientX) { const rect = board.getBoundingClientRect(); const x = (clientX - rect.left) / rect.width * W; player.x = Math.max(player.w / 2, Math.min(W - player.w / 2, x)); }
board.addEventListener('pointermove', e => movePlayer(e.clientX));
board.addEventListener('pointerdown', e => movePlayer(e.clientX));
function reset() { score = 0; lives = 3; stars = []; particles = []; elapsed = 0; spawnTimer = 0; player.x = W / 2; scoreEl.textContent = '0'; livesEl.textContent = '❤❤❤'; }
function start() { reset(); playing = true; overlay.classList.add('hide'); last = performance.now(); requestAnimationFrame(loop); }
startBtn.addEventListener('click', start);
function spawnStar() { const special = Math.random() < 0.12; stars.push({ x: 50 + Math.random() * (W - 100), y: -30, r: special ? 26 : 20, vy: (special ? 120 : 95) + Math.random() * 55 + elapsed * 4, rot: Math.random() * 6, vr: (Math.random() - .5) * 2.4, special, color: special ? '#72f1b8' : (Math.random() < .5 ? '#ffd166' : '#ff8fb8') }); }
function drawStar(x, y, R, r, rot, color) { ctx.save(); ctx.translate(x, y); ctx.rotate(rot); ctx.beginPath(); for (let i = 0; i < 10; i++) { const rr = i % 2 === 0 ? R : r; const a = Math.PI / 5 * i - Math.PI / 2; ctx[i ? 'lineTo' : 'moveTo'](Math.cos(a) * rr, Math.sin(a) * rr); } ctx.closePath(); ctx.fillStyle = color; ctx.shadowColor = color; ctx.shadowBlur = 22; ctx.fill(); ctx.restore(); }
function burst(x, y, color, n = 18) { for (let i = 0; i < n; i++) { const a = Math.random() * Math.PI * 2, s = 60 + Math.random() * 220; particles.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s - 60, life: 1, color }); } }
function end(title, text, btn) { playing = false; ovTitle.textContent = title; ovText.innerHTML = text; startBtn.textContent = btn; overlay.classList.remove('hide'); }
function loop(now) { if (!playing) return; const dt = Math.min(0.05, (now - last) / 1000); last = now; elapsed += dt; spawnTimer -= dt; if (spawnTimer <= 0) { spawnStar(); spawnTimer = Math.max(0.24, 0.72 - elapsed * 0.014); }
  const speed = 560; if (keys.ArrowLeft || keys.a) player.x -= speed * dt; if (keys.ArrowRight || keys.d) player.x += speed * dt; player.x = Math.max(player.w / 2, Math.min(W - player.w / 2, player.x));
  ctx.clearRect(0, 0, W, H);
  const grd = ctx.createLinearGradient(0, H - 110, 0, H); grd.addColorStop(0, '#00000000'); grd.addColorStop(1, '#00000055'); ctx.fillStyle = grd; ctx.fillRect(0, H - 110, W, 110);
  // 小篮子
  const px = player.x - player.w / 2; ctx.save(); ctx.shadowColor = '#7c5cff'; ctx.shadowBlur = 22; ctx.fillStyle = '#ffe29a'; ctx.beginPath(); ctx.roundRect(px, H - 78, player.w, 22, 12); ctx.fill(); ctx.restore(); ctx.fillStyle = '#ffb86b'; ctx.beginPath(); ctx.roundRect(px + 8, H - 84, player.w - 16, 10, 6); ctx.fill();
  for (const s of stars) { s.y += s.vy * dt; s.rot += s.vr * dt; const caught = s.y + s.r * .7 >= H - 86 && s.y < H - 40 && Math.abs(s.x - player.x) < player.w / 2 + s.r * .55; if (caught) { s.dead = true; score += s.special ? 5 : 1; scoreEl.textContent = score; burst(s.x, H - 86, s.color, s.special ? 30 : 14); if (s.special) { lives = Math.min(5, lives + 1); livesEl.textContent = '❤'.repeat(lives); } } else if (s.y - s.r > H) { s.dead = true; if (s.special) continue; lives -= 1; livesEl.textContent = lives > 0 ? '❤'.repeat(lives) : '💔'; burst(s.x, H - 10, '#ff6b8b', 16); }
    if (!s.dead) drawStar(s.x, s.y, s.r, s.r * .46, s.rot, s.color); if (s.special && !s.dead) { ctx.fillStyle = '#72f1b8'; ctx.font = 'bold 13px sans-serif'; ctx.textAlign = 'center'; ctx.fillText('+❤', s.x, s.y - s.r - 8); } }
  stars = stars.filter(s => !s.dead);
  for (const p of particles) { p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 420 * dt; p.life -= dt * 1.8; ctx.globalAlpha = Math.max(0, p.life); ctx.fillStyle = p.color; ctx.beginPath(); ctx.arc(p.x, p.y, 3.6, 0, Math.PI * 2); ctx.fill(); } ctx.globalAlpha = 1; particles = particles.filter(p => p.life > 0);
  if (lives <= 0) { end('🌟 差一点点！', `这局你接住了 <b>${score}</b> 颗小星星！<br>再来一局，说不定能破纪录哦～`, '再玩一次'); return; }
  requestAnimationFrame(loop); }
ctx.fillStyle = '#fff'; ctx.font = 'bold 28px "PingFang SC", sans-serif'; ctx.textAlign = 'center'; ctx.fillText('点击「开始游戏」出发吧！', W / 2, H / 2);
</script>
</body>
</html>'''

PAINT = r'''<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>__TITLE__</title>
<style>
:root { --bg: __BG__; --glow: #7c5cff; }
* { box-sizing: border-box; }
html, body { margin: 0; min-height: 100%; font-family: "PingFang SC", "Microsoft YaHei", system-ui, sans-serif; }
body { background: radial-gradient(circle at 12% 8%, #ffe5f1 0, transparent 35%), radial-gradient(circle at 90% 90%, #dff4ff 0, transparent 38%), var(--bg); color: #2d2a54; display: flex; justify-content: center; padding: 22px 14px 30px; min-height: 100vh; }
.shell { width: min(100%, 960px); }
header { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 12px; }
h1 { margin: 0; font-size: clamp(21px, 3.5vw, 30px); letter-spacing: 1px; }
h1 span { color: var(--glow); }
.bar { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; background: #ffffffc9; border: 1px solid #fff; border-radius: 18px; padding: 12px 14px; box-shadow: 0 10px 30px #4b3bb31f; margin-bottom: 12px; }
.colors { display: flex; gap: 8px; flex-wrap: wrap; }
.swatch { width: 30px; height: 30px; border-radius: 50%; border: 3px solid #fff; box-shadow: 0 2px 8px #0002; cursor: pointer; padding: 0; transition: transform .12s; }
.swatch:hover { transform: scale(1.12); }
.swatch.active { outline: 3px solid var(--glow); outline-offset: 2px; transform: scale(1.1); }
label { font-size: 13px; font-weight: 700; color: #625b8a; display: flex; align-items: center; gap: 6px; }
input[type=range] { accent-color: var(--glow); width: 110px; }
.btn { border: 0; border-radius: 12px; padding: 9px 15px; font-size: 13.5px; font-weight: 700; cursor: pointer; background: #ede9ff; color: #4b3bb3; transition: transform .12s, box-shadow .12s; }
.btn:hover { transform: translateY(-1px); box-shadow: 0 6px 14px #7c5cff33; }
.btn.primary { background: linear-gradient(135deg, #7c5cff, #a78bfa); color: #fff; }
.btn.on { background: #ffe1e9; color: #c2255c; }
.board { background: #fff; border-radius: 22px; padding: 10px; box-shadow: 0 20px 50px #4b3bb32a; border: 1px solid #ffffff; }
canvas { display: block; width: 100%; height: auto; aspect-ratio: 3 / 2; border-radius: 14px; cursor: crosshair; touch-action: none; background: #fff; background-image: linear-gradient(#f1efff 1px, transparent 1px), linear-gradient(90deg, #f1efff 1px, transparent 1px); background-size: 24px 24px; }
.hint { text-align: center; color: #746c9e; font-size: 13px; margin-top: 10px; }
</style>
</head>
<body>
<div class="shell">
  <header><h1>🎨 <span>小画家</span> · 像素画板</h1><div class="badge" style="font-size:13px;color:#746c9e">随便涂涂画画，灵感没有对错 ✨</div></header>
  <div class="bar">
    <div class="colors" id="colors"></div>
    <label>笔刷 <input type="range" id="size" min="2" max="46" value="12"><span id="sizeVal">12</span></label>
    <button class="btn" id="eraser">🧽 橡皮</button>
    <button class="btn" id="clear">🧹 清空</button>
    <button class="btn primary" id="save">💾 保存图片</button>
  </div>
  <div class="board"><canvas id="pad" width="900" height="600"></canvas></div>
  <div class="hint">💡 按住鼠标或手指拖动就能画，颜色和粗细都可以换～</div>
</div>
<script>
const cvs = document.getElementById('pad'); const ctx = cvs.getContext('2d'); const palette = ['#ff6b9d', '#ffb703', '#06d6a0', '#4cc9f0', '#7c5cff', '#f72585', '#ff8a4c', '#2b2d42', '#8d99ae', '#ffffff'];
const colorsEl = document.getElementById('colors'); let color = palette[4]; let size = 12; let erasing = false; let drawing = false; let lastPt = null;
palette.forEach((c, i) => { const b = document.createElement('button'); b.className = 'swatch' + (i === 4 ? ' active' : ''); b.style.background = c; b.title = c === '#ffffff' ? '白色' : c; b.addEventListener('click', () => { color = c; erasing = false; document.getElementById('eraser').classList.remove('on'); document.querySelectorAll('.swatch').forEach(s => s.classList.remove('active')); b.classList.add('active'); }); colorsEl.appendChild(b); });
ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cvs.width, cvs.height);
const sizeEl = document.getElementById('size'); sizeEl.addEventListener('input', () => { size = Number(sizeEl.value); document.getElementById('sizeVal').textContent = size; });
document.getElementById('eraser').addEventListener('click', e => { erasing = !erasing; e.currentTarget.classList.toggle('on', erasing); });
document.getElementById('clear').addEventListener('click', () => { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cvs.width, cvs.height); });
document.getElementById('save').addEventListener('click', () => { const a = document.createElement('a'); a.download = '我的画作.png'; a.href = cvs.toDataURL('image/png'); a.click(); });
function pos(e) { const r = cvs.getBoundingClientRect(); return { x: (e.clientX - r.left) / r.width * cvs.width, y: (e.clientY - r.top) / r.height * cvs.height }; }
function stroke(a, b) { ctx.strokeStyle = erasing ? '#ffffff' : color; ctx.lineWidth = erasing ? Math.max(size * 2.2, 26) : size; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); }
cvs.addEventListener('pointerdown', e => { drawing = true; cvs.setPointerCapture(e.pointerId); lastPt = pos(e); stroke(lastPt, lastPt); });
cvs.addEventListener('pointermove', e => { if (!drawing) return; const p = pos(e); stroke(lastPt, p); lastPt = p; });
for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) cvs.addEventListener(ev, () => { drawing = false; lastPt = null; });
</script>
</body>
</html>'''

FIREWORKS = r'''<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>__TITLE__</title>
<style>
:root { --bg: __BG__; --glow: #ff7ad9; }
* { box-sizing: border-box; }
html, body { margin: 0; height: 100%; overflow: hidden; font-family: "PingFang SC", "Microsoft YaHei", system-ui, sans-serif; }
body { background: radial-gradient(circle at 50% 110%, #1a1250 0%, transparent 55%), var(--bg); color: #fff; }
canvas { display: block; width: 100vw; height: 100vh; cursor: pointer; }
.title { position: fixed; top: 22px; left: 0; right: 0; text-align: center; pointer-events: none; }
.title h1 { margin: 0; font-size: clamp(22px, 4vw, 36px); letter-spacing: 3px; background: linear-gradient(90deg, #ffe29a, #ff8fd8, #8ec5ff); -webkit-background-clip: text; background-clip: text; color: transparent; filter: drop-shadow(0 0 16px #ff8fd866); }
.title p { margin: 8px 0 0; color: #ffffff99; font-size: 13px; letter-spacing: 1px; }
.footer { position: fixed; bottom: 22px; left: 0; right: 0; text-align: center; color: #ffffffaa; font-size: 13px; pointer-events: none; }
</style>
</head>
<body>
<canvas id="sky"></canvas>
<div class="title"><h1>🎆 烟花许愿夜</h1><p>点一点天空，放一朵只属于你的烟花</p></div>
<div class="footer">✨ 每朵烟花都不一样，就像你的每一个点子</div>
<script>
const cvs = document.getElementById('sky'); const ctx = cvs.getContext('2d');
let W = 0, H = 0, dpr = Math.min(2, window.devicePixelRatio || 1);
function resize() { W = innerWidth; H = innerHeight; cvs.width = W * dpr; cvs.height = H * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0); }
resize(); addEventListener('resize', resize);
const palette = ['#ffd166', '#ff6b9d', '#72f1b8', '#7cc6ff', '#c39bff', '#ff9f68', '#ffffff'];
let rockets = [], sparks = [], trails = [], autoTimer = 0.4, t = 0;
function makeRocket(x, targetY, hue) { const colors = [palette[Math.floor(Math.random() * palette.length)], palette[Math.floor(Math.random() * palette.length)], hue || palette[Math.floor(Math.random() * palette.length)]]; rockets.push({ x, y: H + 10, vx: (Math.random() - .5) * 55, vy: -(Math.sqrt(Math.max(160, (H - targetY) * 2 * 320))), targetY, colors, trail: [] }); }
function explode(r) { const n = 90 + Math.floor(Math.random() * 40); for (let i = 0; i < n; i++) { const a = Math.random() * Math.PI * 2; const speed = Math.pow(Math.random(), .6) * 250 + 30; sparks.push({ x: r.x, y: r.y, vx: Math.cos(a) * speed, vy: Math.sin(a) * speed, life: 1, decay: .45 + Math.random() * .45, size: 1.4 + Math.random() * 2.4, color: r.colors[Math.floor(Math.random() * r.colors.length)] }); } for (let i = 0; i < 14; i++) sparks.push({ x: r.x, y: r.y, vx: (Math.random() - .5) * 90, vy: (Math.random() - .5) * 90, life: 1, decay: .8, size: 3, color: '#ffffff' }); }
function launch(clientX, clientY) { makeRocket(clientX ?? W * (.18 + Math.random() * .64), clientY ?? H * (.16 + Math.random() * .3)); }
addEventListener('pointerdown', e => { if (e.target === cvs) launch(e.clientX, e.clientY); });
let last = performance.now();
function loop(now) { const dt = Math.min(.04, (now - last) / 1000); last = now; t += dt; ctx.fillStyle = 'rgba(5, 7, 28, 0.19)'; ctx.fillRect(0, 0, W, H); ctx.globalCompositeOperation = 'lighter';
  autoTimer -= dt; if (autoTimer <= 0) { launch(); autoTimer = .55 + Math.random() * .8; }
  for (const r of rockets) { r.x += r.vx * dt; r.y += r.vy * dt; r.vy += 290 * dt; r.trail.push({ x: r.x, y: r.y }); if (r.trail.length > 12) r.trail.shift(); ctx.beginPath(); ctx.moveTo(r.trail[0].x, r.trail[0].y); for (const p of r.trail) ctx.lineTo(p.x, p.y); ctx.lineTo(r.x, r.y); ctx.strokeStyle = r.colors[0]; ctx.lineWidth = 2.6; ctx.shadowBlur = 16; ctx.shadowColor = r.colors[0]; ctx.stroke(); ctx.shadowBlur = 0; if (r.vy >= -20 || r.y <= r.targetY) { r.dead = true; explode(r); } }
  rockets = rockets.filter(r => !r.dead);
  for (const s of sparks) { s.vx *= (1 - 1.1 * dt); s.vy = s.vy * (1 - 1.1 * dt) + 75 * dt; s.x += s.vx * dt; s.y += s.vy * dt; s.life -= s.decay * dt; ctx.globalAlpha = Math.max(0, s.life); ctx.fillStyle = s.color; ctx.shadowBlur = 12; ctx.shadowColor = s.color; ctx.beginPath(); ctx.arc(s.x, s.y, s.size * (.35 + s.life * .65), 0, Math.PI * 2); ctx.fill(); }
  ctx.globalAlpha = 1; ctx.shadowBlur = 0; ctx.globalCompositeOperation = 'source-over'; sparks = sparks.filter(s => s.life > 0); requestAnimationFrame(loop); }
launch(); requestAnimationFrame(loop);
</script>
</body>
</html>'''

SNAKE = r'''<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>__TITLE__</title>
<style>
:root { --bg: __bg__; --bg: __BG__; --glow: #72f1b8; }
* { box-sizing: border-box; }
html, body { margin: 0; min-height: 100vh; font-family: "PingFang SC", "Microsoft YaHei", system-ui, sans-serif; color: #fff; }
body { background: radial-gradient(circle at 80% 10%, #184e5a 0, transparent 45%), radial-gradient(circle at 10% 90%, #2b1c63 0, transparent 45%), var(--bg); display: flex; justify-content: center; align-items: center; padding: 20px; }
.shell { width: min(100%, 540px); text-align: center; }
h1 { margin: 0 0 4px; font-size: clamp(22px, 4vw, 30px); letter-spacing: 1px; }
h1 span { color: var(--glow); }
.sub { color: #b9c9e6; font-size: 13px; margin-bottom: 14px; }
.hud { display: flex; justify-content: space-between; gap: 10px; margin-bottom: 10px; }
.pill { flex: 1; background: #ffffff12; border: 1px solid #ffffff26; border-radius: 14px; padding: 9px 12px; font-weight: 700; font-size: 14px; backdrop-filter: blur(8px); }
.pill b { color: var(--glow); font-size: 19px; margin-left: 6px; font-variant-numeric: tabular-nums; }
.stage { position: relative; border-radius: 22px; overflow: hidden; border: 2px solid #ffffff2b; box-shadow: 0 24px 60px #0008; background: #081226; }
canvas { width: 100%; height: auto; aspect-ratio: 1; display: block; touch-action: none; }
.mask { position: absolute; inset: 0; background: #071021cc; backdrop-filter: blur(5px); display: grid; place-items: center; padding: 22px; text-align: center; }
.mask.hide { display: none; }
.mask h2 { margin: 0 0 8px; color: var(--glow); font-size: clamp(22px, 4vw, 32px); text-shadow: 0 0 18px #72f1b877; }
.mask p { margin: 0 0 16px; color: #cfd8f1; line-height: 1.75; font-size: 14.5px; }
.btn { border: 0; border-radius: 999px; padding: 12px 30px; font-size: 16px; font-weight: 800; cursor: pointer; color: #06281d; background: linear-gradient(135deg, #b8ffdc, #5ce6a8); box-shadow: 0 10px 24px #5ce6a855; transition: transform .15s; }
.btn:hover { transform: translateY(-2px) scale(1.03); }
.pad { display: grid; grid-template-columns: repeat(3, 58px); grid-template-rows: repeat(2, 50px); gap: 8px; justify-content: center; margin-top: 14px; }
.pad button { border: 1px solid #ffffff2b; background: #ffffff14; color: #fff; border-radius: 13px; font-size: 20px; cursor: pointer; touch-action: manipulation; user-select: none; }
.pad button:active { background: #ffffff33; transform: scale(.95); }
.pad .up { grid-column: 2; } .pad .left { grid-column: 1; grid-row: 2; } .pad .down { grid-column: 2; grid-row: 2; } .pad .right { grid-column: 3; grid-row: 2; }
.foot { color: #92a3c8; font-size: 12.5px; margin-top: 10px; }
@media (hover: hover) and (pointer: fine) { .pad { opacity: .55; } }
</style>
</head>
<body>
<div class="shell">
  <h1>🐍 <span>贪吃蛇</span>大冒险</h1>
  <div class="sub">吃一颗小苹果，长长一小节～</div>
  <div class="hud"><div class="pill">得分<b id="score">0</b></div><div class="pill">最高分<b id="best">0</b></div><div class="pill">速度<b id="speed">1</b></div></div>
  <div class="stage"><canvas id="game" width="600" height="600"></canvas>
    <div class="mask" id="mask"><div><h2 id="mTitle">小蛇准备好啦！</h2><p id="mText">用方向键或 WASD 控制小蛇<br>吃掉红苹果变长，别撞到墙和自己哦～</p><button class="btn" id="startBtn">开始冒险</button></div></div>
  </div>
  <div class="pad"><button class="up" data-dir="up">▲</button><button class="left" data-dir="left">◀</button><button class="down" data-dir="down">▼</button><button class="right" data-dir="right">▶</button></div>
  <div class="foot">⌨️ 方向键 / WASD 也可以控制</div>
</div>
<script>
const cvs = document.getElementById('game'); const ctx = cvs.getContext('2d'); const GRID = 20, CELL = 600 / GRID;
let snake, dir, nextDir, food, score, best, playing = false, timer = 0, speedLevel = 1, stepMs = 170, acc = 0, last = 0, particles = [];
const scoreEl = document.getElementById('score'), bestEl = document.getElementById('best'), speedEl = document.getElementById('speed'), mask = document.getElementById('mask'), mTitle = document.getElementById('mTitle'), mText = document.getElementById('mText'), startBtn = document.getElementById('startBtn');
try { best = Number(localStorage.getItem('kaka_snake_best') || 0); } catch { best = 0; } bestEl.textContent = best;
const dirs = { up: { x: 0, y: -1 }, down: { x: 0, y: 1 }, left: { x: -1, y: 0 }, right: { x: 1, y: 0 } };
function placeFood() { let p; do { p = { x: Math.floor(Math.random() * GRID), y: Math.floor(Math.random() * GRID) }; } while (snake.some(s => s.x === p.x && s.y === p.y)); food = p; }
function reset() { snake = [{ x: 9, y: 10 }, { x: 8, y: 10 }, { x: 7, y: 10 }]; dir = dirs.right; nextDir = dirs.right; score = 0; speedLevel = 1; stepMs = 170; acc = 0; particles = []; scoreEl.textContent = '0'; speedEl.textContent = '1'; placeFood(); }
function setDir(name) { const nd = dirs[name]; if (!nd || !playing) return; if (nd.x === -dir.x && nd.y === -dir.y) return; if (nd.x === dir.x && nd.y === dir.y) return; nextDir = nd; }
window.addEventListener('keydown', e => { const map = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', w: 'up', s: 'down', a: 'left', d: 'right', W: 'up', S: 'down', A: 'left', D: 'right' }; if (map[e.key]) { e.preventDefault(); setDir(map[e.key]); } });
document.querySelectorAll('.pad button').forEach(b => b.addEventListener('pointerdown', e => { e.preventDefault(); setDir(b.dataset.dir); }));
startBtn.addEventListener('click', start);
function start() { reset(); playing = true; mask.classList.add('hide'); last = performance.now(); requestAnimationFrame(loop); }
function gameOver() { playing = false; if (score > best) { best = score; bestEl.textContent = best; try { localStorage.setItem('kaka_snake_best', String(best)); } catch {} } mTitle.textContent = '🌱 哎呀，撞到啦！'; mText.innerHTML = `这一局你吃到了 <b style="color:#72f1b8">${score}</b> 颗苹果，得分 <b style="color:#72f1b8">${score * 10}</b>！<br>没关系，再来一次一定更厉害～`; startBtn.textContent = '再试一次'; mask.classList.remove('hide'); }
function step() { dir = nextDir; const head = { x: snake[0].x + dir.x, y: snake[0].y + dir.y }; if (head.x < 0 || head.x >= GRID || head.y < 0 || head.y >= GRID || snake.some((s, i) => i < snake.length - 1 && s.x === head.x && s.y === head.y)) { gameOver(); return; } const ate = head.x === food.x && head.y === food.y; snake.unshift(head); if (ate) { score += 1; scoreEl.textContent = score; burst(food.x, food.y); speedLevel = 1 + Math.floor(score / 4); stepMs = Math.max(70, 170 - (speedLevel - 1) * 14); speedEl.textContent = speedLevel; placeFood(); } else snake.pop(); }
function burst(gx, gy) { for (let i = 0; i < 14; i++) { const a = Math.random() * Math.PI * 2, s = 40 + Math.random() * 130; particles.push({ x: gx * CELL + CELL / 2, y: gy * CELL + CELL / 2, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: 1, color: Math.random() < .5 ? '#ff6b6b' : '#ffd166' }); } }
function draw(now) { const time = now / 1000; ctx.fillStyle = '#0a1730'; ctx.fillRect(0, 0, 600, 600); for (let y = 0; y < GRID; y++) for (let x = 0; x < GRID; x++) { if ((x + y) % 2 === 0) { ctx.fillStyle = '#0f204060'; ctx.fillRect(x * CELL, y * CELL, CELL, CELL); } }
  // 苹果
  ctx.save(); const pulse = 1 + Math.sin(time * 6) * 0.06; ctx.translate(food.x * CELL + CELL / 2, food.y * CELL + CELL / 2); ctx.scale(pulse, pulse); ctx.shadowColor = '#ff5a6e'; ctx.shadowBlur = 16; ctx.fillStyle = '#ff5a6e'; ctx.beginPath(); ctx.arc(0, 1, CELL * .33, 0, Math.PI * 2); ctx.fill(); ctx.shadowBlur = 0; ctx.strokeStyle = '#8de08b'; ctx.lineWidth = 2.4; ctx.beginPath(); ctx.moveTo(0, -CELL * .28); ctx.quadraticCurveTo(3, -CELL * .62, 8, -CELL * .55); ctx.stroke(); ctx.fillStyle = '#72f1b8'; ctx.beginPath(); ctx.ellipse(8, -CELL * .55, 5, 2.6, -0.5, 0, Math.PI * 2); ctx.fill(); ctx.restore();
  // 小蛇
  snake.forEach((s, i) => { const pad = i === 0 ? 1.6 : 2.4; const r = (CELL - pad * 2) * (i === 0 ? .46 : .36); const cx = s.x * CELL + CELL / 2, cy = s.y * CELL + CELL / 2; const ratio = i / Math.max(1, snake.length - 1); const g = Math.round(241 - ratio * 80), b = Math.round(180 - ratio * 30); ctx.fillStyle = i === 0 ? '#c9ffe6' : `rgb(${Math.round(114 - ratio * 30)}, ${g}, ${b})`; ctx.shadowColor = '#5ce6a8'; ctx.shadowBlur = i === 0 ? 16 : 7; ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill(); ctx.shadowBlur = 0;
    if (i === 0) { ctx.fillStyle = '#06281d'; const ox = dir.x * 3, oy = dir.y * 3; ctx.beginPath(); ctx.arc(cx - 3.6 + ox, cy - 2 + oy, 2.2, 0, Math.PI * 2); ctx.arc(cx + 3.6 + ox, cy - 2 + oy, 2.2, 0, Math.PI * 2); ctx.fill(); ctx.fillStyle = '#ff7aa8'; ctx.beginPath(); ctx.arc(cx - 7, cy + 3, 2.1, 0, Math.PI * 2); ctx.arc(cx + 7, cy + 3, 2.1, 0, Math.PI * 2); ctx.fill(); } });
  for (const p of particles) { ctx.globalAlpha = Math.max(0, p.life); ctx.fillStyle = p.color; ctx.beginPath(); ctx.arc(p.x, p.y, 3, 0, Math.PI * 2); ctx.fill(); } ctx.globalAlpha = 1; particles = particles.filter(p => p.life > 0); }
function loop(now) { if (!playing) { draw(now); return; } const dt = Math.min(80, now - last); last = now; acc += dt; if (acc >= stepMs) { acc = acc % stepMs; step(); if (!playing) return; } for (const p of particles) { p.x += p.vx * dt / 1000; p.y += p.vy * dt / 1000; p.vy += 180 * dt / 1000; p.life -= dt / 500; } draw(now); requestAnimationFrame(loop); }
reset(); draw(performance.now());
</script>
</body>
</html>'''

HOME = r'''<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>__TITLE__</title>
<style>
:root { --bg: __BG__; --glow: #ffd166; }
* { box-sizing: border-box; }
html, body { margin: 0; min-height: 100vh; font-family: "PingFang SC", "Microsoft YaHei", system-ui, sans-serif; overflow-x: hidden; }
body { background: var(--bg); color: #fff; display: flex; align-items: center; justify-content: center; padding: 26px 16px; }
.blob { position: fixed; border-radius: 50%; filter: blur(70px); opacity: .55; pointer-events: none; animation: float 9s ease-in-out infinite alternate; }
.b1 { width: 320px; height: 320px; background: #ff6bcb; top: -80px; left: -60px; }
.b2 { width: 360px; height: 360px; background: #4cc9f0; bottom: -100px; right: -80px; animation-delay: -3s; }
.b3 { width: 240px; height: 240px; background: #ffe29a; top: 35%; left: 58%; animation-delay: -6s; opacity: .35; }
@keyframes float { from { transform: translate(0, 0) scale(1); } to { transform: translate(26px, -22px) scale(1.1); } }
.card { position: relative; width: min(100%, 720px); background: #ffffff16; border: 1px solid #ffffff3d; border-radius: 30px; padding: clamp(24px, 5vw, 46px); backdrop-filter: blur(18px); box-shadow: 0 30px 70px #00000040; text-align: center; z-index: 1; }
.eyebrow { display: inline-block; padding: 6px 14px; border-radius: 999px; background: #ffffff22; font-size: 12.5px; letter-spacing: 2px; color: #fff3c4; }
h1 { margin: 16px 0 10px; font-size: clamp(28px, 5.6vw, 48px); line-height: 1.25; letter-spacing: 1px; text-shadow: 0 4px 24px #0005; }
.desc { color: #ffffffd9; line-height: 1.8; font-size: clamp(14px, 2vw, 16px); margin: 0 auto; max-width: 540px; }
.actions { margin-top: 26px; display: flex; justify-content: center; gap: 12px; flex-wrap: wrap; }
.btn { border: 0; border-radius: 999px; padding: 13px 28px; font-size: 15px; font-weight: 800; cursor: pointer; transition: transform .16s, box-shadow .16s; }
.btn.primary { color: #3c246b; background: linear-gradient(135deg, #ffe29a, #ffb86b); box-shadow: 0 12px 26px #ffb86b55; }
.btn.ghost { color: #fff; background: #ffffff20; border: 1px solid #ffffff40; }
.btn:hover { transform: translateY(-2px) scale(1.03); }
.tip { margin-top: 22px; font-size: 14px; min-height: 22px; color: #fff3c4; font-weight: 700; }
.features { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin-top: 28px; text-align: left; }
.feat { background: #ffffff14; border: 1px solid #ffffff26; border-radius: 18px; padding: 15px; }
.feat .ico { font-size: 22px; } .feat b { display: block; margin: 8px 0 4px; font-size: 14.5px; } .feat span { color: #ffffffb3; font-size: 12.5px; line-height: 1.6; }
canvas { position: fixed; inset: 0; pointer-events: none; z-index: 5; }
@media (max-width: 560px) { .features { grid-template-columns: 1fr; } }
</style>
</head>
<body>
<div class="blob b1"></div><div class="blob b2"></div><div class="blob b3"></div>
<div class="card">
  <div class="eyebrow">KAKA MAKER · 我的创意小站</div>
  <h1>__TITLE__</h1>
  <p class="desc">这是我从一个小小的点子开始做的第一页。写一行代码，点一下按钮，看看世界会变成什么样子 ✨</p>
  <div class="actions"><button class="btn primary" id="magic">点我试试看 ✨</button><button class="btn ghost" id="idea">给我一个灵感 🎲</button></div>
  <div class="tip" id="tip">准备好啦，点点看会发生什么～</div>
  <div class="features">
    <div class="feat"><div class="ico">💡</div><b>奇思妙想</b><span>把脑子里有趣的点子写下来，它就会慢慢长大。</span></div>
    <div class="feat"><div class="ico">🛠️</div><b>动手试试</b><span>不怕出错，每一次修改都会让作品更厉害。</span></div>
    <div class="feat"><div class="ico">🚀</div><b>继续创作</b><span>告诉阿飞你想改什么，我们一小步一小步来。</span></div>
  </div>
</div>
<canvas id="fx"></canvas>
<script>
const cvs = document.getElementById('fx'); const ctx = cvs.getContext('2d'); let W = 0, H = 0; function resize() { W = cvs.width = innerWidth; H = cvs.height = innerHeight; } resize(); addEventListener('resize', resize);
let bits = [];
function boom() { const cx = W * (.3 + Math.random() * .4), cy = H * (.25 + Math.random() * .3); const colors = ['#ffe29a', '#ff8fd8', '#8ec5ff', '#72f1b8', '#ffffff']; for (let i = 0; i < 70; i++) { const a = Math.random() * Math.PI * 2, s = 2 + Math.random() * 8; bits.push({ x: cx, y: cy, vx: Math.cos(a) * s, vy: Math.sin(a) * s - 2, life: 1, size: 3 + Math.random() * 6, color: colors[Math.floor(Math.random() * colors.length)], rot: Math.random() * 6, vr: (Math.random() - .5) * .3 }); } }
function loop() { ctx.clearRect(0, 0, W, H); for (const b of bits) { b.x += b.vx; b.y += b.vy; b.vy += .12; b.vx *= .985; b.rot += b.vr; b.life -= .012; ctx.save(); ctx.translate(b.x, b.y); ctx.rotate(b.rot); ctx.globalAlpha = Math.max(0, b.life); ctx.fillStyle = b.color; ctx.fillRect(-b.size / 2, -b.size / 2, b.size, b.size * .6); ctx.restore(); } bits = bits.filter(b => b.life > 0); requestAnimationFrame(loop); } loop();
const tips = ['你看，颜色和光都在为你鼓掌 🎉', '每一个小创意都值得被认真对待 🌟', '试试把这个页面改成你最喜欢的颜色吧 🎨', '要不要再加一个小游戏？告诉阿飞就行 🎮', '这是你的作品，它可以让别人也玩得开心 😄'];
let idx = 0;
document.getElementById('magic').addEventListener('click', () => { boom(); boom(); const t = document.getElementById('tip'); t.textContent = tips[idx % tips.length]; idx++; });
document.getElementById('idea').addEventListener('click', () => { boom(); document.getElementById('tip').textContent = '灵感来啦：做一个能接住星星的小游戏怎么样？✨'; });
</script>
</body>
</html>'''


def html_escape(text: str) -> str:
    return (text.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;').replace('"', '&quot;'))


def render(template: str, title: str, bg: str) -> str:
    return template.replace('__TITLE__', html_escape(title)).replace('__BG__', bg).replace('__bg__', bg)
