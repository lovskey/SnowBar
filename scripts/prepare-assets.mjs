// 素材处理：去除白色背景 + 去除右下角水印 + 像素化（模式降采样）
// 输入：assets-src/*.jpg  输出：src/assets/*.png
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import jpeg from 'jpeg-js';
import { PNG } from 'pngjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'assets-src');
const OUT = path.join(ROOT, 'src', 'assets');
const WORK = path.join(ROOT, '.install');
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(WORK, { recursive: true });

const SPRITES = [
  { id: 'dozer',      file: 'dozer-2.png',    maxW: 52, maxH: 30, label: '推土机' },
  { id: 'snowman-1',  file: 'snowman-1.jpg',  maxW: 36, maxH: 46, label: '雪人A' },
  { id: 'snowman-2',  file: 'snowman-2.jpg',  maxW: 36, maxH: 46, label: '雪人B' },
  { id: 'snowman-3',  file: 'snowman-3.png',  maxW: 36, maxH: 46, label: '雪人C' },
  { id: 'tree-1',     file: 'tree-1.jpg',     maxW: 42, maxH: 56, label: '圣诞树A' },
  { id: 'tree-2',     file: 'tree-2.jpg',     maxW: 42, maxH: 56, label: '圣诞树B' },
  { id: 'tree-3',     file: 'tree-3.jpg',     maxW: 42, maxH: 56, label: '圣诞树C' },
  { id: 'tree-4',     file: 'tree-4.png',     maxW: 42, maxH: 56, label: '圣诞树D' },
  { id: 'tree-5',     file: 'tree-5.png',     maxW: 42, maxH: 56, label: '圣诞树E' },
];

function decodeImage(file) {
  const buf = fs.readFileSync(file);
  if (/\.jpe?g$/i.test(file)) {
    const img = jpeg.decode(buf, { useTArray: true, formatAsRGBA: true });
    return { width: img.width, height: img.height, data: img.data };
  }
  const img = PNG.sync.read(buf);
  return { width: img.width, height: img.height, data: img.data };
}

// ---------- 形态学：方形结构元素的可分离膨胀/腐蚀 ----------
function morph(src, w, h, radius, mode) {
  const pass = new Uint8Array(w * h);
  const out = new Uint8Array(w * h);
  const r = radius;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let v = mode === 'dilate' ? 0 : 1;
      for (let k = -r; k <= r; k++) {
        const xx = x + k;
        if (xx < 0 || xx >= w) continue;
        const s = src[row + xx];
        if (mode === 'dilate') { if (s) { v = 1; break; } }
        else if (!s) { v = 0; break; }
      }
      pass[row + x] = v;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let v = mode === 'dilate' ? 0 : 1;
      for (let k = -r; k <= r; k++) {
        const yy = y + k;
        if (yy < 0 || yy >= h) continue;
        const s = pass[yy * w + x];
        if (mode === 'dilate') { if (s) { v = 1; break; } }
        else if (!s) { v = 0; break; }
      }
      out[y * w + x] = v;
    }
  }
  return out;
}

// 从边界泛洪，标记「外部白色背景」
function floodBackground(mask, w, h) {
  const bg = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  let sp = 0;
  const push = (i) => { if (!bg[i] && !mask[i]) { bg[i] = 1; stack[sp++] = i; } };
  for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
  while (sp > 0) {
    const i = stack[--sp];
    const x = i % w;
    const y = (i - x) / w;
    if (x > 0) push(i - 1);
    if (x < w - 1) push(i + 1);
    if (y > 0) push(i - w);
    if (y < h - 1) push(i + w);
  }
  return bg;
}

function cutout(img) {
  const { width: w, height: h, data } = img;
  const n = w * h;
  const candidate = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2];
    const mn = Math.min(r, g, b), mx = Math.max(r, g, b);
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    // JPEG 白底存在噪点，用亮度阈值 + 饱和度判定，避免把背景算进主体
    candidate[i] = lum < 240 || mx - mn > 18 ? 1 : 0;
  }
  // 闭运算：先膨胀后腐蚀，封住描边上的细小缺口，防止背景泛洪漏入白色主体
  const dilated = morph(candidate, w, h, 1, 'dilate');
  const closed = morph(dilated, w, h, 1, 'erode');
  const bg = floodBackground(closed, w, h);

  // 生成 alpha：封闭轮廓内部全部保留（含白色主体）
  const alpha = new Uint8Array(n);
  for (let i = 0; i < n; i++) alpha[i] = bg[i] ? 0 : 255;

  // 去水印：右下角「豆包 AI 生成」区域直接清除
  const wx = Math.floor(w * 0.70), wy = Math.floor(h * 0.93);
  for (let y = wy; y < h; y++) {
    for (let x = wx; x < w; x++) alpha[y * w + x] = 0;
  }

  // 去白边：靠近背景的浅色像素收缩掉，避免暗色桌面上出现白描边
  const bgNear = morph(Uint8Array.from(alpha, a => (a ? 0 : 1)), w, h, 2, 'dilate');
  for (let i = 0; i < n; i++) {
    if (!alpha[i] || !bgNear[i]) continue;
    const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2];
    if (Math.min(r, g, b) >= 232) alpha[i] = 0;
  }
  return alpha;
}

