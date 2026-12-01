// 大屏版主程序：一个 WebGL 画布覆盖整面拼接墙，按屏幕格逐块渲染
//  - 总览：5 个场景各占一块屏同时运行，未操作的场景自动"表演"
//  - 铺满：一个场景占 1-2-3 / 5-6-7 六块屏，每块屏单独渲染（setViewOffset），可做拼缝补偿
//  - 4 号屏控制台、7 号屏讲解日志、8 号屏黑屏
//  - 无人操作时自动循环导览（展厅模式）
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { CSS2DRenderer } from 'three/addons/renderers/CSS2DRenderer.js';
import { holoTime } from '../holo.js';
import { Hud } from '../hud.js';
import { createArmorScene } from '../scenes/armor.js';
import { createCrimeScene } from '../scenes/crime.js';
import { createBrainScene } from '../scenes/brain.js';
import { createGlobeScene } from '../scenes/globe.js';
import { createFusionScene } from '../scenes/fusion.js';
import {
  WALL, OPTS, TILE, OVERVIEW, FOCUS, FUSION_WALL_SLOTS, WALL_POSES,
  tileRC, singleRegion, regionRect, regionVirtual, tilesOf, inRegion,
} from './config.js';

const { W, H, w: TW, h: TH } = WALL;
const $ = (id) => document.getElementById(id);
const stage = $('stage');
stage.style.width = `${W}px`;
stage.style.height = `${H}px`;

// ---------- 预览缩放：普通显示器上把整面墙缩小显示 ----------
let fit = 1;
let slots = [];
function applyFit() {
  fit = OPTS.fit ? Math.min(innerWidth / W, innerHeight / H, 1) : 1;
  stage.style.transform = `scale(${fit})`;
  stage.style.left = `${OPTS.fit ? Math.max(0, (innerWidth - W * fit) / 2) : 0}px`;
  stage.style.top = `${OPTS.fit ? Math.max(0, (innerHeight - H * fit) / 2) : 0}px`;
  slots.forEach(updateControlSpeed);
}
applyFit();
const PR = OPTS.pr ?? (fit < 1 ? THREE.MathUtils.clamp(fit * devicePixelRatio * 1.6, 0.25, 1) : 1);

// 固定 DOM 屏幕格
const place = (el, n) => { const { c, r } = tileRC(n); el.style.left = `${c * TW}px`; el.style.top = `${r * TH}px`; el.style.width = `${TW}px`; el.style.height = `${TH}px`; };
place($('ui'), TILE.ui);
place($('info'), TILE.info);
TILE.empty.forEach((n) => place($('black'), n));

