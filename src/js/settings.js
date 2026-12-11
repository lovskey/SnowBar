import { SnowEngine } from './snow-engine.js';
import {
  CHANNEL_NAME,
  SETTINGS_KEY,
  loadSettings,
  normalizeSettings,
  saveSettings,
} from './store.js';

const tauri = window.__TAURI__;
const invoke = tauri?.core?.invoke || tauri?.invoke;
const canUseTauri = typeof invoke === 'function';

let settings = loadSettings();
let lastFps = null;
let windowHidden = false;

const fpsEl = document.getElementById('fps');
const statusChip = document.getElementById('statusChip');
const statusText = document.getElementById('statusText');
const toastEl = document.getElementById('toast');
const canvas = document.getElementById('preview');
const flakeCanvas = document.getElementById('previewFlakes');
const dozerCanvas = document.getElementById('previewDozer');
const decorCanvas = document.getElementById('previewDecor');
const monitorListEl = document.getElementById('monitorList');
const monitorHintEl = document.getElementById('monitorHint');
const techHeightEl = document.getElementById('techHeight');
const autostartToggle = document.getElementById('autostartToggle');
const autostartHintEl = document.getElementById('autostartHint');
const fullscreenBtn = document.getElementById('fullscreenBtn');
const confirmDialog = document.getElementById('confirmDialog');
const confirmOk = document.getElementById('confirmOk');
const confirmCancel = document.getElementById('confirmCancel');

/** Rust 侧返回的显示器快照：{ monitors, active, activeSource, count } */
let monitorSnapshot = { monitors: [], active: '', activeSource: 'none', count: 0 };

const engine = new SnowEngine(canvas, {
  preview: true,
  flakeCanvas,
  dozerCanvas,
  decorCanvas,
  densityScale: 0.22,
  decorScale: 1,
  onFps: (fps) => {
    lastFps = fps;
    if (settings.enabled) fpsEl.textContent = String(fps);
  },
});
window.__snowEngine = engine;

const bus = new BroadcastChannel(CHANNEL_NAME);

function applyEngineSettings() {
  engine.setSettings(settings);
  // 设置窗口隐藏到托盘时，预览不用继续跑
  if (windowHidden) engine.stop(true);
}

const FORMAT = {
  flakeCount: (v) => String(v),
  fallSpeed: (v) => `${v.toFixed(2)}×`,
  wind: (v) => `${v >= 0 ? '→' : '←'} ${Math.abs(v).toFixed(2)}`,
  opacity: (v) => `${Math.round(v * 100)}%`,
  maxSnow: (v) => `${v} px`,
  accumulation: (v) => `${Math.round(v * 100)}%`,
  dozerInterval: (v) => `${v} s`,
  dozerSpeed: (v) => `${v.toFixed(1)}×`,
  treeCount: (v) => `${v} 棵`,
  decorCount: (v) => `${v} 个`,
  overlayHeight: (v) => `${v} px`,
};

let toastTimer = 0;
function toast(message) {
  toastEl.textContent = message;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 1900);
}

/* ---------------- 开机自启 ---------------- */

let autostartState = { supported: true, enabled: false, command: '' };

function renderAutostartHint() {
  if (!autostartHintEl) return;
  if (!canUseTauri) {
    autostartHintEl.textContent = '浏览器预览模式下读不到开机自启状态，打包运行后可直接开关。';
    return;
  }
  autostartHintEl.textContent = autostartState.enabled
    ? '已开启：登录 Windows 后会直接落雪，静默启动、不弹设置面板。'
    : '开启后登录 Windows 会自动落雪；写入当前用户注册表 Run 项，不需要管理员权限。';
  autostartHintEl.title = autostartState.command || '';
}