function bboxOf(alpha, w, h) {
  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (alpha[y * w + x]) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

// 模式降采样：每个目标像素取源区块内的主色，保留像素画块面
function pixelate(img, alpha, box, maxW, maxH) {
  const scale = Math.min(maxW / box.w, maxH / box.h);
  const tw = Math.max(1, Math.round(box.w * scale));
  const th = Math.max(1, Math.round(box.h * scale));
  const out = new PNG({ width: tw, height: th });
  const { width: w, data } = img;

  for (let ty = 0; ty < th; ty++) {
    const ry0 = Math.floor((ty * box.h) / th);
    const ry1 = Math.max(ry0 + 1, Math.floor(((ty + 1) * box.h) / th));
    const sy0 = box.y + ry0;
    const sy1 = box.y + ry1;
    for (let tx = 0; tx < tw; tx++) {
      const rx0 = Math.floor((tx * box.w) / tw);
      const rx1 = Math.max(rx0 + 1, Math.floor(((tx + 1) * box.w) / tw));
      const sx0 = box.x + rx0;
      const sx1 = box.x + rx1;
      let total = 0, opaque = 0;
      const hist = new Map();
      for (let y = sy0; y < sy1; y++) {
        for (let x = sx0; x < sx1; x++) {
          total++;
          if (!alpha[y * w + x]) continue;
          opaque++;
          const i = (y * w + x) * 4;
          const r = data[i], g = data[i + 1], b = data[i + 2];
          const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
          let e = hist.get(key);
          if (!e) { e = { n: 0, r: 0, g: 0, b: 0 }; hist.set(key, e); }
          e.n++; e.r += r; e.g += g; e.b += b;
        }
      }
      const o = (ty * tw + tx) * 4;
      if (opaque / total < 0.32) {
        out.data[o + 3] = 0;
        continue;
      }
      let best = null;
      for (const e of hist.values()) if (!best || e.n > best.n) best = e;
      out.data[o] = Math.round(best.r / best.n);
      out.data[o + 1] = Math.round(best.g / best.n);
      out.data[o + 2] = Math.round(best.b / best.n);
      out.data[o + 3] = 255;
    }
  }
  return out;
}

function upscaleNearest(png, k) {
  const out = new PNG({ width: png.width * k, height: png.height * k });
  for (let y = 0; y < out.height; y++) {
    for (let x = 0; x < out.width; x++) {
      const si = (((y / k) | 0) * png.width + ((x / k) | 0)) * 4;
      const oi = (y * out.width + x) * 4;
      out.data[oi] = png.data[si];
      out.data[oi + 1] = png.data[si + 1];
      out.data[oi + 2] = png.data[si + 2];
      out.data[oi + 3] = png.data[si + 3];
    }
  }
  return out;
}

const results = [];
for (const spec of SPRITES) {
  const img = decodeImage(path.join(SRC, spec.file));
  const alpha = cutout(img);
  const box = bboxOf(alpha, img.width, img.height);
  const png = pixelate(img, alpha, box, spec.maxW, spec.maxH);
  const outFile = path.join(OUT, `${spec.id}.png`);
  fs.writeFileSync(outFile, PNG.sync.write(png));
  results.push({ ...spec, png, outFile, box });
  console.log(`${spec.id}: ${img.width}x${img.height} -> ${png.width}x${png.height}  (bbox ${box.w}x${box.h})`);
}

// 预览拼图：深色底 + 4 倍最近邻放大
const K = 4, PAD = 12;
const sheetW = results.reduce((s, r) => s + r.png.width * K + PAD, PAD);
const sheetH = Math.max(...results.map(r => r.png.height * K)) + PAD * 2;
const sheet = new PNG({ width: sheetW, height: sheetH });
for (let i = 0; i < sheet.data.length; i += 4) {
  sheet.data[i] = 30; sheet.data[i + 1] = 45; sheet.data[i + 2] = 62; sheet.data[i + 3] = 255;
}
let ox = PAD;
for (const r of results) {
  const up = upscaleNearest(r.png, K);
  const oy = sheetH - PAD - up.height;
  for (let y = 0; y < up.height; y++) {
    for (let x = 0; x < up.width; x++) {
      const si = (y * up.width + x) * 4;
      if (up.data[si + 3] < 128) continue;
      const oi = ((oy + y) * sheetW + ox + x) * 4;
      sheet.data[oi] = up.data[si];
      sheet.data[oi + 1] = up.data[si + 1];
      sheet.data[oi + 2] = up.data[si + 2];
      sheet.data[oi + 3] = 255;
    }
  }
  ox += up.width + PAD;
}
fs.writeFileSync(path.join(WORK, 'preview-sprites.png'), PNG.sync.write(sheet));
console.log('preview ->', path.join(WORK, 'preview-sprites.png'));