// ---------- 渲染器：每块屏一个后处理链 ----------
const glCanvas = $('gl');
const renderer = new THREE.WebGLRenderer({ canvas: glCanvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(PR);
renderer.setSize(W, H, false);
glCanvas.style.width = `${W}px`; glCanvas.style.height = `${H}px`;
renderer.setClearColor(0x02070c, 1);

function makeComposer(w, h) {
  const comp = new EffectComposer(renderer);
  comp.setPixelRatio(PR);
  comp.setSize(w, h);
  const rp = new RenderPass(new THREE.Scene(), new THREE.PerspectiveCamera());
  const bloom = new UnrealBloomPass(new THREE.Vector2(w, h), 0.7, 0.4, 0.22);
  comp.addPass(rp); comp.addPass(bloom); comp.addPass(new OutputPass());
  return { comp, rp, bloom };
}
// 每块屏一条后处理链（总览、或有拼缝补偿时逐屏渲染）
const composers = {};
for (let n = 1; n <= WALL.cols * WALL.rows; n++) {
  if (n === TILE.ui || TILE.empty.includes(n)) continue;
  composers[n] = makeComposer(TW, TH);
}
// 铺满区域整体一条后处理链：无拼缝补偿时整块渲染，泛光跨屏连续
const SEAMLESS = WALL.bx === 0 && WALL.by === 0;
const focusRect = regionRect(FOCUS);
const focusComposer = SEAMLESS ? makeComposer(focusRect.w, focusRect.h) : null;

const hudCanvas = $('hud');
hudCanvas.style.width = `${W}px`; hudCanvas.style.height = `${H}px`;
const hg = hudCanvas.getContext('2d');

// ---------- 界面 ----------
const UI = {
  log: $('log'), voice: $('voice-text'),
  say(text, slot) {
    clearInterval(this._t);
    let i = 0;
    this.voice.textContent = '';
    this._t = setInterval(() => { this.voice.textContent = text.slice(0, ++i); if (i >= text.length) clearInterval(this._t); }, 28);
    const li = document.createElement('li');
    const time = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    li.innerHTML = `<time>${time}</time><span class="src"></span><span class="txt"></span>`;
    li.querySelector('.src').textContent = slot ? slot.sc.title : '导览';
    li.querySelector('.txt').textContent = text;
    this.log.prepend(li);
    while (this.log.children.length > 12) this.log.lastChild.remove();
  },
  inspect(title, rows) {
    const el = $('inspector');
    if (!title) { el.classList.add('hidden'); return; }
    el.classList.remove('hidden');
    el.innerHTML = `<h3>${title}</h3><table>${rows.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('')}</table>`;
  },
};

// ---------- 场景槽位：每个场景独立相机 / 控制器 / HUD / 标签层 ----------
const FACTORIES = { armor: createArmorScene, scene: createCrimeScene, brain: createBrainScene, trace: createGlobeScene, fusion: createFusionScene };
let active = null, mode = 'overview', focusSlot = null;
slots = Object.keys(OVERVIEW).map((id) => {
  const cam = new THREE.PerspectiveCamera(50, TW / TH, 0.01, 500);
  const controls = new OrbitControls(cam, glCanvas);
  controls.enableDamping = true; controls.dampingFactor = 0.08; controls.enabled = false;
  controls.autoRotateSpeed = 0.5;
  const slot = { id, cam, controls };
  // 只有当前激活的场景能说话、能写检查器
  const ui = { say: (t) => { if (active === slot) UI.say(t, slot); }, inspect: (a, b) => { if (active === slot) UI.inspect(a, b); } };
  slot.sc = FACTORIES[id]({ renderer, camera: cam, controls, ui, hud: null, bloom: null });
  const el = document.createElement('div');
  el.className = 'labels';
  $('label-layers').appendChild(el);
  slot.labelEl = el;
  slot.labels = new CSS2DRenderer({ element: el });
  slot.hud = new Hud(hudCanvas, cam);
  slot.hud.resize(W, H);
  return slot;
});
hudCanvas.width = W * PR; hudCanvas.height = H * PR;
// 显式背景色：避免后处理链复用缓存的清屏值导致各屏背景亮度不一致（拼接墙上非常显眼）
const BG = new THREE.Color(0x02070c);
slots.forEach((s) => { s.sc.scene.background = BG; });
slots.forEach((s) => { s.hud.dpr = PR; });
const byId = Object.fromEntries(slots.map((s) => [s.id, s]));

function updateControlSpeed(s) {
  if (!s.region) return;
  // 拖过整个区域高度 ≈ 转一圈，与预览缩放无关
  s.controls.rotateSpeed = (H / (regionRect(s.region).h * fit)) * 0.8;
}
function setRegion(s, reg) {
  s.region = reg;
  const { VW, VH } = regionVirtual(reg);
  s.cam.aspect = VW / VH; s.cam.updateProjectionMatrix();
  const rr = regionRect(reg);
  Object.assign(s.labelEl.style, { left: `${rr.x}px`, top: `${rr.y}px`, width: `${rr.w}px`, height: `${rr.h}px` });
  s.labels.setSize(rr.w, rr.h);
  updateControlSpeed(s);
}
function resetCamera(s, pose) {
  s.cam.position.copy(pose ? new THREE.Vector3(...pose.pos) : s.sc.cameraPos);
  s.controls.target.copy(pose ? new THREE.Vector3(...pose.target) : s.sc.target);
  s.controls.minDistance = s.sc.minDistance ?? 0.5;
  s.controls.maxDistance = s.sc.maxDistance ?? 60;
  s.controls.update();
}
const visible = () => (mode === 'overview' ? slots : [focusSlot]);

// ---------- 模式切换 ----------
function screensOf(s) { return mode === 'overview' ? `${OVERVIEW[s.id]}` : '1-2-3 · 5-6-7'; }
function activate(s, { silent = false } = {}) {
  if (active === s) return;
  if (active) { active.controls.enabled = false; active.controls.autoRotate = mode === 'overview'; active.hud.helmet = false; }
  active = s;
  s.controls.enabled = true; s.controls.autoRotate = false;
  $('scene-title').textContent = s.sc.title;
  $('scene-sub').textContent = s.sc.subtitle;
  $('scene-controls').replaceChildren(s.sc.panel);
  $('desc').textContent = `当前：${screensOf(s)} 号屏 · ${s.sc.title} —— ${s.sc.subtitle}`;
  $('hint').textContent = KEY_HINT;
  UI.inspect(null);
  s.hud.setScene(s.sc.title);
  $('m-helmet').classList.remove('active');
  if (!silent) s.sc.enter?.();
  refreshChrome();
}
function enterOverview() {
  mode = 'overview'; focusSlot = null;
  document.body.classList.remove('mode-focus');
  for (const s of slots) {
    setRegion(s, singleRegion(OVERVIEW[s.id]));
    s.sc.layout?.('normal');
    resetCamera(s);
    s.controls.autoRotate = s !== active;
    s.labelEl.style.display = '';
  }
  if (active) $('desc').textContent = `当前：${screensOf(active)} 号屏 · ${active.sc.title} —— ${active.sc.subtitle}`;
  refreshChrome();
}
function enterFocus(s) {
  mode = 'focus'; focusSlot = s;
  document.body.classList.add('mode-focus');
  for (const o of slots) o.labelEl.style.display = o === s ? '' : 'none';
  setRegion(s, FOCUS);
  const pose = WALL_POSES[s.id];
  resetCamera(s, pose);
  s.controls.autoRotate = false;
  if (s.sc.layout) {
    s.cam.updateMatrixWorld();
    const { VW, VH } = regionVirtual(FOCUS);
    const slotsNdc = {};
    for (const [vid, n] of Object.entries(FUSION_WALL_SLOTS)) {
      const t = tilesOf(FOCUS).find((x) => x.n === n);
      if (!t) continue;
      slotsNdc[vid] = { nx: ((t.ox + TW / 2) / VW) * 2 - 1, ny: -(((t.oy + TH / 2) / VH) * 2 - 1), tw: TW / VW, th: TH / VH };
    }
    s.sc.layout('wall', s.cam, { target: new THREE.Vector3(...pose.target), slots: slotsNdc, depth: pose.depth });
  }
  for (const o of slots) { o.controls.enabled = false; o.controls.autoRotate = false; }
  const was = active; active = null; activate(s, { silent: was === s });
  refreshChrome();
}

// ---------- 控制台：卡片 / 模式按钮 / 屏幕示意 ----------
const CARD_HINT = {
  armor: '拉开装甲 · 抓取零件 · 召唤组装',
  scene: '点云 + 监控 + 热成像 + 时间轴',
  brain: '神经脉冲 · 注入波前 · 走进大脑',
  trace: '逐跳破解中继 · 锁定发射点',
  fusion: '五个联动视图 · 刷选 · 数据飞线',
};
const cards = slots.map((s) => {
  const b = document.createElement('button');
  b.className = 'card';
  b.innerHTML = `<span class="scr"><b>${OVERVIEW[s.id]}</b>号屏</span><span class="t"></span><span class="exp">⤢ 铺满</span>`;
  b.querySelector('.t').innerHTML = `${s.sc.title}<span class="s"></span>`;
  b.querySelector('.s').textContent = CARD_HINT[s.id] || '';
  b.onclick = (e) => {
    userActivity(true);
    if (e.target.closest('.exp')) enterFocus(s);
    else if (mode === 'focus') enterFocus(s);
    else activate(s);
  };
  $('cards').appendChild(b);
  return b;
});
const WALLMAP_NAMES = { [TILE.ui]: '控制台', [TILE.info]: '讲解' };
const KEY_HINT = '键盘：1–5 选择场景 · F 铺满 / 还原 · O 总览 · T 自动导览 · H 头盔 HUD · B 拼缝参考线';
function refreshChrome() {
  slots.forEach((s, i) => cards[i].classList.toggle('active', s === active));
  $('m-overview').classList.toggle('active', mode === 'overview');
  $('m-focus').classList.toggle('active', mode === 'focus');
  const wm = $('wallmap');
  wm.replaceChildren();
  for (let n = 1; n <= WALL.cols * WALL.rows; n++) {
    const d = document.createElement('div');
    const s = slots.find((x) => (mode === 'overview' ? OVERVIEW[x.id] === n : inRegion(FOCUS, ...Object.values(tileRC(n)))));
    const label = TILE.empty.includes(n) ? '黑屏' : s ? s.sc.title : WALLMAP_NAMES[n] || '';
    d.innerHTML = `<b>${n}</b>${label}`;
    if (TILE.empty.includes(n)) d.className = 'off';
    else if (n === TILE.ui || (n === TILE.info && mode === 'overview')) d.className = 'ui';
    if (s && s === active) d.classList.add('on');
    wm.appendChild(d);
  }
}
$('m-overview').onclick = () => { userActivity(true); enterOverview(); };
$('m-focus').onclick = () => { userActivity(true); mode === 'focus' ? enterOverview() : enterFocus(active); };
$('m-helmet').onclick = () => { $('m-helmet').classList.toggle('active', active.hud.toggleHelmet()); };
$('m-guides').onclick = () => { document.body.classList.toggle('guides'); $('m-guides').classList.toggle('active'); };
$('m-tour').onclick = () => { if (tour) { stopTour(); UI.say('导览已停止，可以自由操作。'); } else startTour(); };

// 拼缝参考线
(function buildGuides() {
  const g = $('guides');
  for (let c = 1; c < WALL.cols; c++) { const d = document.createElement('div'); d.className = 'v'; d.style.left = `${c * TW}px`; g.appendChild(d); }
  for (let r = 1; r < WALL.rows; r++) { const d = document.createElement('div'); d.className = 'h'; d.style.top = `${r * TH}px`; g.appendChild(d); }
  for (let n = 1; n <= WALL.cols * WALL.rows; n++) {
    const { c, r } = tileRC(n), d = document.createElement('div');
    d.className = 'n'; d.textContent = n; d.style.left = `${c * TW + TW / 2}px`; d.style.top = `${r * TH + TH / 2}px`;
    g.appendChild(d);
  }
  if (OPTS.guides) { document.body.classList.add('guides'); $('m-guides').classList.add('active'); }
})();

// ---------- 输入：把整面墙的指针位置换算到对应场景的 NDC ----------
const raycaster = new THREE.Raycaster();
raycaster.params.Points.threshold = 0.05;
const ndc = new THREE.Vector2();
let pointerDown = false, captured = false, downAt = { x: 0, y: 0 };

const stagePoint = (e) => { const r = stage.getBoundingClientRect(); return { x: (e.clientX - r.left) / fit, y: (e.clientY - r.top) / fit }; };
const slotAt = (p) => { const c = Math.floor(p.x / TW), r = Math.floor(p.y / TH); return visible().find((s) => inRegion(s.region, c, r)); };
function setRay(s, p) {
  const reg = s.region, lx = p.x - reg.c0 * TW, ly = p.y - reg.r0 * TH;
  const vx = lx + Math.floor(lx / TW) * WALL.bx, vy = ly + Math.floor(ly / TH) * WALL.by;
  const { VW, VH } = regionVirtual(reg);
  ndc.set((vx / VW) * 2 - 1, -(vy / VH) * 2 + 1);
  raycaster.setFromCamera(ndc, s.cam);
}

// 捕获阶段：在 OrbitControls 之前决定由哪个场景接收这次操作
stage.addEventListener('pointerdown', (e) => {
  const p = stagePoint(e), s = slotAt(p);
  if (!s || e.target.closest('.tile')) return;
  userActivity(true);
  if (s !== active) activate(s);
  if (e.target.closest('.label3d')) return;
  setRay(s, p);
  pointerDown = true; downAt = p;
  captured = !!s.sc.pointerDown?.(raycaster, ndc);
  s.controls.enabled = !captured;
  s.hud.pulse(p.x, p.y);
}, true);
window.addEventListener('pointermove', (e) => {
  if (!active) return;
  const p = stagePoint(e), inActive = slotAt(p) === active;
  active.hud.cursor.set(inActive || pointerDown ? p.x : -999, inActive || pointerDown ? p.y : -999);
  if (pointerDown && captured) { setRay(active, p); active.sc.pointerMove?.(raycaster, ndc); }
  else if (inActive && !pointerDown) { setRay(active, p); active.sc.hover?.(raycaster, ndc); }
});
window.addEventListener('pointerup', (e) => {
  if (!pointerDown) return;
  const p = stagePoint(e);
  setRay(active, p);
  if (captured) active.sc.pointerUp?.(raycaster, ndc);
  else if (Math.hypot(p.x - downAt.x, p.y - downAt.y) < 6 / fit) active.sc.click?.(raycaster, ndc);
  pointerDown = false; captured = false; active.controls.enabled = true;
});
window.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT') return;
  userActivity(true);
  const n = parseInt(e.key, 10);
  if (n >= 1 && n <= slots.length) { mode === 'focus' ? enterFocus(slots[n - 1]) : activate(slots[n - 1]); return; }
  const k = e.key.toLowerCase();
  if (k === 'o') enterOverview();
  else if (k === 'f') $('m-focus').click();
  else if (k === 't') $('m-tour').click();
  else if (k === 'h') $('m-helmet').click();
  else if (k === 'b') $('m-guides').click();
  else active.sc.key?.(e);
});
window.addEventListener('resize', applyFit);

