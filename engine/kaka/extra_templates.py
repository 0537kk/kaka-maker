"""咔咔创客原创补充模板：雪花与彩色小猫（纯离线 HTML，无外部资源）。"""

SNOW = r'''<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>__TITLE__</title>
<style>
*{box-sizing:border-box}html,body{margin:0;height:100%;overflow:hidden}body{font-family:"PingFang SC","Microsoft YaHei",system-ui,sans-serif;background:radial-gradient(1200px 700px at 70% -10%,#314b8f 0%,transparent 60%),linear-gradient(160deg,__BG__,#0b1530 75%);color:#f4f8ff}
#snow{position:fixed;inset:0;width:100%;height:100%;display:block;cursor:pointer}
.stage{position:relative;z-index:2;height:100%;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;padding:24px 24px 44px;pointer-events:none}
.badge{font-size:12px;letter-spacing:3px;padding:7px 14px;border-radius:999px;background:rgba(255,255,255,.1);border:1px solid rgba(255,255,255,.18);color:#cfe4ff}
h1{margin:14px 0 8px;font-size:clamp(28px,4vw,48px);letter-spacing:2px;text-shadow:0 8px 30px rgba(70,150,255,.5)}
.sub{color:#c7d8f6;font-size:15px;margin:0 0 18px}
.dock{display:flex;gap:10px;flex-wrap:wrap;justify-content:center;pointer-events:auto}
button{appearance:none;border:1px solid rgba(255,255,255,.22);background:rgba(255,255,255,.12);color:white;border-radius:999px;padding:11px 20px;font-size:14px;cursor:pointer;backdrop-filter:blur(10px);transition:.2s}
button:hover{background:rgba(255,255,255,.22);transform:translateY(-2px)}
button.primary{background:linear-gradient(135deg,#59a8ff,#8cd6ff);color:#0b1e3a;border:0;font-weight:700}
.hint{margin-top:14px;font-size:13px;color:#a9c2e9}
</style></head><body>
<canvas id="snow"></canvas>
<div class="stage"><span class="badge">KAKA · WINTER LIGHTS</span><h1>__TITLE__</h1><p class="sub">点一下天空，会吹来一阵风；雪花也会跟着你的鼠标跳舞。</p>
<div class="dock"><button class="primary" id="gust">吹一阵风 ❄️</button><button id="color">换一种雪花颜色 🎨</button><button id="more">下一场大雪 ⬇</button></div><div class="hint" id="hint">正在下雪 · 已收集 0 朵雪花</div></div>
<script>
const cv=document.getElementById('snow'),ctx=cv.getContext('2d');let W,H,flakes=[],wind=.15,mouse={x:-999,y:-999},caught=0,colors=['#ffffff','#bfe4ff','#ffe7f3','#d8fff1'],ci=0,density=90;
function resize(){W=cv.width=Math.floor(innerWidth*devicePixelRatio);H=cv.height=Math.floor(innerHeight*devicePixelRatio);ctx.setTransform(devicePixelRatio,0,0,devicePixelRatio,0,0)}
function make(x,y){return{x:x??Math.random()*innerWidth,y:y??-10-Math.random()*innerHeight*.5,r:1.5+Math.random()*4,vy:.5+Math.random()*1.3,vx:-.3+Math.random()*.6,a:.35+Math.random()*.65,ph:Math.random()*6.28,spin:(Math.random()-.5)*.025}}
const ct=ctx;function fill(s,big){ct.save();ct.translate(s.x,s.y);ct.rotate(s.spin);ct.strokeStyle=s.color||'#fff';ct.globalAlpha=s.a;ct.lineWidth=big?1.6:.9;for(let i=0;i<6;i++){ct.rotate(Math.PI/3);ct.beginPath();ct.moveTo(0,0);ct.lineTo(0,-s.r*1.8);ct.moveTo(0,-s.r);ct.lineTo(-s.r*.45,-s.r*1.35);ct.moveTo(0,-s.r);ct.lineTo(s.r*.45,-s.r*1.35);ct.stroke()}ct.restore()}
function tick(t){ctx.clearRect(0,0,innerWidth,innerHeight);for(const s of flakes){s.ph+=.012;s.x+=(s.vx+wind+Math.sin(s.ph)*.25)*1.1;s.y+=s.vy;s.spin+=.006;if(!s.color)s.color='#fff';const dx=s.x-mouse.x,dy=s.y-mouse.y,d=Math.hypot(dx,dy)||1;if(d<110){s.x+=dx/d*1.6;s.y+=dy/d*.7}if(s.x>innerWidth+20){s.x=-10;caught++}if(s.x<-20){s.x=innerWidth+10}if(s.y>innerHeight+12){Object.assign(s,make(s.x,-12))}fill(s,s.r>3.3)}requestAnimationFrame(tick)}
cv.addEventListener('pointermove',e=>{mouse.x=e.clientX;mouse.y=e.clientY});cv.addEventListener('pointerleave',()=>{mouse.x=mouse.y=-999});
cv.addEventListener('pointerdown',e=>{for(let i=0;i<18;i++){const s=make(e.clientX+(Math.random()-.5)*38,e.clientY+(Math.random()-.5)*38);s.vy=1+Math.random()*2;flakes.push(s)}document.getElementById('hint').textContent='雪花被你捧起来啦 ✨'});
document.getElementById('gust').onclick=()=>{wind=(Math.random()>.5?1:-1)*(.8+Math.random()*1.2);setTimeout(()=>wind=.15,1400);document.getElementById('hint').textContent='呼——风来啦，雪花转起了圈 🌬️'};
document.getElementById('color').onclick=()=>{ci=(ci+1)%colors.length;for(const s of flakes)s.color=colors[ci];document.getElementById('hint').textContent='换好啦！你最喜欢哪一种颜色的雪？'};
document.getElementById('more').onclick=()=>{for(let i=0;i<30;i++)flakes.push(make(Math.random()*innerWidth,Math.random()*innerHeight*.5));document.getElementById('hint').textContent='又下大了一点，像一场甜甜的雪 ❄️'};
addEventListener('resize',resize);resize();for(let i=0;i<density;i++)flakes.push(make());requestAnimationFrame(tick);
</script></body></html>'''

