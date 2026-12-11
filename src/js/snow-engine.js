/**
 * SnowEngine —— 像素风任务栏雪景渲染引擎（v3：吸附任务栏 + 高清精灵 + 可点击雪球）
 *
 * 分层：
 *  - 低分辨率像素画布（PIX=2）：只画积雪地形；
 *  - 全分辨率画布：画高清树/雪人、推土机、雪球、雪雾和真实雪花。
 *
 * 坐标：
 *  - 积雪高度图 / 推土机 / 装饰位置用美术像素坐标；
 *  - 装饰绘制、雪花、雪球、雪雾用 CSS 像素坐标。
 */
import { normalizeSettings } from './store.js';

const PIX = 2;
const TAU = Math.PI * 2;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const rand = (a, b) => a + Math.random() * (b - a);
const hash = (n) => {
  const s = Math.sin(n * 12.9898) * 43758.5453;
  return s - Math.floor(s);
};

/** 圆角矩形路径（进度条的胶囊 / 圆柱外形用；不用 roundRect 以兼容旧 WebView2） */
function roundedRectPath(ctx, x, y, w, h, radius) {
  const r = Math.max(0, Math.min(radius, Math.min(w, h) / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/**
 * 雪面本身的起伏（美术像素）：几组低频雪脊叠在一起，雪线不是一条干净的直线。
 * 物理高度图和重置积雪共用，避免两处公式走样。
 */
const crustAt = (x) => Math.max(
  0,
  0.55
    + Math.sin(x * 0.019 + 0.8) * 0.9
    + Math.sin(x * 0.045 + 2.6) * 0.55
    + Math.sin(x * 0.093 + 2.1) * 0.25
    + Math.sin(x * 0.29 + 1.1) * 0.12
    + hash(x * 3.1) * 0.1,
);

/**
 * 装饰素材池：每一项自带显示高度（CSS px），由 scripts/prepare-decor.mjs 生成 2 倍图。
 * 圣诞树单独一个池子：数量由 settings.treeCount 单独控制（最多 30 棵）。
 */
const ASSETS = {
  trees: [
    { src: 'assets/decor/xmas-tree-1.png', hCss: 76 },
    { src: 'assets/decor/xmas-tree-2.png', hCss: 76 },
    { src: 'assets/decor/tree-99.png', hCss: 56 },
    { src: 'assets/decor/tree-layer5.png', hCss: 56 },
    { src: 'assets/decor/tree-11.png', hCss: 56 },
    { src: 'assets/decor/tree-22.png', hCss: 56 },
  ],
  snowmen: [
    { src: 'assets/decor/snowman-2220.png', hCss: 44 },
    { src: 'assets/decor/snowman-1-0.png', hCss: 44 },
    { src: 'assets/decor/snowman-0.png', hCss: 44 },
    { src: 'assets/decor/snowman-7770.png', hCss: 44 },
    { src: 'assets/decor/snowman-5.png', hCss: 44 },
    { src: 'assets/decor/snowman-6.png', hCss: 44 },
    { src: 'assets/decor/snowman-7.png', hCss: 44 },
    { src: 'assets/decor/snowman-8.png', hCss: 44 },
    { src: 'assets/decor/snowman-9.png', hCss: 44 },
  ],
  houses: [
    { src: 'assets/decor/house-21.png', hCss: 60 },
    { src: 'assets/decor/house-55.png', hCss: 60 },
    { src: 'assets/decor/house-3.png', hCss: 62 },
    { src: 'assets/decor/house-4.png', hCss: 62 },
    { src: 'assets/decor/house-5.png', hCss: 62 },
  ],
  gifts: [
    { src: 'assets/decor/gift-1.png', hCss: 34 },
    { src: 'assets/decor/gift-2.png', hCss: 36 },
    { src: 'assets/decor/gift-3.png', hCss: 34 },
    { src: 'assets/decor/gift-4.png', hCss: 38 },
  ],
  cookies: [
    { src: 'assets/decor/cookie-1.png', hCss: 34 },
    { src: 'assets/decor/cookie-2.png', hCss: 36 },
  ],
  canes: [
    { src: 'assets/decor/cane-1.png', hCss: 32 },
    { src: 'assets/decor/cane-2.png', hCss: 32 },
  ],
  // 每组彩灯两帧（亮 / 暗），由 drawDecorItem 按 LIGHT_FPS 轮播
  lights: [
    { frames: ['assets/decor/lights-1-1.png', 'assets/decor/lights-1-2.png'], hCss: 42 },
    { frames: ['assets/decor/lights-2-1.png', 'assets/decor/lights-2-2.png'], hCss: 42 },
  ],
};
const DOZER_ASSET = 'assets/dozer.png';
/** 没油停车时出现在推土机顶部的加油站图标（用户提供的透明 PNG，scripts/prepare-fuel.mjs 预处理） */
const FUEL_ASSET = 'assets/fuel-station.png';

/** 素材池 → 装饰类别（雪人会上下跳，其它保持静止） */
const POOL_KIND = {
  trees: 'tree',
  snowmen: 'snowman',
  houses: 'house',
  gifts: 'gift',
  cookies: 'cookie',
  canes: 'cane',
  lights: 'light',
};

const DOZER_W = 48;
const DOZER_H = 30;
const DOZER_BLADE_ART = DOZER_W / (2 * PIX) - 1;

/* ---------------- 推土机油耗 ---------------- */

/**
 * 满油能连续工作多久（分钟）：每次加满油在 [MIN, MAX] 之间随机。
 * 想快速看到「没油停车 → 按住加油枪 3 秒」的效果，把这两个数改小即可（比如 1 和 2）。
 */
const DOZER_FUEL_MIN_MINUTES = 30;
const DOZER_FUEL_MAX_MINUTES = 180;
/** 按住加油枪多久能加满（秒） */
const FUEL_HOLD_SECONDS = 1;
/** 加油站图标的显示宽度（CSS 像素）：小图标，立在车顶 */
const FUEL_ICON_W = 20;
/** 加油站图标每 0.5 秒在上下两帧之间跳一次（2 帧/秒） */
const FUEL_ICON_BOB = 2.2;
/**
 * 每次出动至少带这么多秒的油：油量跨趟保留，避免上一趟刚好剩 0.1 秒、
 * 下一趟刚露头就停在屏幕边缘。最多只补 20 秒，对 120–300 分钟的总时长没有影响。
 */
const DOZER_MIN_TRIP_FUEL = 20;

/**
 * 圣诞树：数量单独设置（0–30 棵），每棵的品种 / 大小 / 朝向 / 位置都随机。
 * 尺寸档位只是“随机浮动”，真正的高度还会被槽位宽度压一压，保证 30 棵都能站出来。
 */
const TREE_KIND = { pool: 'trees', kind: 'tree', scales: [0.84, 0.92, 1.0, 1.08] };

/**
 * 其它装饰：雪人 / 小房子 / 礼物 / 姜饼人 / 拐杖糖 / 彩灯串，
 * 各自的权重与尺寸档位（小 / 中 / 大）。
 */
const OTHER_KINDS = [
  { kind: 'snowman', pool: 'snowmen', weight: 26, scales: [0.7, 0.85, 1.0, 1.16, 1.34] },
  { kind: 'house', pool: 'houses', weight: 18, scales: [0.72, 0.86, 1.0, 1.12] },
  { kind: 'gift', pool: 'gifts', weight: 24, scales: [0.78, 0.92, 1.06, 1.2] },
  { kind: 'cookie', pool: 'cookies', weight: 14, scales: [0.8, 0.95, 1.1, 1.25] },
  { kind: 'cane', pool: 'canes', weight: 10, scales: [0.8, 1.0, 1.2] },
  { kind: 'light', pool: 'lights', weight: 8, scales: [0.85, 1.0, 1.15] },
];
const OTHER_WEIGHT_TOTAL = OTHER_KINDS.reduce((sum, k) => sum + k.weight, 0);
/** 彩灯串轮播帧率：每组两帧，每秒切 2 帧（每 0.5 秒一帧） */
const LIGHT_FPS = 2;
/**
 * 推土机与雪球共用的落地基线：距覆盖层最底部的留白（CSS 像素）。
 * 它们不参与积雪高度图，永远贴着最底部走，不会被雪堆顶起来。
 */
const GROUND_INSET = 1;
/**
 * 雪花落地时的堆积核（美术像素列，7 列，和为 1）：
 * 一片雪花把周围一小片雪面一起垫高，雪面才不会长成一列列的尖刺。
 */
const DEPOSIT_KERNEL = [0.05, 0.11, 0.19, 0.3, 0.19, 0.11, 0.05];
/**
 * 雪球：出生时很小，随推土机推雪的距离一点点滚大。
 * 单位都是 CSS 像素 / 每秒。
 * r 是半径：SNOWBALL_MAX = 32 → 最大直径 64px（旧版 16 → 直径 32px）。
 */
const SNOWBALL_START = 2.2;
const SNOWBALL_MAX = 32;
// 参考推速（dozerSpeed = 1，默认档）下 2.2 → 32px 约需 23 秒；
// 推得越快，单位时间滚过的雪越多，球长得越快（按推速等比缩放）。
const SNOWBALL_GROW = 1.3;
const SNOWBALL_GROW_REF_SPEED = 35;

/** 从档位表里随机取一个缩放到素材上 */
const pickScale = (scales) => scales[(Math.random() * scales.length) | 0];

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ img, w: img.naturalWidth, h: img.naturalHeight });
    img.onerror = () => reject(new Error(`无法加载素材: ${src}`));
    img.src = src;
  });
}

/** 预渲染柔和雪花 */
function makeSoftDot(size = 64, soft = false) {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const g = c.getContext('2d');
  const r = size / 2;
  const grad = g.createRadialGradient(r, r, 0, r, r, r);
  if (soft) {
    grad.addColorStop(0, 'rgba(255,255,255,0.55)');
    grad.addColorStop(0.4, 'rgba(255,255,255,0.28)');
    grad.addColorStop(0.75, 'rgba(230,245,255,0.08)');
    grad.addColorStop(1, 'rgba(230,245,255,0)');
  } else {
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.2, 'rgba(255,255,255,0.96)');
    grad.addColorStop(0.5, 'rgba(236,248,255,0.5)');
    grad.addColorStop(1, 'rgba(236,248,255,0)');
  }
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  return c;
}

/** 蓬松雪团：几颗柔光错位叠在一起，轮廓不是一个完美的圆 */
function makeClumpSprite(size = 72) {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const g = c.getContext('2d');
  const blobs = [
    [0.5, 0.52, 0.38, 0.92],
    [0.35, 0.42, 0.25, 0.72],
    [0.63, 0.4, 0.23, 0.66],
    [0.55, 0.66, 0.25, 0.58],
    [0.42, 0.64, 0.18, 0.5],
  ];
  for (const [bx, by, br, alpha] of blobs) {
    const x = bx * size;
    const y = by * size;
    const grad = g.createRadialGradient(x, y, 0, x, y, br * size);
    grad.addColorStop(0, `rgba(255,255,255,${alpha})`);
    grad.addColorStop(0.5, `rgba(255,255,255,${alpha * 0.55})`);
    grad.addColorStop(1, 'rgba(236,248,255,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, size, size);
  }
  return c;
}

/**
 * 雪面肌理贴图：一层可以无缝平铺的柔光噪声，用 source-atop 染在雪毯上。
 * 比每个像素随机撒点更像“被风吹过的雪面”，也不会出现竖条纹。
 */
function makeSnowTexture(size = 128) {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const g = c.getContext('2d');
  const img = g.createImageData(size, size);
  const d = img.data;
  const tau = TAU;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      // 几组整数周期的正弦叠加 → 平铺无缝
      const n = (
        Math.sin(tau * (3 * u + 0.12)) * Math.cos(tau * (2 * v + 0.06)) * 0.42
        + Math.sin(tau * (7 * u + 0.63)) * Math.cos(tau * (5 * v + 0.31)) * 0.24
        + Math.sin(tau * (13 * u + 0.27)) * Math.cos(tau * (9 * v + 0.71)) * 0.14
      );
      const i = (y * size + x) * 4;
      if (n > 0) {
        // 亮斑
        d[i] = 255;
        d[i + 1] = 255;
        d[i + 2] = 255;
        d[i + 3] = Math.round(Math.min(0.22, n * 0.2) * 255);
      } else {
        // 冷色暗斑
        d[i] = 132;
        d[i + 1] = 170;
        d[i + 2] = 210;
        d[i + 3] = Math.round(Math.min(0.2, -n * 0.18) * 255);
      }
    }
  }
  g.putImageData(img, 0, 0);
  return c;
}