// ---------- 展厅模式：未被操作的场景自动表演 ----------
const press = (s, text) => [...s.sc.panel.querySelectorAll('button')].find((b) => b.textContent.trim() === text)?.click();
const ATTRACT = {
  armor: { period: 18, events: [[1, '展开'], [7, '合拢'], [11, '召唤组装']] },
  scene: { period: 30, events: [[0.5, '⟲ 重放']] },
  brain: { period: 14, events: [[1, '注入波前'], [12, '复位']] },
  trace: { period: 24, events: [[1, '开始追踪']] },
  fusion: { period: 34, events: [[0.5, '⟲ 重放'], [14, '找出异常'], [22, '遇难者'], [30, '清除']] },
};
const attractState = {};
function attract(t) {
  if (mode !== 'overview') return;
  for (const s of slots) {
    const a = ATTRACT[s.id];
    if (!a || s === active) { attractState[s.id] = null; continue; }
    const st = attractState[s.id] || (attractState[s.id] = { t0: t, prev: -1 });
    const ph = (t - st.t0) % a.period;
    for (const [et, text] of a.events) {
      const crossed = ph >= st.prev ? et > st.prev && et <= ph : et > st.prev || et <= ph;
      if (crossed) press(s, text);
    }
    st.prev = ph;
  }
}