async function loadAutostart() {
  if (!autostartToggle) return;
  if (!canUseTauri) {
    autostartToggle.disabled = true;
    autostartToggle.checked = false;
    renderAutostartHint();
    return;
  }
  try {
    const state = await invoke('get_autostart');
    autostartState = state || { supported: true, enabled: false, command: '' };
    autostartToggle.disabled = autostartState.supported === false;
    autostartToggle.checked = !!autostartState.enabled;
    renderAutostartHint();
  } catch (err) {
    console.warn('get_autostart failed', err);
    autostartToggle.disabled = true;
    autostartToggle.checked = false;
    if (autostartHintEl) autostartHintEl.textContent = '读取开机自启状态失败，稍后再试。';
  }
}

async function updateAutostart(want) {
  if (!autostartToggle || !canUseTauri) return;
  autostartToggle.disabled = true;
  try {
    const state = await invoke('set_autostart', { enabled: want });
    autostartState = state || { supported: true, enabled: want, command: '' };
    autostartToggle.checked = !!autostartState.enabled;
    renderAutostartHint();
    toast(autostartState.enabled ? '已开启开机自启' : '已关闭开机自启');
  } catch (err) {
    autostartToggle.checked = !want;
    toast(`开机自启设置失败：${err}`);
  } finally {
    autostartToggle.disabled = autostartState.supported === false;
  }
}

/* ---------------- 覆盖层布局：高度 + 显示器 ---------------- */

let appliedLayoutSig = '';
let layoutRetry = 0;

/**
 * 把「高度 + 目标显示器」交给 Rust。Rust 会贴到那台显示器的任务栏上沿，
 * 并返回最新的显示器快照（用于刷新列表和“当前使用”标记）。
 */
async function pushOverlayLayout(force = false) {
  if (!canUseTauri) return;
  const sig = `${settings.overlayHeight}|${settings.monitorKey || ''}|${settings.fullscreenMode ? 1 : 0}`;
  if (!force && sig === appliedLayoutSig) return;
  try {
    const snap = await invoke('apply_overlay_layout', {
      height: settings.overlayHeight,
      monitorKey: settings.monitorKey || null,
      fullscreen: !!settings.fullscreenMode,
    });
    if (snap && Array.isArray(snap.monitors) && snap.monitors.length) {
      appliedLayoutSig = sig;
      layoutRetry = 0;
      monitorSnapshot = snap;
    } else if (layoutRetry < 3) {
      // 页面比窗口注册更早加载时可能拿不到显示器列表，稍后重试
      layoutRetry++;
      setTimeout(() => pushOverlayLayout(true), 600);
    }
    renderMonitors();
  } catch (err) {
    appliedLayoutSig = '';
    console.warn('apply_overlay_layout failed', err);
  }
}

let monitorRetry = 0;

async function refreshMonitors() {
  if (!canUseTauri) {
    renderMonitors();
    return;
  }
  try {
    const snap = await invoke('list_monitors');
    if (snap && Array.isArray(snap.monitors) && snap.monitors.length) {
      monitorRetry = 0;
      monitorSnapshot = snap;
    } else if (monitorRetry < 3) {
      monitorRetry++;
      setTimeout(refreshMonitors, 600);
    }
    renderMonitors();
  } catch (err) {
    console.warn('list_monitors failed', err);
  }
}

function monitorName(info, index) {
  const device = String(info?.device || '');
  const match = /DISPLAY(\d+)/i.exec(device);
  if (match) return `显示器 ${match[1]}`;
  return `显示器 ${index + 1}`;
}

function activeDisplayLabel() {
  const monitors = Array.isArray(monitorSnapshot.monitors) ? monitorSnapshot.monitors : [];
  const index = monitors.findIndex((m) => m.key && m.key === monitorSnapshot.active);
  if (index >= 0) return monitorName(monitors[index], index);
  return monitors.length ? '主显示器' : '--';
}

function updateTechStrip() {
  if (techHeightEl) {
    techHeightEl.textContent = `覆盖 ${settings.overlayHeight} px · ${activeDisplayLabel()}`;
  }
}

