import { SnowEngine } from './snow-engine.js';
import { CHANNEL_NAME, loadSettings, normalizeSettings, saveSettings, SETTINGS_KEY } from './store.js';

const tauri = window.__TAURI__;
const invoke = tauri?.core?.invoke || tauri?.invoke;
const listen = tauri?.event?.listen;
const canInvoke = typeof invoke === 'function';

const canvas = document.getElementById('snow');
const flakeCanvas = document.getElementById('flakes');
const dozerCanvas = document.getElementById('dozer');
const decorCanvas = document.getElementById('decor');
const engine = new SnowEngine(canvas, { preview: false, flakeCanvas, dozerCanvas, decorCanvas });
window.__snowEngine = engine;

let settings = loadSettings();
let layoutTimer = 0;
let appliedLayout = '';
let lastHitsSig = '';

function layoutSignature() {
  return `${settings.overlayHeight}|${settings.monitorKey || ''}|${settings.fullscreenMode ? 1 : 0}`;
}

/** 把「高度 + 目标显示器 + 全屏展示」推给 Rust：Rust 负责把窗口贴到任务栏上沿或铺满整块屏幕。 */
async function pushLayout(force = false) {
  if (!canInvoke) return;
  const sig = layoutSignature();
  if (!force && sig === appliedLayout) return;
  try {
    await invoke('apply_overlay_layout', {
      height: settings.overlayHeight,
      monitorKey: settings.monitorKey || null,
      fullscreen: !!settings.fullscreenMode,
    });
    appliedLayout = sig;
  } catch (err) {
    appliedLayout = '';
    console.warn('apply_overlay_layout failed', err);
  }
}
function syncFullscreenMode() {
  engine.setFullscreen(!!settings.fullscreenMode);
}

/**
 * 把需要鼠标的圆形区域（雪球 + 加油站图标）同步给 Rust；Rust 轮询鼠标，
 * 只有悬停在它们上面时才关闭点击穿透（鼠标也才能变成手形）。
 */
function sendPointerHits(force = false) {
  if (!canInvoke) return;
  const hits = settings.enabled ? engine.getPointerHits() : [];
  const arr = hits.map((h) => [
    Math.round(h.x * 10) / 10,
    Math.round(h.y * 10) / 10,
    Math.round(h.r * 10) / 10,
  ]);
  const sig = JSON.stringify(arr);
  if (!force && sig === lastHitsSig) return;
  lastHitsSig = sig;
  invoke('update_pointer_hits', { points: arr }).catch(() => {});
}

setInterval(() => sendPointerHits(), 120);

const bus = new BroadcastChannel(CHANNEL_NAME);

function broadcastSettings() {
  bus.postMessage({ type: 'settings', settings });
}

/**
 * 置顶开关：交给 Rust 改覆盖层窗口的 Z 序。
 * 开着永远是 TopMost；关掉压到最底层，会被其他应用窗口覆盖。
 */
let appliedAlwaysOnTop = null;
function applyAlwaysOnTop(force = false) {
  if (!canInvoke) return;
  const want = !!settings.alwaysOnTop;
  if (!force && want === appliedAlwaysOnTop) return;
  appliedAlwaysOnTop = want;
  invoke('set_overlay_always_on_top', { enabled: want }).catch((err) => {
    appliedAlwaysOnTop = null;
    console.warn('set_overlay_always_on_top failed', err);
  });
}

function applySettings(next, { persist = false, broadcast = false } = {}) {
  settings = normalizeSettings(next);
  engine.setSettings(settings);
  applyAlwaysOnTop();
  syncFullscreenMode();
  if (persist) saveSettings(settings);
  if (broadcast) broadcastSettings();
  clearTimeout(layoutTimer);
  layoutTimer = setTimeout(() => pushLayout(), 160);
  sendPointerHits(true);
}

bus.onmessage = (event) => {
  const msg = event.data;
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'settings') {
    applySettings(msg.settings);
  } else if (msg.type === 'command') {
    if (msg.command === 'reset') {
      engine.resetSnow();
      sendPointerHits(true);
    } else if (msg.command === 'dozer') {
      engine.triggerDozer();
    } else if (msg.command === 'respawnDecor') {
      engine.respawnDecor();
    }
  }
};

window.addEventListener('storage', (event) => {
  if (event.key !== SETTINGS_KEY || !event.newValue) return;
  try {
    applySettings(JSON.parse(event.newValue));
  } catch {
    /* ignore */
  }
});

listen?.('snowbar:action', (event) => {
  const action = event.payload;
  if (action === 'toggle') {
    applySettings({ ...settings, enabled: !settings.enabled }, { persist: true, broadcast: true });
  } else if (action === 'reset') {
    engine.resetSnow();
    bus.postMessage({ type: 'command', command: 'reset' });
    sendPointerHits(true);
  } else if (action === 'dozer') {
    engine.triggerDozer();
    bus.postMessage({ type: 'command', command: 'dozer' });
  }
});

// 显示器插拔 / 分辨率变化：Rust 已重新贴边，这里同步一次目标设置
listen?.('snowbar:monitors-changed', () => {
  pushLayout(true);
});

// 只有 Rust 在鼠标悬停到雪球 / 加油站图标上时才会让窗口接收鼠标。
// 滑到图标上变成手形，按住 3 秒加满油；点中雪球就爆开。
function endFuelHold() {
  engine.endFuelHold();
}

window.addEventListener('pointermove', (event) => {
  if (!settings.enabled) return;
  const overFuel = !!engine.pickFuelIcon(event.clientX, event.clientY);
  engine.setFuelHover(overFuel);
  document.body.style.cursor = overFuel ? 'pointer' : '';
  if (!overFuel) endFuelHold();
});

window.addEventListener('pointerdown', (event) => {
  if (!settings.enabled) return;
  if (engine.pickFuelIcon(event.clientX, event.clientY) && engine.beginFuelHold()) {
    // 按住加油枪：松开就重新计时，不能靠连点攒进度
    event.preventDefault();
    sendPointerHits(true);
    return;
  }
  const hit = engine.pickSnowball(event.clientX, event.clientY);
  if (!hit) return;
  engine.burstSnowball(hit);
  sendPointerHits(true);
});

for (const type of ['pointerup', 'pointercancel', 'pointerleave', 'blur']) {
  window.addEventListener(type, endFuelHold);
}
window.addEventListener('blur', () => {
  engine.setFuelHover(false);
  document.body.style.cursor = '';
});

// Rust 发现鼠标已经离开命中区域（窗口重新穿透）时也会通知一声：
// 这时可能收不到 pointerup，必须把按住的加油枪松开
listen?.('snowbar:pointer-left', () => {
  endFuelHold();
  engine.setFuelHover(false);
  document.body.style.cursor = '';
});

async function boot() {
  try {
    await engine.loadAssets();
  } catch (err) {
    console.error(err);
    return;
  }
  applySettings(settings);
  await pushLayout(true);
  engine.start();
}

document.addEventListener('contextmenu', (event) => event.preventDefault());
window.addEventListener('beforeunload', () => {
  engine.destroy();
});

boot();