// ---------- 自动导览（循环） ----------
const TOUR = [
  { go: () => { enterOverview(); activate(byId.armor, { silent: true }); }, say: '大屏总览：五个全息场景同时运行在 1、2、3、5、6 号屏；4 号屏是控制台，7 号屏是讲解与日志。', hold: 8000 },
  { go: () => { activate(byId.armor, { silent: true }); press(byId.armor, '展开'); }, say: '1 号屏 · 装甲工作台：把全息模型"拉开"成零件，抓取、旋转、甩掉。', hold: 6000 },
  { go: () => press(byId.armor, '召唤组装'), say: '零件逐件飞回，自动锁定到位。', hold: 5000 },
  { go: () => { enterFocus(byId.scene); press(byId.scene, '⟲ 重放'); }, say: '现场重建铺满六块屏：点云、监控、热成像和时间轴融合在同一空间。', hold: 10000 },
  { go: () => press(byId.scene, '反向弹道追溯'), say: '把每块碎片的轨迹反推回去，全部汇聚到同一点。', hold: 6000 },
  { go: () => { press(byId.scene, '反向弹道追溯'); enterOverview(); activate(byId.brain, { silent: true }); press(byId.brain, '注入波前'); }, say: '3 号屏 · 全息大脑：注入信号从脑干扩散到整个皮层。', hold: 7000 },
  { go: () => { activate(byId.trace, { silent: true }); press(byId.trace, '开始追踪'); }, say: '5 号屏 · 信号溯源：逐跳破解伪装中继，锁定真实发射点。', hold: 13000 },
  { go: () => { enterFocus(byId.fusion); press(byId.fusion, '⟲ 重放'); }, say: '多视图融合铺满六块屏：监控、热成像、航拍、档案、关联分析各占一块屏，6 号屏是三维现场。', hold: 9000 },
  { go: () => press(byId.fusion, '找出异常'), say: '把轨迹、热成像、通信三种数据叠在一起，X27 才浮现出来。', hold: 8000 },
  { go: () => press(byId.fusion, '遇难者'), say: '选中全部遇难者：飞线从现场连到每一块屏上的对应数据。', hold: 8000 },
  { go: () => { press(byId.fusion, '清除'); enterOverview(); activate(byId.armor, { silent: true }); }, say: '导览结束。触摸或点击任意屏幕即可接管；无人操作时会自动重新开始。', hold: 25000 },
];
let tour = null, lastInput = performance.now();
function startTour() {
  stopTour();
  tour = { i: 0, timer: 0 };
  $('m-tour').textContent = '■ 停止导览'; $('m-tour').classList.add('active');
  step();
}
function step() {
  if (!tour) return;
  if (tour.i >= TOUR.length) tour.i = 0;   // 循环
  const st = TOUR[tour.i++];
  st.go();
  UI.say(st.say, null);
  tour.timer = setTimeout(step, st.hold);
}
function stopTour() {
  if (!tour) return;
  clearTimeout(tour.timer); tour = null;
  $('m-tour').textContent = '▶ 自动导览'; $('m-tour').classList.remove('active');
}
function userActivity(real) {
  lastInput = performance.now();
  if (real && tour) { stopTour(); UI.say('已交给你操作。', null); }
}
setInterval(() => {
  if (OPTS.kiosk && !tour && performance.now() - lastInput > OPTS.idleMs) startTour();
}, 2000);