function makeMonitorRow({ key, title, meta, primary, auto }, selectedKey, activeKey, activeSource) {
  const selected = (selectedKey || '') === key;
  const active = auto
    ? activeSource === 'primary' || activeSource === 'fallback'
    : key === activeKey && activeSource === 'pinned';

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'monitor-item';
  btn.dataset.key = key;
  if (selected) btn.classList.add('selected');
  if (active) btn.classList.add('active');
  btn.addEventListener('click', () => selectMonitor(key, title));

  const flag = document.createElement('span');
  flag.className = `mi-flag${active ? ' on' : ''}`;

  const body = document.createElement('span');
  body.className = 'mi-body';

  const titleEl = document.createElement('span');
  titleEl.className = 'mi-title';
  titleEl.textContent = title;
  body.appendChild(titleEl);

  if (primary) {
    const tag = document.createElement('em');
    tag.className = 'mi-tag';
    tag.textContent = '主显示器';
    body.appendChild(tag);
  }
  if (auto) {
    const tag = document.createElement('em');
    tag.className = 'mi-tag auto';
    tag.textContent = '自动';
    body.appendChild(tag);
  }

  const metaEl = document.createElement('span');
  metaEl.className = 'mi-meta';
  metaEl.textContent = meta;
  body.appendChild(metaEl);

  const now = document.createElement('span');
  now.className = 'mi-now';
  now.textContent = active ? '当前' : '';

  btn.append(flag, body, now);
  return btn;
}

function renderMonitors() {
  if (!monitorListEl) return;
  const monitors = Array.isArray(monitorSnapshot.monitors) ? monitorSnapshot.monitors : [];
  const selectedKey = settings.monitorKey || '';
  const activeKey = monitorSnapshot.active || '';
  const activeSource = monitorSnapshot.activeSource || 'none';

  monitorListEl.textContent = '';

  if (!canUseTauri) {
    const empty = document.createElement('p');
    empty.className = 'monitor-empty';
    empty.textContent = '浏览器预览模式：读不到显示器列表，打包运行后会自动识别。';
    monitorListEl.appendChild(empty);
    return;
  }

  monitorListEl.appendChild(
    makeMonitorRow(
      {
        key: '',
        title: '跟随主显示器',
        meta: monitors.length
          ? `已识别 ${monitors.length} 台显示器 · 主显示器变化时自动跟随`
          : '正在检测显示器…',
        primary: false,
        auto: true,
      },
      selectedKey,
      activeKey,
      activeSource,
    ),
  );

  monitors.forEach((info, index) => {
    const metaParts = [
      `${info.width}×${info.height}`,
      `位置 ${info.x},${info.y}`,
      `缩放 ${Math.round((info.scale || 1) * 100)}%`,
    ];
    monitorListEl.appendChild(
      makeMonitorRow(
        {
          key: info.key,
          title: monitorName(info, index),
          meta: metaParts.join(' · '),
          primary: !!info.primary,
          auto: false,
        },
        selectedKey,
        activeKey,
        activeSource,
      ),
    );
  });

  if (monitorHintEl) {
    const missing = selectedKey && !monitors.some((m) => m.key === selectedKey);
    monitorHintEl.textContent = missing
      ? '已选择的显示器当前未连接，雪景暂时回到主显示器；重新接上后会自动切回。'
      : '启动时自动识别全部显示器，选中哪台雪景就贴到哪台的任务栏上沿；插拔显示器或改分辨率会自动重新识别。';
  }
  updateTechStrip();
}

async function selectMonitor(key, label) {
  settings.monitorKey = key || '';
  commit();
  await pushOverlayLayout(true);
  renderMonitors();
  toast(`雪景已切换到${key ? label : '主显示器'}`);
}

/* ---------------- 设置同步 ---------------- */

function paintSlider(el) {
  const min = Number(el.min);
  const max = Number(el.max);
  const value = Number(el.value);
  const pct = max > min ? ((value - min) / (max - min)) * 100 : 0;
  el.style.setProperty('--p', `${pct.toFixed(2)}%`);
}

