/* 设置项定义、校验与持久化（两个窗口共享 localStorage） */

export const SETTINGS_KEY = 'snowbar.settings.v2';
export const CHANNEL_NAME = 'snowbar.channel.v2';

export const DEFAULT_SETTINGS = Object.freeze({
  enabled: true,
  /** 覆盖层所在显示器；空字符串 = 自动跟随主显示器 */
  monitorKey: '',
  /** 雪景是否置顶：开着永远在最上层，关掉回到最底层、会被其他窗口覆盖 */
  alwaysOnTop: true,
  fps: 60,
  flakeCount: 360,
  fallSpeed: 1,
  wind: 0.18,
  accumulation: 0.55,
  maxSnow: 15,
  opacity: 0.94,
  dozerEnabled: true,
  dozerInterval: 22,
  dozerSpeed: 1,
  /** 是否手动加油：开启后油箱会慢慢耗尽、停下等人加满；关闭则推土机一直运行 */
  dozerManualRefuel: true,
  /** 全屏展示：雪花铺满整块屏幕，也会落在打开的窗口上 */
  fullscreenMode: false,
  decorEnabled: true,
  /** 圣诞树数量（单独设置，最多 30 棵） */
  treeCount: 4,
  /** 圣诞树以外的装饰数量（雪人 / 房子 / 礼物 / 姜饼人 / 拐杖糖 / 彩灯） */
  decorCount: 5,
  overlayHeight: 100,
});

const LIMITS = {
  flakeCount: [20, 700],
  fallSpeed: [0.3, 2.5],
  wind: [-1, 1],
  accumulation: [0, 1],
  maxSnow: [8, 45],
  opacity: [0.4, 1],
  dozerInterval: [8, 120],
  dozerSpeed: [0.4, 2.2],
  treeCount: [0, 30],
  decorCount: [0, 30],
  overlayHeight: [80, 160],
};

const num = (value, fallback, min, max) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
};

export function normalizeSettings(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const out = { ...DEFAULT_SETTINGS };
  out.enabled = src.enabled !== false;
  out.fps = Number(src.fps) === 30 ? 30 : 60;
  // 显示器用设备名（\\.\DISPLAY1）做稳定 key；空字符串表示跟随主显示器
  out.monitorKey = typeof src.monitorKey === 'string' ? src.monitorKey.slice(0, 128) : '';
  for (const [key, [min, max]] of Object.entries(LIMITS)) {
    out[key] = num(src[key], DEFAULT_SETTINGS[key], min, max);
  }
  out.flakeCount = Math.round(out.flakeCount);
  out.treeCount = Math.round(out.treeCount);
  out.decorCount = Math.round(out.decorCount);
  out.maxSnow = Math.round(out.maxSnow);
  out.overlayHeight = Math.round(out.overlayHeight);
  out.alwaysOnTop = src.alwaysOnTop !== false;
  out.dozerEnabled = src.dozerEnabled !== false;
  out.dozerManualRefuel = src.dozerManualRefuel !== false;
  out.fullscreenMode = src.fullscreenMode === true;
  out.decorEnabled = src.decorEnabled !== false;
  return out;
}

export function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return normalizeSettings({});
    return normalizeSettings(JSON.parse(raw));
  } catch {
    return normalizeSettings({});
  }
}

export function saveSettings(settings) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    /* localStorage 不可用时静默降级 */
  }
}