/**
 * 推土机尾气：一团柔和的灰蓝色烟气，中心偏实、边缘完全透明。
 * 多个烟团叠在一起、边升边扩散，就是一股向上飘的尾气。
 */
function makeSmokePuff(size = 64) {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const g = c.getContext('2d');
  const blobs = [
    [0.5, 0.52, 0.42, 0.95],
    [0.36, 0.45, 0.26, 0.62],
    [0.63, 0.44, 0.24, 0.56],
    [0.52, 0.64, 0.22, 0.5],
  ];
  for (const [bx, by, br, alpha] of blobs) {
    const x = bx * size;
    const y = by * size;
    const grad = g.createRadialGradient(x, y, 0, x, y, br * size);
    grad.addColorStop(0, `rgba(202, 213, 226, ${alpha})`);
    grad.addColorStop(0.55, `rgba(184, 199, 216, ${alpha * 0.72})`);
    grad.addColorStop(0.82, `rgba(168, 186, 206, ${alpha * 0.28})`);
    grad.addColorStop(1, 'rgba(160, 178, 198, 0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, size, size);
  }
  return c;
}

/** 六角雪花：近景大雪花偶尔用；尺寸很小时就是一颗带光晕的亮点 */
function makeCrystalSprite(size = 96) {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const g = c.getContext('2d');
  const r = size / 2;

  const halo = g.createRadialGradient(r, r, 0, r, r, r * 0.92);
  halo.addColorStop(0, 'rgba(255,255,255,0.8)');
  halo.addColorStop(0.42, 'rgba(255,255,255,0.3)');
  halo.addColorStop(1, 'rgba(240,250,255,0)');
  g.fillStyle = halo;
  g.fillRect(0, 0, size, size);

  g.translate(r, r);
  g.lineCap = 'round';
  g.strokeStyle = 'rgba(255,255,255,0.9)';
  for (let i = 0; i < 6; i++) {
    g.save();
    g.rotate((TAU * i) / 6);
    g.lineWidth = size * 0.048;
    g.beginPath();
    g.moveTo(0, 0);
    g.lineTo(0, -r * 0.62);
    g.stroke();
    g.lineWidth = size * 0.032;
    for (const [at, len] of [[0.4, 0.17], [0.57, 0.12]]) {
      const y = -r * 0.62 * at;
      g.beginPath();
      g.moveTo(0, y);
      g.lineTo(-r * len, y + r * len * 0.72);
      g.moveTo(0, y);
      g.lineTo(r * len, y + r * len * 0.72);
      g.stroke();
    }
    g.restore();
  }
  return c;
}

export class SnowEngine {
  constructor(canvas, options = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: true, desynchronized: true });
    this.flakeCanvas = options.flakeCanvas || null;
    this.fctx = null;
    // 树/礼物/雪人… 装饰素材独占一层（在推土机下面）
    this.decorCanvas = options.decorCanvas || null;
    this.decorCtx = null;
    // 推土机独占一层（在素材上面、雪花下面）
    this.dozerCanvas = options.dozerCanvas || null;
    this.dctx = null;
    this.preview = !!options.preview;
    this.onFps = options.onFps || null;
    this.densityScale = options.densityScale ?? 1;
    this.decorScale = options.decorScale ?? 1;

    this.settings = normalizeSettings({});
    this.sprites = null;
    this.ready = false;
    this.running = false;
    this.raf = 0;
    this.lastFrameTs = 0;
    this.frameAcc = 0;
    this.fpsWindowTs = 0;
    this.fpsFrames = 0;
    this.time = 0;

    this.W = 0;
    this.H = 0;
    this.cssW = 0;
    this.cssH = 0;
    this.dpr = 1;
    /** 积雪画布分辨率（CSS 像素）与每列雪面顶端坐标缓存 */
    this.SW = 0;
    this.SH = 0;
    this.snowTops = null;
    this.heights = null;
    this.crust = null;

    this.flakes = [];
    this.spray = [];
    this.splashes = [];
    this.bursts = [];
    this.smoke = [];
    this.decorList = [];
    this.snowballs = [];
    /** 全屏展示：雪花铺满整块屏幕 */
    this.fullscreen = false;
    /** 雪地表面的闪光点（模拟雪晶反光），随积雪表面一起刷新 */
    this.sparkles = [];
    this.sparkleAcc = 0;
    this.dozer = null;
    this.ballSeq = 0;
    this.dozerCooldown = this.preview ? 4.5 : 10;
    this.smokeTimer = 0;
    /** 行走时履带两侧飞溅的发射计时（和铲刀前的大飞溅分开计时） */
    this.trackSprayTimer = 0;
    this.decorTimer = 0;

    this.softDot = makeSoftDot(64);
    this.softBlur = makeSoftDot(64, true);
    this.softClump = makeClumpSprite(72);
    this.crystal = makeCrystalSprite(96);
    this.snowTexture = makeSnowTexture(128);
    this.smokePuff = makeSmokePuff(64);
    /** 雪面肌理在积雪画布上的平铺模式（resize 时创建） */
    this.snowPattern = null;
    /** 雪面细节噪声 / 贴地阴影渐变（resize 时按画布尺寸重建） */
    this.detail = null;
    this.snowDepth = null;

    // 履带滚动效果：蒙版 + 一张动态履带贴图（尺寸和推土机素材一致）
    this.trackMask = null;
    this.treadCanvas = null;
    this.treadCtx = null;
    this.treadPhase = 0;

    /* ---- 推土机油耗 / 加油 ---- */
    /**
     * 当前油箱剩余运行时间（秒）。推土机离场后保留，只有加满油才会重置，
     * 所以一箱油是跨越多趟作业慢慢用掉的。null = 还没初始化。
     */
    this.dozerFuel = null;
    /** 加油枪显示尺寸（loadAssets 后按素材比例算高度） */
    this.fuelIconW = FUEL_ICON_W;
    this.fuelIconH = FUEL_ICON_W * 0.58;
    /** 鼠标是否悬停在加油枪上（JS 指针事件写入，用来画一圈光晕） */
    this.fuelHover = false;
    /** 是否正按住加油枪，以及已经按住的秒数 */
    this.fuelHolding = false;
    this.fuelHold = 0;
    /** 进度条当前显示值（0–1，松开后快速回落） */
    this.fuelBar = 0;

    this.frame = this.frame.bind(this);
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this.canvas);
    this.onVisibility = () => {
      if (document.hidden) this.suspend();
      else if (this.settings.enabled) this.start();
    };
    this.onWindowResize = () => this.resize();
    document.addEventListener('visibilitychange', this.onVisibility);
    window.addEventListener('resize', this.onWindowResize);
  }

  async loadAssets() {
    const poolNames = Object.keys(ASSETS);
    const [pools, dozer, fuel] = await Promise.all([
      Promise.all(
        poolNames.map(async (name) => {
          const list = await Promise.all(
            ASSETS[name].map(async (item) => {
              // 彩灯串的一个素材条目带多帧；其它装饰只有一张图
              const sources = item.frames || [item.src];
              const frames = await Promise.all(sources.map((src) => loadImage(src)));
              return { ...frames[0], frames, hCss: item.hCss, kind: POOL_KIND[name] };
            }),
          );
          return [name, list];
        }),
      ),
      loadImage(DOZER_ASSET),
      loadImage(FUEL_ASSET),
    ]);
    this.sprites = Object.fromEntries(pools);
    this.sprites.dozer = dozer;
    this.sprites.fuel = fuel;
    this.fuelIconH = FUEL_ICON_W * (fuel.h / fuel.w);
    // 履带蒙版：从推土机素材里挑出深灰色的履带像素，用来画“转动的履带”
    this.trackMask = this.buildTrackMask(dozer.img);
    if (this.trackMask) {
      this.treadCanvas = document.createElement('canvas');
      this.treadCanvas.width = this.trackMask.width;
      this.treadCanvas.height = this.trackMask.height;
      this.treadCtx = this.treadCanvas.getContext('2d');
    }
    this.ready = true;
    if (this.heights) this.placeInitialDecor();
  }

  /**
   * 履带蒙版：只保留素材下半部分（推土机履带带）里的深灰像素，
   * 黄色的车身、右边的铲刀都不参与，这样履带动画不会画到别处。
   */
  buildTrackMask(img) {
    try {
      const w = img.naturalWidth || img.width;
      const h = img.naturalHeight || img.height;
      if (!w || !h) return null;
      const src = document.createElement('canvas');
      src.width = w;
      src.height = h;
      const sg = src.getContext('2d', { willReadFrequently: true });
      sg.drawImage(img, 0, 0);
      const data = sg.getImageData(0, 0, w, h).data;

      const mask = document.createElement('canvas');
      mask.width = w;
      mask.height = h;
      const mg = mask.getContext('2d');
      const out = mg.createImageData(w, h);
      const y0 = Math.round(h * 0.58);
      const x1 = Math.round(w * 0.84);
      for (let y = y0; y < h; y++) {
        for (let x = 0; x < x1; x++) {
          const i = (y * w + x) * 4;
          if (data[i + 3] < 120) continue;
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          const lum = 0.299 * r + 0.587 * g + 0.114 * b;
          const spread = Math.max(r, g, b) - Math.min(r, g, b);
          if (lum > 155 || spread > 46) continue;
          out.data[i] = 255;
          out.data[i + 1] = 255;
          out.data[i + 2] = 255;
          out.data[i + 3] = 255;
        }
      }
      mg.putImageData(out, 0, 0);
      return mask;
    } catch (err) {
      console.warn('履带蒙版生成失败（不影响推土机绘制）', err);
      return null;
    }
  }

  setSettings(raw) {
    const prev = this.settings;
    const next = normalizeSettings(raw);
    this.settings = next;

    if (next.maxSnow < prev.maxSnow && this.heights) {
      const cap = this.maxSnowArt();
      for (let i = 0; i < this.heights.length; i++) {
        if (this.heights[i] > cap) this.heights[i] = cap;
      }
    }

    if (!next.decorEnabled) {
      clearTimeout(this.decorTimer);
      this.decorTimer = 0;
      this.decorList.length = 0;
    } else if (
      !prev.decorEnabled
      || next.treeCount !== prev.treeCount
      || next.decorCount !== prev.decorCount
    ) {
      // 数量变化：等滑块停下来再整体重排（30 棵树也要重新分槽位）
      this.scheduleDecorRespawn(120);
    }

    if (!next.dozerEnabled && this.dozer) {
      this.detachDozerBall(this.dozer);
      this.dozer = null;
      this.resetFuelHold();
    }

    // 手动加油关掉 = 推土机一直运行：正停着等油的车立刻满油继续干活
    if (!next.dozerManualRefuel) {
      this.resetFuelHold();
      if (this.dozer && this.dozer.phase === 'empty') this.refuelDozer(this.dozer, true);
    } else if (!prev.dozerManualRefuel) {
      this.ensureDozerFuel();
    }

    this.ensureFlakes();
    if (next.enabled) this.start();
    else this.stop(true);
  }

  start() {
    if (!this.ready || this.running || !this.settings.enabled) return;
    this.running = true;
    this.lastFrameTs = 0;
    this.frameAcc = 0;
    this.fpsWindowTs = performance.now();
    this.fpsFrames = 0;
    this.raf = requestAnimationFrame(this.frame);
  }

  suspend() {
    if (!this.running) return;
    cancelAnimationFrame(this.raf);
    this.running = false;
  }

  stop(clear = false) {
    this.suspend();
    if (clear) {
      if (this.ctx && this.SW) this.ctx.clearRect(0, 0, this.SW, this.SH);
      if (this.decorCtx && this.cssW) this.decorCtx.clearRect(0, 0, this.cssW, this.cssH);
      if (this.dctx && this.cssW) this.dctx.clearRect(0, 0, this.cssW, this.cssH);
      if (this.fctx && this.cssW) this.fctx.clearRect(0, 0, this.cssW, this.cssH);
    }
  }

  destroy() {
    this.stop(true);
    clearTimeout(this.decorTimer);
    this.resizeObserver.disconnect();
    document.removeEventListener('visibilitychange', this.onVisibility);
    window.removeEventListener('resize', this.onWindowResize);
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const cssW = Math.max(1, rect.width);
    const cssH = Math.max(1, rect.height);
    const W = Math.max(8, Math.round(cssW / PIX));
    const H = Math.max(8, Math.round(cssH / PIX));
    const same = W === this.W && H === this.H && this.heights
      && Math.abs(cssW - this.cssW) < 0.5 && Math.abs(cssH - this.cssH) < 0.5;
    if (same) return;

    const prevW = this.W;
    const prevHeights = this.heights;

    this.cssW = cssW;
    this.cssH = cssH;
    this.W = W;
    this.H = H;
    // 积雪画布按 CSS 像素分辨率绘制（物理高度图仍是 2px 的美术网格）：
    // 轮廓和明暗都能细到 1px，比整块 2px 色块细腻得多。
    const SW = Math.max(16, Math.round(cssW));
    const SH = Math.max(16, Math.round(cssH));
    this.SW = SW;
    this.SH = SH;
    this.snowTops = new Int32Array(SW);
    this.canvas.width = SW;
    this.canvas.height = SH;
    this.ctx.imageSmoothingEnabled = false;

    if (this.flakeCanvas || this.dozerCanvas || this.decorCanvas) {
      // 全屏时画布本来就很大，不再按 DPR 放大，省一大截填充像素
      const dpr = this.fullscreen ? 1 : clamp(window.devicePixelRatio || 1, 1, 2.5);
      this.dpr = dpr;
      if (this.decorCanvas) this.decorCtx = this.prepareHiDpi(this.decorCanvas, dpr);
      if (this.dozerCanvas) this.dctx = this.prepareHiDpi(this.dozerCanvas, dpr);
      if (this.flakeCanvas) this.fctx = this.prepareHiDpi(this.flakeCanvas, dpr);
    }

    const heights = new Float32Array(W);
    const crust = new Float32Array(W);
    const detail = new Float32Array(W);
    for (let x = 0; x < W; x++) {
      const base = prevHeights && prevW === W ? prevHeights[x] : 0;
      heights[x] = base > 0
        ? base
        : 2.2 + hash(x + 7) * 1.8 + Math.sin(x * 0.05) * 0.8;
      crust[x] = crustAt(x);
      // 细节噪声：几组不同频率的正弦 + 一点伪随机，让雪面不是一条干净的
      // 正弦曲线，而是有细碎的雪脊和凹坑（振幅控制在 1 个美术像素内）
      detail[x] = (
        Math.sin(x * 0.43 + 1.3) * 0.3
        + Math.sin(x * 0.19 + 4.1) * 0.26
        + Math.sin(x * 0.91 + 0.4) * 0.14
        + (hash(x * 5.7) - 0.5) * 0.3
      );
    }
    this.heights = heights;
    this.crust = crust;
    this.detail = detail;

    // 贴地阴影：只压在最下面一段的冷色渐变（用 source-atop 只染雪毯）。
    // 雪堆得越高、雪脊越靠上，就越不受它影响，始终保持亮白。
    const depthTop = Math.max(0, SH - 44);
    const depth = this.ctx.createLinearGradient(0, depthTop, 0, SH);
    depth.addColorStop(0, 'rgba(150, 185, 220, 0)');
    depth.addColorStop(0.6, 'rgba(150, 185, 220, 0.04)');
    depth.addColorStop(0.86, 'rgba(140, 176, 212, 0.09)');
    depth.addColorStop(1, 'rgba(126, 164, 202, 0.15)');
    this.snowDepth = depth;
    this.snowPattern = this.ctx.createPattern(this.snowTexture, 'repeat');

    this.flakes = [];
    this.spray = [];
    this.splashes = [];
    this.bursts = [];
    this.smoke = [];
    this.trackSprayTimer = 0;
    this.snowballs = [];
    this.sparkles = [];
    this.sparkleAcc = 0;
    this.decorList = [];
    this.dozer = null;
    this.ensureFlakes(true);
    this.placeInitialDecor();
  }

  /** 把画布按 DPR 放大，并让绘制继续使用 CSS 像素坐标 */
  prepareHiDpi(canvas, dpr) {
    canvas.width = Math.max(1, Math.round(this.cssW * dpr));
    canvas.height = Math.max(1, Math.round(this.cssH * dpr));
    const ctx = canvas.getContext('2d', { alpha: true });
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingEnabled = true;
    return ctx;
  }

  /**
   * 落地基线（CSS 像素，从窗口顶部算）：覆盖层最底部。
   * 推土机和雪球都坐在这一条线上，和积雪高度图完全解耦。
   */
  baseY() {
    return Math.max(0, this.cssH - GROUND_INSET);
  }

  maxSnowArt() {
    return Math.max(3, Math.min(this.settings.maxSnow / PIX, this.H - 10));
  }

  pileCapArt() {
    return Math.min(this.maxSnowArt() + (this.preview ? 8 : 12), this.H - 4);
  }

  /** 视觉高度：5 列平滑（雪堆、雪坑的边缘被抹圆一些）+ 低频雪脊 + 细碎雪面噪声 */
  visualHeight(x) {
    const W = this.W;
    const i = clamp(Math.round(x), 0, W - 1);
    const g = (k) => this.heights[clamp(i + k, 0, W - 1)];
    const smooth = (g(-2) + g(-1) * 4 + g(0) * 6 + g(1) * 4 + g(2)) / 16;
    return smooth + this.crust[i] + (this.detail ? this.detail[i] : 0);
  }

  /**
   * 雪面高度（美术像素），x 用 CSS 像素：在相邻两列之间线性插值，
   * 这样在 CSS 分辨率的积雪画布上能得到光滑的 1px 轮廓。
   */
  surfaceHeightAt(xCss) {
    const W = this.W;
    const safe = clamp(xCss, 0, this.SW);
    const t = safe / PIX;
    const i = clamp(Math.floor(t), 0, W - 1);
    const f = t - i;
    const a = this.visualHeight(i);
    const b = this.visualHeight(Math.min(W - 1, i + 1));
    return a + (b - a) * f;
  }

  /* ---------------- 雪花 ---------------- */

  ensureFlakes(initial = false) {
    if (!this.W || !this.cssH) return;
    // 全屏时按屏幕高度把雪花数量放大一点，否则一整块屏幕会显得很稀
    const areaScale = this.fullscreen ? clamp(this.cssH / 640, 1, 2) : 1;
    const target = clamp(
      Math.round(this.settings.flakeCount * this.densityScale * areaScale),
      0,
      900,
    );
    while (this.flakes.length < target) this.flakes.push(this.makeFlake(initial));
    if (this.flakes.length > target) this.flakes.length = target;
  }

  randomizeFlake(f, initial = false) {
    f.depth = rand(0.35, 1.55);
    const near = f.depth > 1.18;
    const far = f.depth < 0.72;
    f.blur = near && Math.random() < 0.16;
    f.radius = f.blur
      ? rand(4.5, 7)
      : near
        ? rand(2.2, 4.6)
        : far
          ? rand(0.55, 1.0)
          : rand(1.2, 2.4);
    f.alpha = f.blur
      ? rand(0.28, 0.5)
      : near
        ? rand(0.72, 1.0)
        : far
          ? rand(0.32, 0.6)
          : rand(0.55, 0.88);
    // 近景雪花偶尔用六角晶体 / 蓬松雪团，避免所有雪花都是同一个圆点
    f.shape = 'dot';
    if (!f.blur && near) {
      const roll = Math.random();
      if (roll < 0.15) f.shape = 'crystal';
      else if (roll < 0.5) f.shape = 'clump';
    } else if (!far && !f.blur && Math.random() < 0.22) {
      f.shape = 'clump';
    }
    f.spin = f.shape === 'crystal' ? rand(-0.6, 0.6) : 0;
    f.rot = rand(0, TAU);
    f.phase = rand(0, TAU);
    f.wobble = rand(0.5, 1.7);
    f.twinkle = rand(0.6, 1.8);
    f.swayAmp = rand(0.7, 1.5);
    f.vx = 0;
    f.vy = 0;
    f.x = rand(0, this.cssW);
    f.y = initial ? rand(-this.cssH * 0.25, this.cssH) : rand(-this.cssH * 0.35, -2);
    return f;
  }

  makeFlake(initial = false) {
    return this.randomizeFlake({}, initial);
  }

  recycleFlake(f) {
    this.randomizeFlake(f, false);
  }

  /* ---------------- 装饰 ---------------- */

  /** 圣诞树数量（单独设置，滑块上限 30 棵） */
  treeTarget() {
    return Math.max(0, Math.round(this.settings.treeCount * this.decorScale));
  }

  /** 圣诞树以外的装饰数量（雪人 / 房子 / 礼物 / 姜饼人 / 拐杖糖 / 彩灯） */
  otherTarget() {
    return Math.max(0, Math.round(this.settings.decorCount * this.decorScale));
  }

  /** 数量改完等滑块停一下再整体重排，拖动滑块时不会一直重排 */
  scheduleDecorRespawn(delay = 120) {
    clearTimeout(this.decorTimer);
    this.decorTimer = setTimeout(() => {
      this.decorTimer = 0;
      this.respawnDecor();
    }, delay);
  }

  placeInitialDecor() {
    if (!this.sprites || !this.settings.decorEnabled || !this.cssW) return;
    this.decorList = [];
    // 先分槽位种树，再把其它装饰随机塞进剩下的空档
    this.spawnTrees();
    this.spawnOthers();
  }

  respawnDecor() {
    if (!this.settings.decorEnabled) return 0;
    this.decorList = [];
    this.placeInitialDecor();
    return this.decorList.length;
  }

  /**
   * 圣诞树：按数量把可用宽度切成等宽槽位，每棵在槽位里随机位置 / 品种 / 大小 / 朝向。
   * 槽位宽度同时压住单棵树的宽度，所以 30 棵也能全部站在一条任务栏上，不会互相盖住。
   */
  spawnTrees() {
    const pool = this.sprites.trees;
    const target = this.treeTarget();
    if (!pool || !pool.length || !target) return;

    const cssW = this.cssW;
    const usable = cssW * 0.97;
    const slot = usable / target;
    const start = (cssW - usable) * 0.5;

    for (let i = 0; i < target; i++) {
      const spr = pool[(Math.random() * pool.length) | 0];
      const aspect = spr.w / spr.h;
      // 单棵树的宽度不能超过槽位的 92%，高度也不能超过覆盖层
      const maxW = slot * 0.92;
      const hCss = Math.min(spr.hCss * pickScale(TREE_KIND.scales), maxW / aspect, this.cssH - 3);
      if (hCss < 12) continue;
      const wCss = hCss * aspect;
      const wobble = Math.max(0, (slot - wCss) * 0.45);
      const xCss = start + slot * (i + 0.5) + rand(-wobble, wobble);
      this.pushDecor(spr, 'tree', xCss, wCss, hCss, Math.random() < 0.5);
    }
    this.decorList.sort((a, b) => a.x - b.x);
  }

  /** 其它装饰：按权重挑类别、随机尺寸，再找一条足够宽的空档站进去 */
  spawnOthers() {
    const target = this.otherTarget();
    let spawned = 0;
    let guard = 0;
    let fails = 0;
    while (spawned < target && guard++ < target * 12 && fails < 10) {
      if (this.trySpawnOther()) {
        spawned++;
        fails = 0;
      } else {
        fails++;
      }
    }
  }

  trySpawnOther() {
    const spec = this.pickOtherKind();
    const pool = this.sprites[spec.pool];
    if (!pool || !pool.length) return false;
    const spr = pool[(Math.random() * pool.length) | 0];
    const aspect = spr.w / spr.h;
    let hCss = Math.min(spr.hCss * pickScale(spec.scales), this.cssH - 2);

    // 塞不下就一点点缩小再试：树多的时候小摆件照样能挤进来
    for (let attempt = 0; attempt < 3; attempt++) {
      if (hCss < 8) break;
      const wCss = hCss * aspect;
      // 先找完全不挡树的空档；实在没地方，就站到树前面（礼物摆在树下也很自然）
      let xCss = this.pickFreeX(wCss, false);
      if (xCss == null) xCss = this.pickFreeX(wCss, true);
      if (xCss != null) {
        this.pushDecor(spr, spec.kind, xCss, wCss, hCss, Math.random() < 0.5);
        this.decorList.sort((a, b) => a.x - b.x);
        return true;
      }
      hCss *= 0.82;
    }
    return false;
  }

  /**
   * 在已占用的空档里按宽度加权随机一个中心点；塞不下就返回 null。
   * ignoreTrees = false 时避开所有装饰，true 时只避开非树装饰（可以站在树前面）。
   */
  pickFreeX(wCss, ignoreTrees) {
    const minX = wCss * 0.5 + 1;
    const maxX = this.cssW - wCss * 0.5 - 1;
    if (maxX <= minX) return null;

    const blocked = this.decorList
      .filter((d) => !ignoreTrees || d.kind !== 'tree')
      .map((d) => {
        const c = d.x * PIX;
        const half = d.wCss * 0.5 + 1.5;
        return [c - half, c + half];
      })
      .sort((a, b) => a[0] - b[0]);

    const gaps = [];
    let cursor = minX;
    for (const [a, b] of blocked) {
      if (b <= cursor) continue;
      if (a > cursor) gaps.push([cursor, Math.min(a, maxX)]);
      if (b > cursor) cursor = b;
      if (cursor >= maxX) break;
    }
    if (cursor < maxX) gaps.push([cursor, maxX]);

    const fits = gaps.filter(([a, b]) => b - a >= wCss);
    if (!fits.length) return null;

    const total = fits.reduce((sum, [a, b]) => sum + (b - a), 0);
    let roll = Math.random() * total;
    let spot = fits[fits.length - 1];
    for (const gap of fits) {
      roll -= gap[1] - gap[0];
      if (roll <= 0) {
        spot = gap;
        break;
      }
    }
    return rand(spot[0] + wCss * 0.5, spot[1] - wCss * 0.5);
  }

  pushDecor(spr, kind, xCss, wCss, hCss, flip) {
    this.decorList.push({
      x: xCss / PIX,
      spr,
      kind,
      wCss,
      hCss,
      flip,
      bobAmp: kind === 'snowman' ? rand(1.6, 3.2) : 0,
      bobPhase: rand(0, 2),
    });
  }

  /** 按权重随机挑一类“非圣诞树”装饰（带各自的尺寸档位） */
  pickOtherKind() {
    let roll = Math.random() * OTHER_WEIGHT_TOTAL;
    for (const spec of OTHER_KINDS) {
      roll -= spec.weight;
      if (roll <= 0) return spec;
    }
    return OTHER_KINDS[0];
  }

  /** 装饰的落地基线（CSS 像素）：固定在最底部，不参与积雪高度图 */
  decorBaseY() {
    return this.cssH;
  }

  /* ---------------- 雪球 ---------------- */

  createSnowball(d) {
    if (!this.fctx) return null;
    const bladeCss = (d.x + d.dir * DOZER_BLADE_ART) * PIX;
    if (bladeCss < 0 || bladeCss > this.cssW) return null;
    // 雪球永远坐在覆盖层最底部，不跟着铲刀前的雪堆悬空
    const base = this.baseY();
    const r = SNOWBALL_START;
    const ball = {
      id: ++this.ballSeq,
      x: bladeCss + d.dir * (r + 2),
      y: base - r * 0.93,
      r,
      grow: true,
      /** 滚动角：球往前滚过的弧长 / 半径，用来让表面雪纹跟着转 */
      roll: 0,
      seed: rand(0, TAU),
    };
    this.snowballs.push(ball);
    if (this.snowballs.length > 8) this.snowballs.shift();
    return ball;
  }

  detachDozerBall(d) {
    if (d && d.ball) {
      d.ball.grow = false;
      d.ball = null;
    }
  }

  updateDozerBall(d, dt, advance = 0, speed = SNOWBALL_GROW_REF_SPEED) {
    if (d.phase !== 'push') {
      this.detachDozerBall(d);
      return;
    }
    if (!d.ball) d.ball = this.createSnowball(d);
    if (!d.ball) return;
    const bladeCss = (d.x + d.dir * DOZER_BLADE_ART) * PIX;
    // 球变大的速度与推速成正比：推得越快，单位时间滚过的雪越多，球长得越快
    const grow = SNOWBALL_GROW * (Math.max(0, speed) / SNOWBALL_GROW_REF_SPEED);
    d.ball.r = Math.min(SNOWBALL_MAX, d.ball.r + dt * grow);
    // 球心始终在铲刀正前方，半径增大时向前滚
    d.ball.x = bladeCss + d.dir * (d.ball.r + 2);
    // 球底压在最底部那条线上，不会浮在半空；球很大时也保证完整落在画布内
    d.ball.y = Math.min(
      this.baseY() - d.ball.r * 0.93,
      this.cssH - d.ball.r - 0.5,
    );
    d.ball.y = Math.max(d.ball.r + 1, d.ball.y);
    // 表面纹理随滚动转动：滚过的距离 / 半径 = 转过的角度
    if (advance) d.ball.roll += advance / Math.max(3, d.ball.r * 0.9);
  }

  /** 推土机车身（铲刀一侧内缩 4px）与雪球的圆形碰撞 */
  dozerHitsBall(d, ball) {
    if (!ball || ball.burst) return false;
    const cx = d.x * PIX;
    const bottom = this.baseY();
    const top = bottom - DOZER_H;
    // 铲刀侧内缩：正在推的球正好贴着铲刀外沿，不能算撞上
    const front = cx + d.dir * (DOZER_W / 2 - 4);
    const rear = cx - d.dir * (DOZER_W / 2);
    const left = Math.min(front, rear);
    const right = Math.max(front, rear);
    const nx = clamp(ball.x, left, right);
    const ny = clamp(ball.y, top, bottom);
    const dx = ball.x - nx;
    const dy = ball.y - ny;
    return dx * dx + dy * dy <= ball.r * ball.r;
  }

  /** 推土机碾过留在路上的雪球 → 撞爆 */
  burstBallsHitByDozer(d) {
    if (!this.snowballs.length) return;
    let hit = 0;
    for (const ball of [...this.snowballs]) {
      if (ball === d.ball) continue;
      if (!this.dozerHitsBall(d, ball)) continue;
      if (this.burstSnowball(ball)) hit++;
    }
    return hit;
  }

  getSnowballHits() {
    return this.snowballs
      .filter((b) => !b.burst)
      .map((b) => ({ x: b.x, y: b.y, r: b.r }));
  }

  /**
   * 需要接收鼠标的圆形区域（CSS 像素）：雪球 + 没油时车后的加油枪。
   * Rust 侧拿它来判断什么时候临时关闭窗口的点击穿透，鼠标才能变成手形。
   */
  getPointerHits() {
    const hits = this.getSnowballHits();
    const g = this.fuelIconGeom();
    if (g) {
      hits.push({
        x: g.cx,
        y: (g.top + g.bottom) / 2,
        r: Math.max(g.w, g.h) / 2 + 3,
      });
    }
    return hits;
  }

  pickSnowball(x, y) {
    let best = null;
    for (const b of this.snowballs) {
      if (b.burst) continue;
      const dx = x - b.x;
      const dy = y - b.y;
      const rr = b.r + 4;
      if (dx * dx + dy * dy <= rr * rr) {
        if (!best || b.r > best.r) best = b;
      }
    }
    return best;
  }

  burstSnowball(ball) {
    if (!ball || ball.burst) return false;
    ball.burst = true;
    const r = ball.r;
    // 球越大炸得越开：雪粒数量、大小、初速都随半径长
    const count = Math.round(clamp(16 + r * 1.8, 20, 78));
    const spread = 0.7 + r * 0.022;
    for (let i = 0; i < count; i++) {
      const a = rand(0, TAU);
      const speed = rand(28, 120) * spread;
      this.bursts.push({
        x: ball.x + Math.cos(a) * r * 0.3,
        y: ball.y + Math.sin(a) * r * 0.3,
        vx: Math.cos(a) * speed,
        vy: Math.sin(a) * speed - 22 - r * 0.5,
        life: rand(0.3, 0.75),
        max: 0.75,
        r: rand(0.7, 2.3) * (0.72 + r * 0.05),
        blue: Math.random() < 0.4,
      });
    }
    // 炸开时腾起一小团雪雾，让爆炸有“粉雪”的体积感
    for (let i = 0; i < 3; i++) {
      this.bursts.push({
        x: ball.x + rand(-r * 0.4, r * 0.4),
        y: ball.y + rand(-r * 0.3, r * 0.5),
        vx: rand(-45, 45),
        vy: rand(-55, -8),
        life: rand(0.45, 0.95),
        max: 0.95,
        r: rand(3, 6) * (0.6 + r * 0.05),
        dust: true,
      });
    }
    if (this.bursts.length > 700) this.bursts.splice(0, this.bursts.length - 700);

    // 碎雪落回地面：按球的大小在附近堆起一小片雪
    const ix = clamp(Math.floor(ball.x / PIX), 0, this.W - 1);
    const cap = this.pileCapArt();
    const gain = 1.1 + r * 0.075;
    for (let k = -2; k <= 2; k++) {
      const i = ix + k;
      if (i < 0 || i >= this.W) continue;
      this.heights[i] = Math.min(cap, this.heights[i] + gain * (1 - Math.abs(k) * 0.22));
    }

    const idx = this.snowballs.indexOf(ball);
    if (idx >= 0) this.snowballs.splice(idx, 1);
    // 正在被推的球被撞爆/点爆后，让推土机下一帧重新长一颗
    if (this.dozer && this.dozer.ball === ball) this.dozer.ball = null;
    return true;
  }

  updateBursts(dt) {
    for (const p of this.bursts) {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy += (p.dust ? -6 : 180) * dt;
      if (p.dust) {
        p.vx *= 1 - 2.2 * dt;
        p.vy *= 1 - 1.6 * dt;
      }
      p.life -= dt;
    }
    this.bursts = this.bursts.filter((p) => p.life > 0);
  }

  /* ---------------- 推土机 ---------------- */

  resetSnow() {
    if (!this.heights) return;
    for (let x = 0; x < this.W; x++) {
      this.heights[x] = 1.8 + hash(x + 11) * 1.6 + Math.sin(x * 0.05) * 0.7;
      this.crust[x] = crustAt(x);
    }
    this.detachDozerBall(this.dozer);
    this.dozer = null;
    this.dozerFuel = null;
    this.resetFuelHold();
    this.fuelHover = false;
    this.snowballs = [];
    this.bursts = [];
    this.spray = [];
    this.splashes = [];
    this.smoke = [];
    this.trackSprayTimer = 0;
    this.sparkles = [];
    this.sparkleAcc = 0;
    this.dozerCooldown = this.preview ? 3.5 : 10;
    for (const f of this.flakes) {
      f.x = rand(0, this.cssW);
      f.y = rand(0, this.cssH);
    }
  }

  triggerDozer(dir = 0) {
    if (!this.ready || this.dozer || !this.sprites) return false;
    this.ensureDozerFuel();
    if (this.settings.dozerManualRefuel && this.dozerFuel < DOZER_MIN_TRIP_FUEL) {
      this.dozerFuel = DOZER_MIN_TRIP_FUEL;
    }
    const spr = this.sprites.dozer;
    const d = dir === 0 ? (Math.random() < 0.5 ? 1 : -1) : Math.sign(dir);
    const startX = d > 0 ? -spr.w / 2 - 8 : this.W + spr.w / 2 + 8;
    const targetX = d > 0 ? this.W * rand(0.42, 0.78) : this.W * rand(0.22, 0.58);
    this.dozer = {
      x: startX,
      dir: d,
      targetX,
      phase: 'push',
      timer: 0,
      spr,
      ball: null,
      /** 已经干了多久（秒）：尾气浓度随它慢慢升上来 */
      work: 0,
      /** 因为没油停下时正在做什么（加满后从这里继续） */
      resumePhase: null,
    };
    return true;
  }

  /* ---------------- 油耗 / 加油 ---------------- */

  /** 随机一箱油的连续运行时长（秒） */
  fuelTankSeconds() {
    const lo = Math.min(DOZER_FUEL_MIN_MINUTES, DOZER_FUEL_MAX_MINUTES) * 60;
    const hi = Math.max(DOZER_FUEL_MIN_MINUTES, DOZER_FUEL_MAX_MINUTES) * 60;
    return rand(lo, hi);
  }

  /** 没初始化过油箱就先给一箱满油（关掉手动加油时不需要） */
  ensureDozerFuel() {
    if (!this.settings.dozerManualRefuel) return;
    if (this.dozerFuel == null) this.dozerFuel = this.fuelTankSeconds();
  }

  resetFuelHold() {
    this.fuelHolding = false;
    this.fuelHold = 0;
    this.fuelBar = 0;
  }

  /** 加油站图标的几何位置（CSS 像素）：立在推土机车顶正中，上下跳 */
  fuelIconGeom() {
    const d = this.dozer;
    if (!d || d.phase !== 'empty' || !this.sprites?.fuel) return null;
    const w = this.fuelIconW;
    const h = this.fuelIconH;
    // 2 帧/秒：每 0.5 秒切一次上下位置
    const bob = (Math.floor(this.time * 2) & 1) ? -FUEL_ICON_BOB : 0;
    const cx = clamp(d.x * PIX, w / 2 + 2, Math.max(w / 2 + 2, this.cssW - w / 2 - 2));
    // 图钉尖端插进车顶 2px，看起来是“立”在车上；跳起来时离开车顶
    const bottom = this.baseY() - DOZER_H + 2 + bob;
    return { cx, top: bottom - h, bottom, w, h, bob };
  }

  /** 鼠标是否落在加油站图标上（比图标本身宽一点，方便点中） */
  pickFuelIcon(x, y) {
    const g = this.fuelIconGeom();
    if (!g) return null;
    if (x < g.cx - g.w / 2 - 5 || x > g.cx + g.w / 2 + 5) return null;
    if (y < g.top - 5 || y > g.bottom + 5) return null;
    return { x: g.cx, y: (g.top + g.bottom) / 2, r: Math.max(g.w, g.h) / 2 + 3 };
  }

  setFuelHover(over) {
    this.fuelHover = !!over;
  }

  /** 鼠标按下加油枪：开始 3 秒倒计时（必须一直按住） */
  beginFuelHold() {
    if (!this.dozer || this.dozer.phase !== 'empty' || !this.settings.dozerManualRefuel) return false;
    this.fuelHolding = true;
    this.fuelHold = 0;
    return true;
  }

  endFuelHold() {
    if (!this.fuelHolding) return;
    this.fuelHolding = false;
    // 松开就从 0 重新开始，不能靠反复点按攒进度
    this.fuelHold = 0;
  }

  /** 加满油：恢复没油前的动作继续干活（手动加油关掉时也走这里） */
  refuelDozer(d, force = false) {
    if (!d || d.phase !== 'empty') return false;
    if (!force && !this.settings.dozerManualRefuel) return false;
    this.dozerFuel = this.fuelTankSeconds();
    d.phase = d.resumePhase || 'push';
    d.resumePhase = null;
    if (d.phase === 'pause') d.timer = Math.max(d.timer || 0, 0.7);
    this.resetFuelHold();
    this.fuelHover = false;
    return true;
  }

  /** 油烧完：原地停车，车顶弹出加油站图标 */
  stopForFuel(d) {
    d.resumePhase = d.phase;
    d.phase = 'empty';
    this.detachDozerBall(d);
    this.resetFuelHold();
  }

  updateEmptyDozer(d, dt) {
    // 手动加油关掉了：不用等，直接满油继续跑
    if (!this.settings.dozerManualRefuel) {
      this.refuelDozer(d, true);
      return;
    }

    if (this.fuelHolding) {
      this.fuelHold = Math.min(FUEL_HOLD_SECONDS, this.fuelHold + dt);
    } else {
      this.fuelHold = 0;
    }
    const target = this.fuelHolding ? this.fuelHold / FUEL_HOLD_SECONDS : 0;
    this.fuelBar += (target - this.fuelBar) * Math.min(1, dt * 16);
    if (this.fuelBar < 0.002) this.fuelBar = 0;

    if (this.fuelHold >= FUEL_HOLD_SECONDS) this.refuelDozer(d);
  }

  deposit(ix, strength = 1) {
    const gain = this.settings.accumulation * 7.0 * strength * rand(0.7, 1.3);
    if (gain <= 0) return;
    const cap = this.maxSnowArt();
    // 一片雪花落下来，是把周围一小片雪面一起垫高（7 列高斯核），
    // 而不是只把一列顶起来：推土机把雪推走之后重新积雪时，
    // 单列沉积会留下锯齿状的尖刺，散开之后雪面才是平的。
    for (let k = -3; k <= 3; k++) {
      const i = ix + k;
      if (i < 0 || i >= this.W) continue;
      // 不把推土机堆出来的高雪堆压回普通积雪上限
      if (this.heights[i] >= cap) continue;
      this.heights[i] = Math.min(cap, this.heights[i] + gain * DEPOSIT_KERNEL[k + 3]);
    }
  }

  relax() {
    // 只处理极端悬垂；雪堆需要能留在原地
    const thresh = 8.5;
    for (let x = 1; x < this.W - 1; x++) {
      const d = this.heights[x] - this.heights[x + 1];
      if (Math.abs(d) > thresh) {
        const move = (Math.abs(d) - thresh) * 0.03 * Math.sign(d);
        this.heights[x] -= move;
        this.heights[x + 1] += move;
      }
    }
  }

  update(dt) {
    this.time += dt;
    this.updateFlakes(dt);
    this.updateSparkles(dt);
    this.relax();
    this.updateDozer(dt);
    this.updateParticles(dt);
    this.updateSpray(dt);
    this.updateSplashes(dt);
    this.updateBursts(dt);
  }

  /* ---------------- 全屏展示 ---------------- */

  /** 切换全屏展示：雪花铺满整块屏幕 */
  setFullscreen(on) {
    const next = !!on;
    if (next === this.fullscreen) return;
    this.fullscreen = next;
    this.ensureFlakes(true);
  }

  updateFlakes(dt) {
    const s = this.settings;
    const wind = s.wind * 55;
    const gust = 0.8 + 0.2 * Math.sin(this.time * 0.45);
    const fall = 50 * s.fallSpeed;
    const W = this.W;
    const H = this.H;

    for (const f of this.flakes) {
      // 两段不同频率的摆动：大方向跟着风走，细碎抖动让每片雪花都不一样
      const sway = Math.sin(this.time * f.wobble + f.phase) * (3 + f.radius * 1.6)
        + Math.sin(this.time * f.wobble * 0.37 + f.phase * 1.9) * (1.1 + f.radius * 0.5);
      const speed = fall * (0.6 + f.depth * 0.6) * (0.86 + 0.14 * Math.sin(this.time * 0.9 + f.phase));
      f.vy = speed;
      f.vx = wind * (0.5 + f.depth * 0.5) * gust + sway;
      f.y += f.vy * dt;
      f.x += f.vx * dt;
      if (f.spin) f.rot += f.spin * dt;

      if (f.x < -8) f.x += this.cssW + 16;
      else if (f.x > this.cssW + 8) f.x -= this.cssW + 16;

      const col = clamp(Math.floor(f.x / PIX), 0, W - 1);
      const surface = (H - this.visualHeight(col)) * PIX;
      if (f.y >= surface) {
        this.deposit(col, 0.55 + Math.min(3.4, f.radius) * 0.32);
        if (f.radius > 2.2 && Math.random() < 0.34) this.addSplash(f.x, surface);
        this.recycleFlake(f);
      }
    }
  }

  /* ---------------- 雪面闪光 ---------------- */

  /** 雪地表面随机冒出的细小闪光，模拟雪晶在光下的反光 */
  updateSparkles(dt) {
    if (!this.SW) return;
    for (const sp of this.sparkles) sp.life -= dt;
    if (this.sparkles.length) this.sparkles = this.sparkles.filter((sp) => sp.life > 0);

    const want = clamp(Math.round(this.SW * 0.025), 8, 90);
    this.sparkleAcc += dt * want * 1.9;
    while (this.sparkleAcc >= 1) {
      this.sparkleAcc -= 1;
      if (this.sparkles.length >= want) continue;
      this.spawnSparkle();
    }
  }

  spawnSparkle() {
    const x = (Math.random() * this.SW) | 0;
    // 雪面距离底部的像素高度（CSS 像素）
    const depthPx = this.surfaceHeightAt(x) * PIX;
    if (depthPx < 4) return;
    const depth = 1 + Math.random() * Math.min(10, depthPx - 2);
    const life = rand(0.45, 1.5);
    this.sparkles.push({
      x,
      y: Math.round(this.SH - depthPx + depth),
      life,
      max: life,
      wide: Math.random() < 0.22,
    });
  }


  updateDozer(dt) {
    const s = this.settings;
    if (!s.dozerEnabled) {
      if (this.dozer) {
        this.detachDozerBall(this.dozer);
        this.dozer = null;
      }
      return;
    }
    if (!this.dozer) {
      this.dozerCooldown -= dt;
      if (this.dozerCooldown <= 0) {
        const total = this.heights ? this.heights.reduce((a, b) => a + b, 0) : 0;
        if (total > this.W * 1.2) {
          this.triggerDozer();
          this.dozerCooldown = s.dozerInterval * rand(0.8, 1.25);
        } else {
          this.dozerCooldown = rand(3, 6);
        }
      }
      return;
    }

    const d = this.dozer;

    // 没油停车：原地不动、被雪慢慢盖住，等玩家按住加油枪
    if (d.phase === 'empty') {
      this.updateEmptyDozer(d, dt);
      return;
    }

    // 手动加油模式：推雪 / 停顿都算发动机在干活，每转一秒烧掉一秒油。
    // 倒车离场不烧油：油刚好在倒车途中断掉的话，车会停在屏幕外，玩家根本看不到加油图标。
    if (s.dozerManualRefuel && d.phase !== 'back') {
      this.ensureDozerFuel();
      this.dozerFuel -= dt;
      if (this.dozerFuel <= 0) {
        this.dozerFuel = 0;
        this.stopForFuel(d);
        return;
      }
    }

    const speed = 62 * s.dozerSpeed;
    const advance = speed * dt;
    // 推土机固定在同一高度，不再跟着雪堆上下浮动
    // 干活时间：推雪 / 停顿 / 倒车都算，尾气会随这个时间慢慢变浓
    d.work = (d.work || 0) + dt;

    if (d.phase === 'push') {
      d.x += d.dir * advance;
      // 履带跟着实际推进距离滚动（素材空间里永远朝前）
      this.treadPhase += advance * 2.6;
      this.plow(d, advance);
      this.updateDozerBall(d, dt, advance, speed);
      this.emitDozerFx(d, dt, true);
      this.burstBallsHitByDozer(d);

      if (d.dir > 0 ? d.x >= d.targetX : d.x <= d.targetX) {
        d.x = d.targetX;
        this.detachDozerBall(d);
        d.phase = 'pause';
        d.timer = 1.4;
      }
    } else if (d.phase === 'pause') {
      d.timer -= dt;
      this.emitDozerFx(d, dt, false);
      if (d.timer <= 0) d.phase = 'back';
    } else {
      this.detachDozerBall(d);
      d.x -= d.dir * speed * 0.9 * dt;
      // 倒车时履带反向滚动
      this.treadPhase -= advance * 2.34;
      // 倒车时排气管继续冒烟，烟往车后（也就是前进方向的反面）拖
      this.emitDozerFx(d, dt, false);
      // 倒车时车身同样会把雪球撞爆
      this.burstBallsHitByDozer(d);
      if (d.dir > 0 ? d.x < -d.spr.w : d.x > this.W + d.spr.w) {
        this.dozer = null;
        this.dozerCooldown = s.dozerInterval * rand(0.8, 1.25);
      }
    }
  }

  plow(d, advance) {
    const bx = d.x + d.dir * DOZER_BLADE_ART;
    const cap = this.pileCapArt();
    let carry = 0;

    // 不再给树/雪人留雪基：素材底下的雪一样会被铲走。
    // 素材本身固定站在最底部（decorBaseY），所以雪被推走/堆高都不会动它。
    for (let k = 1; k <= 3; k++) {
      const sx = Math.round(bx - d.dir * k);
      if (sx < 0 || sx >= this.W) continue;
      const h = this.heights[sx];
      const keep = h * 0.18;
      const rate = clamp(advance * (k === 1 ? 1.6 : 0.9), 0, 1);
      const take = (h - keep) * rate;
      if (take > 0) {
        this.heights[sx] -= take;
        carry += take;
      }
    }
    if (carry <= 0) return;

    // 铲刀推起来的雪堆：向前铺开 7 列（和落雪堆积用同一个思路），
    // 雪堆是缓一点的圆丘，而不是一列列的尖峰
    const weights = [0.26, 0.22, 0.17, 0.13, 0.1, 0.07, 0.05];
    for (let k = 1; k <= 7; k++) {
      const dx = Math.round(bx + d.dir * k);
      if (dx < 0 || dx >= this.W) continue;
      this.heights[dx] = Math.min(cap, this.heights[dx] + carry * weights[k - 1]);
    }

    for (let k = 1; k <= 6; k++) {
      const dx = Math.round(bx + d.dir * k);
      if (dx <= 0 || dx >= this.W - 1) continue;
      const diff = this.heights[dx] - this.heights[dx - 1];
      if (diff > 3.0) {
        const move = (diff - 3.0) * 0.16;
        this.heights[dx] -= move;
        this.heights[dx - 1] += move;
      }
    }
  }

  emitDozerFx(d, dt, pushing) {
    if (!this.sprites) return;
    // 尾气跟着“干活时长”变浓：约 12 秒滚到最浓，之后维持
    const load = Math.min(1, (d.work || 0) / 12);
    this.smokeTimer -= dt;
    if (this.smokeTimer <= 0) {
      // 推雪时随浓度从 0.17s 加密到 0.05s；
      // 停下（怠速）和倒车时固定 0.17s，不再继续加密
      const interval = pushing ? Math.max(0.05, 0.17 - load * 0.12) : 0.17;
      this.smokeTimer = interval * rand(0.75, 1.25);
      this.addSmokePuff(d, load);
      // 推雪时浓烟阶段多补几团，烟柱更蓬松、更连贯（停下/倒车保持固定间隔，不额外补）
      if (pushing && load > 0.25 && Math.random() < 0.55) this.addSmokePuff(d, load, 0.85);
    }
    if (this.smoke.length > 160) this.smoke.splice(0, this.smoke.length - 160);

    if (!this.fctx) return;
    // 行走时（推雪 / 倒车）前后两端的履带接地点都在踢雪；停下（pause）不溅
    if (d.phase === 'push' || d.phase === 'back') this.emitTrackSpray(d, dt);
    if (!pushing) return;

    const bladeArtX = d.x + d.dir * DOZER_BLADE_ART;
    const groundCss = this.baseY();
    const count = Math.random() < 0.9 ? 4 : 5;
    for (let i = 0; i < count; i++) {
      this.spray.push({
        x: bladeArtX * PIX + rand(-6, 6),
        y: groundCss - rand(2, 14),
        vx: d.dir * rand(45, 135),
        vy: rand(-115, -30),
        life: rand(0.4, 0.85),
        max: 0.85,
        r: rand(0.9, 3.2),
        big: Math.random() < 0.3,
      });
    }
    if (Math.random() < 0.5) {
      this.spray.push({
        x: bladeArtX * PIX + rand(-8, 8),
        y: groundCss - rand(2, 8),
        vx: d.dir * rand(10, 35),
        vy: rand(-30, -8),
        life: rand(0.5, 0.95),
        max: 0.95,
        r: rand(4, 8),
        dust: true,
        big: false,
      });
    }
    for (let i = 0; i < 2; i++) {
      this.spray.push({
        x: bladeArtX * PIX + rand(-4, 8),
        y: groundCss - rand(2, 16),
        vx: d.dir * rand(30, 115),
        vy: rand(-125, -35),
        life: rand(0.45, 0.95),
        max: 0.95,
        r: rand(1.2, 2.4),
        chunk: true,
      });
    }
    if (this.spray.length > 260) this.spray.splice(0, this.spray.length - 260);
  }

  /**
   * 推土机行走时车体两侧的履带飞溅：推雪和倒车都算，从前后两个履带接地点
   * 把雪往外踢起来。比铲刀前的大飞溅小得多——颗粒细、只在车体两侧一小圈，
   * 停下来（pause）就不再冒，倒车时也照样有。
   */
  emitTrackSpray(d, dt) {
    this.trackSprayTimer -= dt;
    if (this.trackSprayTimer > 0) return;
    this.trackSprayTimer = rand(0.045, 0.095);

    const groundCss = this.baseY();
    const cx = d.x * PIX;
    // 车身两端的履带接地点：side = -1 / +1 对应车头、车尾（左右翻转不影响）
    for (const side of [-1, 1]) {
      const ex = cx + side * DOZER_W * 0.42;
      // 从雪面冒出来，雪有厚度时也是在雪面上方飞，不会埋在雪里
      const surface = clamp(this.cssH - this.surfaceHeightAt(ex) * PIX, 0, groundCss);
      const n = Math.random() < 0.5 ? 2 : 1;
      for (let i = 0; i < n; i++) {
        this.spray.push({
          x: ex + rand(-4, 4),
          y: surface - rand(0.5, 3),
          // 往车外两侧踢：和履带碾过去的方向一致，不会糊在车身上
          vx: side * rand(12, 46) + rand(-8, 8),
          vy: rand(-120, -55),
          life: rand(0.24, 0.5),
          max: 0.5,
          r: rand(1, 2.8),
          big: Math.random() < 0.24,
          chunk: Math.random() < 0.26,
        });
      }
      // 偶尔带一小团雪雾，让履带压过的地方有一点体积感
      if (Math.random() < 0.22) {
        this.spray.push({
          x: ex + rand(-5, 5),
          y: surface - rand(1, 4),
          vx: side * rand(4, 18),
          vy: rand(-36, -10),
          life: rand(0.26, 0.52),
          max: 0.52,
          r: rand(2.2, 4.6),
          dust: true,
        });
      }
    }
    // 车底中间也补一粒，让飞溅围着车体一小圈，而不是只有两个点
    if (Math.random() < 0.6) {
      const mx = cx + rand(-DOZER_W * 0.3, DOZER_W * 0.3);
      const surface = clamp(this.cssH - this.surfaceHeightAt(mx) * PIX, 0, groundCss);
      this.spray.push({
        x: mx,
        y: surface - rand(0.5, 3),
        vx: rand(-22, 22),
        vy: rand(-92, -40),
        life: rand(0.22, 0.45),
        max: 0.45,
        r: rand(0.8, 2.1),
        big: Math.random() < 0.2,
        chunk: Math.random() < 0.24,
      });
    }
    if (this.spray.length > 260) this.spray.splice(0, this.spray.length - 260);
  }

  /** 从车顶的排气管冒出一团尾气（CSS 像素坐标；load = 0 刚出动，1 浓烟） */
  addSmokePuff(d, load, scale = 1) {
    // 排气口在素材右侧偏后（x≈30/48），左右翻转时跟着镜像；
    // 倒车时车在往后走，烟要往车后（前进方向的反面）拖
    const trail = d.phase === 'back' ? d.dir : -d.dir;
    const x = d.x * PIX + d.dir * 6 + rand(-2, 2);
    const y = this.baseY() - DOZER_H + rand(1, 3.5);
    const life = rand(0.9, 1.5) + load * 0.5;
    this.smoke.push({
      x,
      y,
      vx: trail * rand(2, 6) * (0.8 + load * 0.6) + rand(-1.6, 1.6),
      vy: -(rand(11, 16) + load * 9) * scale,
      r: rand(3.4, 5.0) * (0.9 + load * 0.6) * scale,
      grow: rand(2.6, 4.4) + load * 2,
      alpha: rand(0.3, 0.42) + load * 0.22,
      life,
      max: life,
    });
  }

  updateParticles(dt) {
    for (const p of this.smoke) {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy -= 5 * dt; // 热烟气继续上浮
      p.vx *= 1 - Math.min(0.9, 1.2 * dt); // 横向慢慢停住，烟柱更自然
      p.r += (p.grow || 0) * dt;
      p.life -= dt;
    }
    this.smoke = this.smoke.filter((p) => p.life > 0);
  }

  updateSpray(dt) {
    for (const p of this.spray) {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy += 260 * dt;
      p.life -= dt;
    }
    this.spray = this.spray.filter((p) => p.life > 0);
  }

  addSplash(x, y) {
    this.splashes.push({
      x,
      y,
      vx: rand(-14, 14),
      vy: rand(-26, -6),
      life: rand(0.15, 0.32),
      max: 0.32,
      r: rand(0.7, 1.8),
    });
    if (this.splashes.length > 80) this.splashes.shift();
  }

  updateSplashes(dt) {
    for (const p of this.splashes) {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy += 120 * dt;
      p.life -= dt;
    }
    this.splashes = this.splashes.filter((p) => p.life > 0);
  }

  /* ---------------- 循环 ---------------- */

  frame(ts) {
    if (!this.running) return;
    this.raf = requestAnimationFrame(this.frame);
    if (!this.W) return;
    if (!this.lastFrameTs) {
      this.lastFrameTs = ts;
      return;
    }
    const elapsedMs = ts - this.lastFrameTs;
    if (elapsedMs <= 0) return;
    this.lastFrameTs = ts;

    const interval = 1000 / this.settings.fps;
    this.frameAcc += Math.min(100, elapsedMs);
    if (this.frameAcc + 0.25 < interval) return;
    this.frameAcc -= interval;
    if (this.frameAcc < 0) this.frameAcc = 0;

    // 固定目标帧间隔，60Hz / 144Hz 屏幕上速度一致
    const dt = clamp(interval / 1000, 0.001, 0.08);
    this.update(dt);
    this.render();

    this.fpsFrames++;
    if (!this.fpsWindowTs) this.fpsWindowTs = ts;
    if (ts - this.fpsWindowTs >= 1000) {
      const fps = Math.round((this.fpsFrames * 1000) / (ts - this.fpsWindowTs));
      this.onFps?.(fps);
      this.fpsFrames = 0;
      this.fpsWindowTs = ts;
    }
  }

  /* ---------------- 绘制 ---------------- */

  render() {
    const ctx = this.ctx;
    const W = this.SW;
    const H = this.SH;
    if (!W || !H) return;

    ctx.clearRect(0, 0, W, H);
    ctx.globalAlpha = this.settings.opacity;
    this.drawSnow(ctx);
    ctx.globalAlpha = 1;

    const cctx = this.decorCtx;
    const dctx = this.dctx;
    const fctx = this.fctx;

    // 图层顺序（z-index 见 overlay.css）：
    //   decor(1) → dozer(1，DOM 靠后) → snow(2) → flakes(4)
    // 推土机和雪球都画在 dozer 这一层：永远在雪地图层后面，雪面盖住履带、
    // 下半身和雪球陷进雪里的那一截；它们仍压在装饰上面，从树/雪人前面
    // 开过去时不会互相裁切。
    // 加油站图标/进度条画在最上面的雪花层，推土机被雪埋住时也看得见。
    if (cctx) {
      cctx.clearRect(0, 0, this.cssW, this.cssH);
      cctx.globalAlpha = this.settings.opacity;
      this.drawDecor(cctx);
      cctx.globalAlpha = 1;
    }

    if (dctx) {
      dctx.clearRect(0, 0, this.cssW, this.cssH);
      dctx.globalAlpha = this.settings.opacity;
      // 推土机开走之后，已经喷出来的尾气还要飘一会儿
      if (this.dozer) this.drawDozer(dctx);
      // 雪球也画在雪的图层下面：球陷进雪里的下半截会被雪面盖住，
      // 不会像贴纸一样整个浮在雪堆和铲刀前面
      this.drawSnowballs(dctx);
      this.drawSmoke(dctx);
      dctx.globalAlpha = 1;
    }

    if (!fctx) return;

    fctx.clearRect(0, 0, this.cssW, this.cssH);
    fctx.globalAlpha = this.settings.opacity;
    // 没有独立图层时按同样的先后顺序退回单层绘制
    if (!cctx) this.drawDecor(fctx);
    if (!dctx) {
      if (this.dozer) this.drawDozer(fctx);
      this.drawSnowballs(fctx);
      this.drawSmoke(fctx);
    }
    this.drawBursts(fctx);
    fctx.globalAlpha = 1;

    this.drawFlakes();
    // 加油站图标和进度条画在最上层：推土机在雪后面时也能看到、点到
    this.drawDozerFuel(fctx);
  }

  drawSnow(ctx) {
    const SW = this.SW;
    const SH = this.SH;
    const tops = this.snowTops;
    if (!tops) return;

    // 轮廓一次算好：CSS 分辨率（1px）的雪面，后面几遍纹理都复用
    for (let x = 0; x < SW; x++) {
      tops[x] = Math.max(0, SH - Math.round(this.surfaceHeightAt(x) * PIX));
    }

    // 1) 雪毯本体：先铺正面（背光面）的冷调，受光的顶面随后用亮白盖在上面
    ctx.fillStyle = '#e8f2fd';
    ctx.beginPath();
    for (let x = 0; x < SW; x++) {
      const top = tops[x];
      if (top < SH) ctx.rect(x, top, 1, SH - top);
    }
    ctx.fill();

    // 2) 贴地阴影：上端透明、下端很淡的中性灰，用 source-atop 只染在雪毯上
    if (this.snowDepth) {
      ctx.save();
      ctx.globalCompositeOperation = 'source-atop';
      ctx.fillStyle = this.snowDepth;
      ctx.fillRect(0, 0, SW, SH);
      ctx.restore();
    }

    // 2.5) 雪面肌理：一层无缝平铺的柔光噪声，只染在雪毯上
    if (this.snowPattern) {
      ctx.save();
      ctx.globalCompositeOperation = 'source-atop';
      ctx.fillStyle = this.snowPattern;
      ctx.fillRect(0, 0, SW, SH);
      ctx.restore();
    }

    // 3) 雪脊亮边 + 雪檐阴影：雪脊是亮的，下面压一道很淡的灰，
    //    让雪面有一点厚度；阴影按低频起伏断断续续，不是一条死板的线。
    const crest = [];
    const lip = [];
    const grain = [];
    for (let x = 0; x < SW; x++) {
      const top = tops[x];
      if (top >= SH) continue;

      crest.push(x, top);

      // 雪檐阴影：深度在 2~4px 间缓慢变化，并分段出现
      const gate = Math.sin(x * 0.023 + 1.1) + Math.sin(x * 0.0073 + 3.4) * 0.8;
      if (gate > -0.55) {
        const depth = 2 + (gate > 0.45 ? 1 : 0);
        const y = top + depth;
        if (y < SH) lip.push(x, y);
      }

      // 正面细小的竖向雪纹：很淡，只用来破一下大片平色
      if (hash(x * 5.3 + 1.7) > 0.87) {
        const y0 = top + 4 + ((hash(x * 2.1) * 10) | 0);
        const len = 2 + ((hash(x * 3.7) * 4) | 0);
        for (let k = 0; k < len; k++) if (y0 + k < SH) grain.push(x, y0 + k);
      }
    }

    if (lip.length) {
      ctx.fillStyle = '#d7e7f8';
      ctx.beginPath();
      for (let i = 0; i < lip.length; i += 2) ctx.rect(lip[i], lip[i + 1], 1, 1);
      ctx.fill();
    }
    if (grain.length) {
      ctx.fillStyle = 'rgba(206, 226, 245, 0.5)';
      ctx.beginPath();
      for (let i = 0; i < grain.length; i += 2) ctx.rect(grain[i], grain[i + 1], 1, 1);
      ctx.fill();
    }
    if (crest.length) {
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      for (let i = 0; i < crest.length; i += 2) ctx.rect(crest[i], crest[i + 1], 1, 1);
      ctx.fill();
    }

    // 雪脊上方的柔光：让雪面和深色背景之间有一层很薄的散射过渡，
    // 不至于是一条刀切般的硬边（雪面本身仍然保持像素感）。
    const halo1 = [];
    const halo2 = [];
    for (let x = 0; x < SW; x++) {
      const top = tops[x];
      if (top > 2 && top < SH) {
        halo1.push(x, top - 1);
        halo2.push(x, top - 2);
      }
    }
    if (halo1.length) {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.42)';
      ctx.beginPath();
      for (let i = 0; i < halo1.length; i += 2) ctx.rect(halo1[i], halo1[i + 1], 1, 1);
      ctx.fill();
    }
    if (halo2.length) {
      ctx.fillStyle = 'rgba(240, 248, 255, 0.14)';
      ctx.beginPath();
      for (let i = 0; i < halo2.length; i += 2) ctx.rect(halo2[i], halo2[i + 1], 1, 1);
      ctx.fill();
    }

    // 4) 细雪粒：非常稀疏的冷色小点，让雪面有一点“雪”的颗粒感
    ctx.fillStyle = 'rgba(178, 205, 232, 0.28)';
    ctx.beginPath();
    for (let x = 0; x < SW; x++) {
      const top = tops[x];
      if (SH - top < 10) continue;
      if (hash(x * 7 + 3) > 0.78) {
        const y = top + 6 + ((hash(x * 3.3) * 8) | 0);
        if (y < SH) ctx.rect(x, y, 1, 1);
      }
    }
    ctx.fill();

    // 5) 雪晶闪光：一点点会呼吸的亮点，让雪面像真的雪一样会反光
    for (const sp of this.sparkles) {
      const t = 1 - sp.life / sp.max;
      const a = Math.sin(Math.PI * t) ** 1.5;
      if (a < 0.03) continue;
      ctx.fillStyle = `rgba(255,255,255,${(0.9 * a).toFixed(3)})`;
      ctx.fillRect(sp.x, sp.y, sp.wide ? 2 : 1, 1);
    }

    // 6) 贴地接触阴影：雪面压在最底部那条线上
    ctx.fillStyle = 'rgba(140, 178, 214, 0.1)';
    ctx.beginPath();
    for (let x = 0; x < SW; x += 2) {
      if (hash(x * 4.3) > 0.42) ctx.rect(x, SH - 2, 1, 1);
    }
    ctx.fill();
    ctx.fillStyle = 'rgba(118, 158, 198, 0.18)';
    ctx.fillRect(0, SH - 1, SW, 1);

  }

  drawDecor(ctx) {
    ctx.imageSmoothingEnabled = true;
    // 素材固定站在覆盖层最底部，不随积雪高度上下浮动：
    // 雪堆高过它时会被“埋”进雪里（雪地层画在素材层之上），而不是把它顶起来。
    const groundCss = this.decorBaseY();
    // 两遍绘制：先画圣诞树（在后面），再画小摆件，礼物/雪人就能站在树前面
    for (const d of this.decorList) {
      if (d.kind === 'tree') this.drawDecorItem(ctx, d, groundCss);
    }
    for (const d of this.decorList) {
      if (d.kind !== 'tree') this.drawDecorItem(ctx, d, groundCss);
    }
  }

  drawDecorItem(ctx, d, groundCss) {
    // 雪人 2fps 两帧上下动画（每 0.5 秒切换一次），树保持静止
    const bobFrame = d.kind === 'snowman'
      ? (Math.floor(this.time * 2 + d.bobPhase) & 1)
      : 0;
    const bob = bobFrame ? -d.bobAmp : 0;
    // 彩灯串：每组两帧按 2fps 轮播，亮 / 暗交替形成闪烁；组内两帧尺寸一致
    const lightFrames = d.kind === 'light' ? d.spr.frames : null;
    const lightFrame = lightFrames && lightFrames.length > 1
      ? Math.floor(this.time * LIGHT_FPS) % lightFrames.length
      : 0;
    const img = lightFrames ? lightFrames[lightFrame].img : d.spr.img;
    const cx = d.x * PIX;
    const w = d.wCss;
    const h = d.hCss;
    const y = groundCss - h + bob;

    ctx.save();
    if (d.flip) {
      ctx.translate(cx, y);
      ctx.scale(-1, 1);
      ctx.drawImage(img, -w / 2, 0, w, h);
    } else {
      ctx.drawImage(img, cx - w / 2, y, w, h);
    }
    ctx.restore();
  }

  drawDozer(ctx) {
    const d = this.dozer;
    // 永远贴着覆盖层最底部，不再被积雪高度顶起来
    const groundCss = this.baseY();
    const x = d.x * PIX;
    const y = groundCss - DOZER_H;

    ctx.imageSmoothingEnabled = false;
    ctx.save();
    if (d.dir < 0) {
      ctx.translate(x, y);
      ctx.scale(-1, 1);
      ctx.drawImage(d.spr.img, -DOZER_W / 2, 0, DOZER_W, DOZER_H);
      this.drawTreads(ctx, -DOZER_W / 2, 0);
    } else {
      ctx.drawImage(d.spr.img, x - DOZER_W / 2, y, DOZER_W, DOZER_H);
      this.drawTreads(ctx, x - DOZER_W / 2, y);
    }
    ctx.restore();
    ctx.imageSmoothingEnabled = true;
  }

  /** 车顶的加油站图标 + 上方的加油进度条（只有没油停车时才画） */
  drawDozerFuel(ctx) {
    const g = this.fuelIconGeom();
    if (!g) return;
    const img = this.sprites.fuel.img;

    ctx.imageSmoothingEnabled = true;
    if (this.fuelHover) {
      // 悬停时给图钉一圈很淡的白色外发光，配合手形光标
      ctx.save();
      ctx.shadowColor = 'rgba(255, 255, 255, 0.9)';
      ctx.shadowBlur = 5;
      ctx.drawImage(img, g.cx - g.w / 2, g.top, g.w, g.h);
      ctx.restore();
    } else {
      ctx.drawImage(img, g.cx - g.w / 2, g.top, g.w, g.h);
    }

    if (this.fuelBar > 0) this.drawFuelBar(ctx, this.fuelBar);
  }

  /** 车顶上方的圆柱形进度条：按住加油站图标 3 秒，金色油柱把管子填满 */
  drawFuelBar(ctx, t) {
    const d = this.dozer;
    if (!d) return;
    const barW = 44;
    const barH = 8;
    const r = barH / 2;
    const cx = clamp(d.x * PIX, barW / 2 + 2, Math.max(barW / 2 + 2, this.cssW - barW / 2 - 2));
    // 固定在图标上方；不跟着 2fps 跳动，避免进度条抖
    const x = Math.round(cx - barW / 2);
    const y = Math.round(this.baseY() - DOZER_H - 1 - this.fuelIconH - 5 - barH);
    const alpha = this.settings.opacity;

    ctx.globalAlpha = alpha * 0.95;
    // 深色外描边（胶囊）
    ctx.fillStyle = 'rgba(10, 22, 36, 0.8)';
    roundedRectPath(ctx, x - 1, y - 1, barW + 2, barH + 2, r + 1);
    ctx.fill();

    // 空槽：上亮下暗的竖直渐变，看起来是根圆管
    const track = ctx.createLinearGradient(0, y, 0, y + barH);
    track.addColorStop(0, 'rgba(255, 255, 255, 0.98)');
    track.addColorStop(0.45, 'rgba(233, 241, 250, 0.96)');
    track.addColorStop(1, 'rgba(196, 210, 226, 0.96)');
    ctx.fillStyle = track;
    roundedRectPath(ctx, x, y, barW, barH, r);
    ctx.fill();

    // 金色油柱：左右都是圆头，圆柱高光在中间偏上
    const fillW = Math.max(0, Math.min(barW, barW * clamp(t, 0, 1)));
    if (fillW > 0.5) {
      const fw = Math.max(1, Math.round(fillW));
      ctx.save();
      roundedRectPath(ctx, x, y, fw, barH, Math.min(r, fw / 2));
      ctx.clip();
      const fuel = ctx.createLinearGradient(0, y, 0, y + barH);
      fuel.addColorStop(0, '#ffe9a3');
      fuel.addColorStop(0.22, '#ffd05a');
      fuel.addColorStop(0.52, '#ffb02e');
      fuel.addColorStop(0.82, '#f08a12');
      fuel.addColorStop(1, '#c96b05');
      ctx.fillStyle = fuel;
      ctx.fillRect(x, y, fw, barH);
      // 圆柱顶面的细高光 + 底部暗边
      ctx.fillStyle = 'rgba(255, 255, 255, 0.7)';
      ctx.fillRect(x, y + 1, fw, 1.4);
      ctx.fillStyle = 'rgba(120, 52, 0, 0.22)';
      ctx.fillRect(x, y + barH - 1.6, fw, 1.6);
      // 油柱推进时右侧有一点亮边，看起来像液面在走
      ctx.fillStyle = 'rgba(255, 248, 210, 0.75)';
      ctx.fillRect(Math.max(x, x + fw - 2), y + 1, 2, barH - 2);
      ctx.restore();
    }

    // 管子顶部整体再来一道玻璃反光
    ctx.fillStyle = 'rgba(255, 255, 255, 0.35)';
    roundedRectPath(ctx, x + 2, y + 1, barW - 4, 1.6, 0.8);
    ctx.fill();
    ctx.globalAlpha = alpha;
  }

  /**
   * 履带滚动：在履带蒙版范围内画一组随时间横向移动的斜向亮/暗短条，
   * 看起来就像履带在转。推土机停下时贴图不再移动。
   */
  drawTreads(ctx, dx, dy) {
    const mask = this.trackMask;
    const tc = this.treadCanvas;
    const tg = this.treadCtx;
    if (!mask || !tc || !tg) return;

    const w = tc.width;
    const h = tc.height;
    const step = 5;
    const phase = ((this.treadPhase % step) + step) % step;
    const shear = 0.3;

    tg.clearRect(0, 0, w, h);
    // 轻微斜切，让条纹像履带链节而不是栅栏
    tg.setTransform(1, 0, shear, 1, (-shear * h) / 2, 0);

    tg.fillStyle = 'rgba(255, 255, 255, 0.46)';
    for (let bx = -step * 2 + phase; bx < w + step; bx += step) {
      tg.fillRect(Math.round(bx), 0, 1, h);
    }
    tg.fillStyle = 'rgba(6, 10, 14, 0.4)';
    for (let bx = -step * 2 + phase + step * 0.5; bx < w + step; bx += step) {
      tg.fillRect(Math.round(bx), 0, 1, h);
    }
    tg.setTransform(1, 0, 0, 1, 0, 0);

    // 只保留履带区域
    tg.globalCompositeOperation = 'destination-in';
    tg.drawImage(mask, 0, 0);
    tg.globalCompositeOperation = 'source-over';

    ctx.drawImage(tc, dx, dy, DOZER_W, DOZER_H);
  }

  drawSnowballs(ctx) {
    const opacity = this.settings.opacity;
    for (const b of this.snowballs) {
      if (b.burst) continue;
      const r = b.r;
      ctx.globalAlpha = opacity;

      // 贴地投影：球越大投影越宽
      ctx.fillStyle = 'rgba(38, 68, 98, 0.24)';
      ctx.beginPath();
      ctx.ellipse(b.x, this.baseY() - 0.5, r * 1.04, Math.max(1, r * 0.16), 0, 0, TAU);
      ctx.fill();

      // 球体：左上受光、右下偏冷，颜色分层比纯白圆更有体积
      const grad = ctx.createRadialGradient(
        b.x - r * 0.42,
        b.y - r * 0.46,
        r * 0.06,
        b.x + r * 0.12,
        b.y + r * 0.18,
        r * 1.12,
      );
      grad.addColorStop(0, '#ffffff');
      grad.addColorStop(0.3, '#f8fcff');
      grad.addColorStop(0.62, '#e2f0fc');
      grad.addColorStop(0.85, '#cadeef');
      grad.addColorStop(1, '#aecbe4');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(b.x, b.y, r, 0, TAU);
      ctx.fill();

      // 滚动时被压实出来的雪纹：跟着球一起转，球才像“在滚”而不是在滑
      if (r > 3.2) {
        const roll = b.roll || 0;
        const seed = b.seed || 0;
        ctx.save();
        ctx.beginPath();
        ctx.arc(b.x, b.y, r * 0.97, 0, TAU);
        ctx.clip();
        for (let i = 0; i < 7; i++) {
          const a = roll + seed + (i * TAU) / 7;
          const front = Math.cos(a);
          if (front <= 0.18) continue;
          const px = b.x + Math.sin(a * 1.63 + seed * 1.7) * r * 0.42;
          const py = b.y + Math.sin(a) * r * 0.58;
          const pr = Math.max(0.55, r * 0.075 * (0.45 + front * 0.55));
          ctx.fillStyle = `rgba(166, 197, 226, ${(0.55 * front).toFixed(3)})`;
          ctx.beginPath();
          ctx.ellipse(px, py, pr * 1.3, pr * 0.78, 0, 0, TAU);
          ctx.fill();
          ctx.fillStyle = `rgba(255, 255, 255, ${(0.55 * front).toFixed(3)})`;
          ctx.beginPath();
          ctx.ellipse(px - pr * 0.45, py - pr * 0.5, pr * 0.6, pr * 0.32, 0, 0, TAU);
          ctx.fill();
        }
        ctx.restore();
      }

      // 雪地反光打在球的底部边缘
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.5)';
      ctx.lineWidth = Math.max(1, r * 0.07);
      ctx.beginPath();
      ctx.arc(b.x, b.y, Math.max(0.5, r - ctx.lineWidth * 0.55), Math.PI * 0.16, Math.PI * 0.84);
      ctx.stroke();

      // 背光侧轮廓，避免一个死白圆
      ctx.strokeStyle = 'rgba(122, 158, 190, 0.2)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(b.x, b.y, Math.max(0.5, r - 0.5), Math.PI * -0.12, Math.PI * 1.12);
      ctx.stroke();

      if (r > 3) {
        // 高光：用柔光点而不是硬圆，更像雪的散射
        ctx.globalAlpha = opacity * 0.85;
        ctx.drawImage(this.softDot, b.x - r * 0.68, b.y - r * 0.72, r * 0.62, r * 0.62);
      }
    }
    ctx.globalAlpha = opacity;
  }

  drawBursts(ctx) {
    for (const p of this.bursts) {
      const a = clamp(p.life / p.max, 0, 1);
      if (p.dust) {
        ctx.globalAlpha = this.settings.opacity * a * 0.32;
        ctx.drawImage(this.softBlur, p.x - p.r, p.y - p.r, p.r * 2, p.r * 2);
        continue;
      }
      ctx.globalAlpha = this.settings.opacity * a;
      ctx.fillStyle = p.blue ? '#d5ebff' : '#ffffff';
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, TAU);
      ctx.fill();
    }
    ctx.globalAlpha = this.settings.opacity;
  }

  drawSmoke(ctx) {
    const opacity = this.settings.opacity;
    for (const p of this.smoke) {
      const t = clamp(p.life / p.max, 0, 1);
      const age = 1 - t;
      // 冒出来时快速淡入，散开之后慢慢淡出
      const fade = Math.min(1, age * 6) * Math.min(1, t * 1.8);
      const r = p.r;
      if (r <= 0.2 || fade <= 0.01) continue;
      ctx.globalAlpha = opacity * fade * (p.alpha ?? 0.25);
      ctx.drawImage(this.smokePuff, p.x - r, p.y - r, r * 2, r * 2);
    }
    ctx.globalAlpha = opacity;
  }

  drawFlakes() {
    const fctx = this.fctx;
    if (!fctx) return;
    const alpha = this.settings.opacity;

    // 地面雪沫（在雪花后面）
    for (const p of this.splashes) {
      const a = clamp(p.life / p.max, 0, 1);
      fctx.globalAlpha = alpha * a * 0.7;
      fctx.drawImage(this.softDot, p.x - p.r, p.y - p.r, p.r * 2, p.r * 2);
    }

    for (const p of this.spray) {
      const a = clamp(p.life / p.max, 0, 1);
      if (p.dust) {
        fctx.globalAlpha = alpha * a * 0.32;
        fctx.drawImage(this.softBlur, p.x - p.r, p.y - p.r, p.r * 2, p.r * 2);
        continue;
      }
      if (p.chunk) {
        fctx.globalAlpha = alpha * a;
        fctx.fillStyle = '#f7fcff';
        fctx.fillRect(Math.round(p.x), Math.round(p.y), 2, 2);
        continue;
      }
      fctx.globalAlpha = alpha * a;
      if (p.big) {
        fctx.drawImage(this.softDot, p.x - p.r, p.y - p.r, p.r * 2.2, p.r * 2.2);
      } else {
        fctx.fillStyle = '#f4fbff';
        fctx.fillRect(Math.round(p.x), Math.round(p.y), 1, 1);
      }
    }


    // 三层景深：先远后近，近处的雪花自然盖住远处的
    this.drawFlakeBand(fctx, alpha, -Infinity, 0.72);
    this.drawFlakeBand(fctx, alpha, 0.72, 1.18);
    this.drawFlakeBand(fctx, alpha, 1.18, Infinity);

    fctx.globalAlpha = 1;
  }

  /**
   * 非全屏时，覆盖层只是任务栏上方的一条窗口。窗口上沿是硬边，
   * 雪花从上面落进来会突然出现；这里给顶部留一段羽化高度，让雪花淡入。
   * 全屏展示时雪花从屏幕顶部落下，不需要额外的羽化。
   */
  topFeather() {
    if (this.fullscreen) return 0;
    return clamp(this.cssH * 0.32, 18, 48);
  }

  /** 按景深区间画一批雪花；下落越快的近景雪花被拉得越长（运动拖影） */
  drawFlakeBand(fctx, alpha, minDepth, maxDepth) {
    const feather = this.topFeather();
    for (const f of this.flakes) {
      if (f.depth < minDepth || f.depth >= maxDepth) continue;
      if (f.y < -f.radius * 2 || f.y > this.cssH + f.radius) continue;

      // 顶部羽化：越靠近覆盖层上沿越透明，落进窗口时是柔和地淡入
      let fade = 1;
      if (feather > 0) {
        const t = clamp(f.y / feather, 0, 1);
        fade = t * t * (3 - 2 * t);
        if (fade <= 0.01) continue;
      }

      const tw = 0.82 + 0.18 * Math.sin(this.time * f.twinkle + f.phase);
      const r = f.radius;

      if (r < 1.05) {
        fctx.globalAlpha = alpha * f.alpha * tw * fade;
        fctx.fillStyle = '#eaf6ff';
        fctx.fillRect(Math.round(f.x), Math.round(f.y), 1, 1);
        continue;
      }

      fctx.globalAlpha = alpha * f.alpha * tw * fade;
      if (f.blur) {
        fctx.drawImage(this.softBlur, f.x - r, f.y - r * 1.18, r * 2, r * 2.36);
        continue;
      }

      if (f.shape === 'crystal' && r > 2.6) {
        fctx.save();
        fctx.translate(f.x, f.y);
        fctx.rotate(f.rot || 0);
        fctx.globalAlpha = alpha * f.alpha * tw * fade * 0.9;
        fctx.drawImage(this.crystal, -r * 1.2, -r * 1.2, r * 2.4, r * 2.4);
        fctx.restore();
        continue;
      }

      const base = f.shape === 'clump' ? this.softClump : this.softDot;
      const stretch = 1 + Math.min(0.7, (f.vy || 0) * 0.0055);
      fctx.drawImage(base, f.x - r, f.y - r * stretch, r * 2, r * 2 * stretch);
      if (r > 3.2 && f.shape !== 'clump') {
        fctx.globalAlpha = alpha * f.alpha * tw * fade;
        fctx.fillStyle = '#ffffff';
        fctx.fillRect(Math.round(f.x), Math.round(f.y), 1, 1);
      }
    }
  }
}