function syncUI() {
  for (const el of document.querySelectorAll('[data-key]')) {
    const key = el.dataset.key;
    if (!(key in settings)) continue;
    if (el.type === 'range') {
      el.value = String(settings[key]);
      paintSlider(el);
    } else if (el.type === 'checkbox') {
      el.checked = !!settings[key];
    }
  }
  for (const out of document.querySelectorAll('[data-out]')) {
    const key = out.dataset.out;
    const fmt = FORMAT[key];
    out.textContent = fmt ? fmt(settings[key]) : String(settings[key]);
  }
  for (const btn of document.querySelectorAll('[data-seg="fps"] button')) {
    btn.classList.toggle('active', Number(btn.dataset.value) === settings.fps);
  }
  const enabled = !!settings.enabled;
  statusText.textContent = enabled ? '运行中' : '已暂停';
  statusChip.classList.toggle('paused', !enabled);
  document.body.classList.toggle('is-paused', !enabled);
  fpsEl.textContent = enabled ? (lastFps == null ? '--' : String(lastFps)) : '--';
  renderFullscreenButton();
  renderMonitors();
}

/* ---------------- 全屏展示（底部功能按钮） ---------------- */

function renderFullscreenButton() {
  if (!fullscreenBtn) return;
  const on = !!settings.fullscreenMode;
  fullscreenBtn.classList.toggle('on', on);
  fullscreenBtn.title = on
    ? '点击关闭全屏展示，回到任务栏上沿的一条雪'
    : '雪花铺满整块屏幕，也会落在打开的窗口上';
  fullscreenBtn.lastChild.textContent = on ? '退出全屏' : '全屏展示';
}

function setFullscreenMode(on, { toastOn = true } = {}) {
  if (settings.fullscreenMode === on) return;
  settings.fullscreenMode = on;
  commit();
  if (toastOn) toast(on ? '已开启全屏展示' : '已关闭全屏展示');
}

function openFullscreenConfirm() {
  if (!confirmDialog) {
    setFullscreenMode(true);
    return;
  }
  confirmDialog.hidden = false;
  confirmOk?.focus();
}

function closeFullscreenConfirm() {
  if (confirmDialog) confirmDialog.hidden = true;
  fullscreenBtn?.focus();
}

let persistTimer = 0;
function schedulePersist() {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    saveSettings(settings);
    bus.postMessage({ type: 'settings', settings });
    pushOverlayLayout();
  }, 140);
}

function commit() {
  settings = normalizeSettings(settings);
  applyEngineSettings();
  syncUI();
  schedulePersist();
}