CAT = r'''<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>__TITLE__</title>
<style>
*{box-sizing:border-box}html,body{margin:0;height:100%;overflow:hidden}body{font-family:"PingFang SC","Microsoft YaHei",system-ui,sans-serif;background:radial-gradient(900px 600px at 20% 0%,#ffe6b8 0%,transparent 62%),radial-gradient(900px 700px at 100% 100%,#ffc6e5 0%,transparent 62%),__BG__;color:#3d2a46}
.wrap{height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:18px;text-align:center}
.kicker{font-size:12px;font-weight:700;letter-spacing:4px;color:#8f5a93;margin-bottom:4px}
h1{font-size:clamp(26px,4.5vw,46px);margin:4px 0 6px;letter-spacing:1px}
.lead{color:#7c6285;margin:0 0 10px;font-size:15px}
canvas{width:min(82vw,620px);height:min(54vh,410px);cursor:pointer;filter:drop-shadow(0 24px 26px rgba(125,70,120,.22))}
.dock{display:flex;gap:10px;flex-wrap:wrap;justify-content:center;margin-top:6px}
button{border:0;border-radius:999px;padding:11px 20px;font-size:14px;cursor:pointer;background:#fff;color:#6b3d77;box-shadow:0 6px 18px rgba(120,70,130,.16);transition:.2s}
button:hover{transform:translateY(-2px)}button.primary{background:linear-gradient(135deg,#ff8dbb,#ffbe6b);color:#4a1734;font-weight:700}
.tip{margin-top:12px;min-height:20px;color:#8c6b98;font-size:13px}
</style></head><body><div class="wrap"><div class="kicker">KAKA · COLOR CAT</div><h1>__TITLE__</h1><p class="lead">一只会变颜色的软乎乎小猫，点点它、摸摸它的耳朵吧。</p>
<canvas id="cat" width="680" height="470" aria-label="一只彩色的小猫"></canvas>
<div class="dock"><button class="primary" id="hue">换一身彩虹色 🌈</button><button id="heart">送给它一颗爱心 💖</button><button id="sing">让它喵一声 🎵</button></div><div class="tip" id="tip">试试点击小猫的鼻子，它会害羞地眨眼哦～</div></div>
<script>
const c=document.getElementById('cat'),g=c.getContext('2d');let hue=330,eye=1,blink=0,hearts=[],t=0;const palette=['#ff8fb8','#ffb86b','#7dd3fc','#a78bfa','#6ee7b7','#f9a8d4'];
function heartShape(x,y,s,color,a=1){g.save();g.translate(x,y);g.scale(s,s);g.globalAlpha=a;g.fillStyle=color;g.beginPath();g.moveTo(0,4);g.bezierCurveTo(-12,-6,-10,-16,0,-9);g.bezierCurveTo(10,-16,12,-6,0,4);g.fill();g.restore()}
function draw(){t+=.016;g.clearRect(0,0,680,470);for(const h of hearts){h.y-=1.4;h.a-=.012;h.x+=Math.sin(h.y*.05)*.6;heartShape(h.x,h.y,h.s,h.color,h.a)}hearts=hearts.filter(h=>h.a>0);
 const bob=Math.sin(t)*5,hc=(hue+t*4)%360,bg=`hsl(${(hc+170)%360} 85% 82%)`,mid=`hsl(${hc} 86% 72%)`,deep=`hsl(${(hc+24)%360} 72% 55%)`;
 g.save();g.translate(340,235+bob);
 g.strokeStyle=mid;g.lineWidth=36;g.lineCap='round';g.beginPath();g.moveTo(105,108);g.bezierCurveTo(236,150+Math.sin(t*3)*22,236,20+Math.sin(t*2.5)*18,155,-12+Math.sin(t*3)*15);g.stroke();
 g.strokeStyle=deep;g.lineWidth=14;g.setLineDash([22,26]);g.stroke();g.setLineDash([]);
 for(const s of [-1,1]){g.save();g.scale(s,1);g.fillStyle=mid;g.beginPath();g.moveTo(-172,-52);g.quadraticCurveTo(-166,-196,-58,-134);g.closePath();g.fill();g.fillStyle='#ffd7e3';g.beginPath();g.moveTo(-143,-76);g.quadraticCurveTo(-140,-150,-92,-119);g.closePath();g.fill();g.restore()}
 g.fillStyle=bg;g.beginPath();g.ellipse(0,170,150,100,0,0,7);g.fill();
 const grad=g.createLinearGradient(-160,-130,170,140);grad.addColorStop(0,'hsl('+((hc+30)%360)+' 95% 82%)');grad.addColorStop(.5,mid);grad.addColorStop(1,deep);g.fillStyle=grad;g.beginPath();g.ellipse(0,-4,188,158,0,0,7);g.fill();
 g.save();g.globalAlpha=.32;g.fillStyle='#fff';for(const [x,y,w,h] of [[-92,-125,32,56],[0,-142,38,64],[95,-122,32,54]]){g.beginPath();g.ellipse(x,y,w,h,.12,0,7);g.fill()}g.restore();
 for(const s of [-1,1]){g.save();g.translate(s*78,-8);g.fillStyle='#2b1a3a';g.beginPath();g.ellipse(0,0,24,eye*31*(1-blink),0,0,7);g.fill();if(eye){g.fillStyle='#fff';g.beginPath();g.arc(-8,-12,9,0,7);g.arc(7,8,4,0,7);g.fill()}g.restore()}
 g.fillStyle='rgba(255,120,165,.45)';for(const s of [-1,1]){g.beginPath();g.ellipse(s*126,30,30,18,0,0,7);g.fill()}
 g.fillStyle='#ff6b9d';g.beginPath();g.moveTo(-13,16);g.lineTo(13,16);g.lineTo(0,30);g.closePath();g.fill();
 g.strokeStyle='#59264a';g.lineWidth=5;g.lineCap='round';g.beginPath();g.arc(-15,27,15,0,Math.PI*.9);g.stroke();g.beginPath();g.arc(15,27,15,Math.PI*.1,Math.PI);g.stroke();
 g.lineWidth=3;g.strokeStyle='rgba(70,30,70,.5)';for(const s of [-1,1]){for(let i=0;i<3;i++){g.beginPath();g.moveTo(s*75,20+i*12);g.lineTo(s*(166+i*6),6+i*24);g.stroke()}}
 g.fillStyle='#fff8f2';for(const s of [-1,1]){g.beginPath();g.ellipse(s*74,165,43,28,0,0,7);g.fill();g.strokeStyle=deep;g.lineWidth=4;g.beginPath();g.moveTo(s*74-12,173);g.lineTo(s*74-12,185);g.moveTo(s*74+12,173);g.lineTo(s*74+12,185);g.stroke()}
 g.restore();if(blink>0)blink-=.08;requestAnimationFrame(draw)}
function addHearts(n=8){for(let i=0;i<n;i++)hearts.push({x:250+Math.random()*180,y:140+Math.random()*130,s:.9+Math.random()*1.4,color:palette[Math.floor(Math.random()*palette.length)],a:1})}
c.onclick=()=>{addHearts(7);blink=1;document.getElementById('tip').textContent='喵～小猫蹭了蹭你的手，它很喜欢你 💕'};
document.getElementById('hue').onclick=()=>{hue+=67;addHearts(4);document.getElementById('tip').textContent='换好啦！这一身彩虹色是不是很精神？🌈'};
document.getElementById('heart').onclick=()=>{addHearts(13);document.getElementById('tip').textContent='爱心飘起来啦，小猫开心得眯起了眼 💖'};
document.getElementById('sing').onclick=()=>{eye=Math.random()>.2?1:0;blink=1;addHearts(5);document.getElementById('tip').textContent='喵喵喵～这是小猫专门为你唱的歌 🎵'};
draw();
</script></body></html>'''