// ---------- 启动 ----------
slots.forEach((s) => s.sc.enter?.());   // 无激活场景时 enter 的语音被静音
enterOverview();
activate(byId.armor, { silent: true });
UI.say('大屏系统在线。7680 × 2472，七块屏幕已就绪。', null);
if (OPTS.kiosk) setTimeout(() => { if (performance.now() - lastInput > 3000) startTour(); }, 4000);
setInterval(() => { $('clock').textContent = new Date().toLocaleTimeString('zh-CN', { hour12: false }); }, 500);

// ---------- 主循环 ----------
const clock = new THREE.Clock();
let fps = 60;
renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.05), t = clock.elapsedTime;
  fps = fps * 0.95 + (1 / Math.max(dt, 1e-3)) * 0.05;
  holoTime.value = t;
  attract(t);

  renderer.setScissorTest(false);
  renderer.setRenderTarget(null);
  renderer.setViewport(0, 0, W, H);
  renderer.clear();
  hg.setTransform(1, 0, 0, 1, 0, 0);
  hg.clearRect(0, 0, hudCanvas.width, hudCanvas.height);

  for (const s of visible()) {
    s.controls.update();
    s.sc.update(t, dt);
    const { VW, VH } = regionVirtual(s.region);
    const multi = s.region.cols * s.region.rows > 1;
    if (multi && focusComposer) {
      const rr = regionRect(s.region), x = rr.x, y = H - rr.y - rr.h;
      renderer.setViewport(x, y, rr.w, rr.h); renderer.setScissor(x, y, rr.w, rr.h); renderer.setScissorTest(true);
      const c = focusComposer;
      c.rp.scene = s.sc.scene; c.rp.camera = s.cam; c.bloom.strength = s.sc.bloom ?? 0.7;
      c.comp.render(dt);
    } else for (const tile of tilesOf(s.region)) {
      const c = composers[tile.n];
      if (!c) continue;
      s.cam.setViewOffset(VW, VH, tile.ox, tile.oy, TW, TH);
      const x = tile.c * TW, y = H - (tile.r + 1) * TH;
      renderer.setViewport(x, y, TW, TH);
      renderer.setScissor(x, y, TW, TH);
      renderer.setScissorTest(true);
      c.rp.scene = s.sc.scene; c.rp.camera = s.cam;
      c.bloom.strength = s.sc.bloom ?? 0.7;
      c.comp.render(dt);
    }
    s.cam.clearViewOffset();
    s.labels.render(s.sc.scene, s.cam);
    const rr = regionRect(s.region);
    s.hud.draw(t, { fps, targets: s.sc.hudTargets?.() || [], telemetry: s.sc.telemetry?.() || [], gesture: null }, rr, { scale: OPTS.hudScale, cursor: s === active });
    // 区域标题与激活框
    hg.setTransform(PR, 0, 0, PR, 0, 0);
    hg.font = '600 34px "PingFang SC","Microsoft YaHei",sans-serif';
    hg.fillStyle = s === active ? '#ffad3b' : 'rgba(191,249,255,.85)';
    hg.fillText(`${screensOf(s)} 号屏 · ${s.sc.title}`, rr.x + 44, rr.y + 70);
    if (s === active && mode === 'overview') { hg.strokeStyle = 'rgba(255,173,59,.9)'; hg.lineWidth = 6; hg.strokeRect(rr.x + 3, rr.y + 3, rr.w - 6, rr.h - 6); }
  }
  renderer.setScissorTest(false);
});

window.__wall = { slots, enterFocus, enterOverview, activate, startTour, stopTour, WALL, composers, focusComposer };