function bindEvents() {
  for (const el of document.querySelectorAll('input[type="range"][data-key]')) {
    el.addEventListener('input', () => {
      settings[el.dataset.key] = Number(el.value);
      commit();
    });
  }
  for (const el of document.querySelectorAll('input[type="checkbox"][data-key]')) {
    el.addEventListener('change', () => {
      settings[el.dataset.key] = el.checked;
      commit();
    });
  }
  for (const btn of document.querySelectorAll('[data-seg="fps"] button')) {
    btn.addEventListener('click', () => {
      settings.fps = Number(btn.dataset.value);
      commit();
    });
  }

  autostartToggle?.addEventListener('change', () => {
    updateAutostart(autostartToggle.checked);
  });

  document.getElementById('resetBtn').addEventListener('click', () => {
    engine.resetSnow();
    bus.postMessage({ type: 'command', command: 'reset' });
    toast('积雪已重置');
  });

  document.getElementById('dozerBtn').addEventListener('click', () => {
    const started = engine.triggerDozer();
    bus.postMessage({ type: 'command', command: 'dozer' });
    toast(started ? '推土机已出动' : '推土机正在作业中');
  });

  document.getElementById('decorResetBtn').addEventListener('click', () => {
    engine.respawnDecor();
    bus.postMessage({ type: 'command', command: 'respawnDecor' });
    toast('装饰已重新随机');
  });

  document.getElementById('monitorRefreshBtn')?.addEventListener('click', () => {
    refreshMonitors();
    toast('已重新检测显示器');
  });

  // 底部「全屏展示」：开启前先弹性能提示
  fullscreenBtn?.addEventListener('click', () => {
    if (!canUseTauri) {
      toast('浏览器预览模式下不可用');
      return;
    }
    if (settings.fullscreenMode) {
      setFullscreenMode(false);
      return;
    }
    openFullscreenConfirm();
  });
  confirmOk?.addEventListener('click', () => {
    closeFullscreenConfirm();
    setFullscreenMode(true);
  });
  confirmCancel?.addEventListener('click', closeFullscreenConfirm);
  confirmDialog?.addEventListener('pointerdown', (event) => {
    if (event.target === confirmDialog) closeFullscreenConfirm();
  });

  // 预览里也可以直接点雪球试爆开效果
  flakeCanvas.addEventListener('pointerdown', (event) => {
    const hit = engine.pickSnowball(event.offsetX, event.offsetY);
    if (hit) engine.burstSnowball(hit);
  });

  const hide = async () => {
    if (!canUseTauri) {
      toast('浏览器预览模式下不可用');
      return;
    }
    try {
      await invoke('hide_settings');
    } catch (err) {
      console.warn(err);
      toast('隐藏失败');
    }
  };
  document.getElementById('hideBtn').addEventListener('click', hide);
  document.getElementById('hideBtnBottom').addEventListener('click', hide);

  document.getElementById('quitBtn').addEventListener('click', async () => {
    if (!canUseTauri) {
      toast('浏览器预览模式下不可用');
      return;
    }
    try {
      await invoke('quit_app');
    } catch (err) {
      console.warn(err);
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (confirmDialog && !confirmDialog.hidden) {
        closeFullscreenConfirm();
        return;
      }
      hide();
    }
  });

  bus.onmessage = (event) => {
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'settings') {
      settings = normalizeSettings(msg.settings);
      applyEngineSettings();
      syncUI();
    } else if (msg.type === 'command') {
      if (msg.command === 'reset') engine.resetSnow();
      else if (msg.command === 'dozer') engine.triggerDozer();
      else if (msg.command === 'respawnDecor') engine.respawnDecor();
    }
  };

  window.addEventListener('storage', (event) => {
    if (event.key !== SETTINGS_KEY || !event.newValue) return;
    try {
      settings = normalizeSettings(JSON.parse(event.newValue));
      applyEngineSettings();
      syncUI();
    } catch {
      /* ignore */
    }
  });

  const listen = tauri?.event?.listen;
  listen?.('snowbar:settings-hidden', () => {
    windowHidden = true;
    document.body.classList.add('window-hidden');
    engine.stop(true);
  });
  listen?.('snowbar:settings-shown', () => {
    windowHidden = false;
    document.body.classList.remove('window-hidden');
    if (settings.enabled) engine.start();
    refreshMonitors();
    loadAutostart();
  });
  // 显示器插拔 / 分辨率变化：Rust 会带着最新快照广播
  listen?.('snowbar:monitors-changed', (event) => {
    const snap = event.payload;
    if (snap && Array.isArray(snap.monitors) && snap.monitors.length) {
      monitorSnapshot = snap;
      renderMonitors();
    } else {
      refreshMonitors();
    }
  });

  document.addEventListener('contextmenu', (event) => event.preventDefault());
  document.addEventListener('dragstart', (event) => event.preventDefault());
}

async function boot() {
  // 开机自启拉起来时 Rust 已经隐藏了设置窗口，这里同步一次状态：不跑预览
  if (canUseTauri) {
    try {
      if (await invoke('started_with_autostart')) windowHidden = true;
    } catch (err) {
      console.warn('started_with_autostart failed', err);
    }
  }
  bindEvents();
  syncUI();
  renderMonitors();
  await pushOverlayLayout(true);
  await refreshMonitors();
  await loadAutostart();
  try {
    await engine.loadAssets();
  } catch (err) {
    console.error(err);
    toast('素材加载失败');
  }
  applyEngineSettings();
  if (!windowHidden) engine.start();
}

window.addEventListener('beforeunload', () => engine.destroy());
boot();
