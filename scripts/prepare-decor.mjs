// 把用户提供的透明图层素材（树/雪人/小房子/礼物/姜饼人/拐杖糖/彩灯）做高质量缩小，不做抠像、不做像素化
// 输出到 src/assets/decor/，尺寸为显示尺寸的 2 倍（DPR 2 清晰度）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'assets-src');
const OUT = path.join(ROOT, 'src', 'assets', 'decor');
const WORK = path.join(ROOT, '.install');
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(WORK, { recursive: true });

// 展示高度（CSS px）；输出为 2 倍
const ITEMS = [
  // 圣诞树：数量可以单独设置（最多 30 棵），基础高度给得比其它装饰高
  { id: 'xmas-tree-1', file: 'decor-xmas-tree-1.png', kind: 'tree', hCss: 76, label: '圣诞树-金星彩灯' },
  { id: 'xmas-tree-2', file: 'decor-xmas-tree-2.png', kind: 'tree', hCss: 76, label: '圣诞树-暖光彩球' },
  { id: 'tree-99', file: 'decor-tree-99.png', kind: 'tree', hCss: 56, label: '圣诞树-99' },
  { id: 'tree-layer5', file: 'decor-tree-layer5.png', kind: 'tree', hCss: 56, label: '圣诞树-雪灯' },
  { id: 'tree-11', file: 'decor-tree-11.png', kind: 'tree', hCss: 56, label: '圣诞树-彩球' },
  { id: 'tree-22', file: 'decor-tree-22.png', kind: 'tree', hCss: 56, label: '圣诞树-双树' },
  { id: 'snowman-2220', file: 'decor-snowman-2220.png', kind: 'snowman', hCss: 44, label: '雪人-2220' },
  { id: 'snowman-1-0', file: 'decor-snowman-1-0.png', kind: 'snowman', hCss: 44, label: '雪人-红围巾' },
  { id: 'snowman-0', file: 'decor-snowman-0.png', kind: 'snowman', hCss: 44, label: '雪人-蓝围巾' },
  { id: 'snowman-7770', file: 'decor-snowman-7770.png', kind: 'snowman', hCss: 44, label: '雪人-绿围巾' },
  { id: 'snowman-5', file: 'decor-snowman-5.png', kind: 'snowman', hCss: 44, label: '雪人-红格纹围巾' },
  { id: 'snowman-6', file: 'decor-snowman-6.png', kind: 'snowman', hCss: 44, label: '雪人-奶白围巾' },
  { id: 'snowman-7', file: 'decor-snowman-7.png', kind: 'snowman', hCss: 44, label: '雪人-雪花帽蓝围巾' },
  { id: 'snowman-8', file: 'decor-snowman-8.png', kind: 'snowman', hCss: 44, label: '雪人-红白条纹围巾' },
  { id: 'snowman-9', file: 'decor-snowman-9.png', kind: 'snowman', hCss: 44, label: '雪人-绿帽红围巾' },
  { id: 'house-21', file: 'decor-house-21.png', kind: 'house', hCss: 60, label: '小房子-双老虎窗' },
  { id: 'house-55', file: 'decor-house-55.png', kind: 'house', hCss: 60, label: '小房子-门廊' },
  { id: 'house-3', file: 'decor-house-3.png', kind: 'house', hCss: 62, label: '圣诞小屋-红墙蓝顶' },
  { id: 'house-4', file: 'decor-house-4.png', kind: 'house', hCss: 62, label: '圣诞小屋-砖墙红顶' },
  { id: 'house-5', file: 'decor-house-5.png', kind: 'house', hCss: 62, label: '圣诞小屋-姜饼屋' },
  { id: 'gift-1', file: 'decor-gift-1.png', kind: 'gift', hCss: 34, label: '圣诞礼物-礼盒堆' },
  { id: 'gift-2', file: 'decor-gift-2.png', kind: 'gift', hCss: 36, label: '圣诞礼物-绿盒铃铛' },
  { id: 'gift-3', file: 'decor-gift-3.png', kind: 'gift', hCss: 34, label: '圣诞礼物-三盒' },
  { id: 'gift-4', file: 'decor-gift-4.png', kind: 'gift', hCss: 38, label: '圣诞礼物-四盒' },
  { id: 'cookie-1', file: 'decor-cookie-1.png', kind: 'cookie', hCss: 34, label: '姜饼人-绿领结' },
  { id: 'cookie-2', file: 'decor-cookie-2.png', kind: 'cookie', hCss: 36, label: '姜饼人-拿拐杖' },
  { id: 'cane-1', file: 'decor-cane-1.png', kind: 'cane', hCss: 32, label: '拐杖糖-绿蝴蝶结' },
  { id: 'cane-2', file: 'decor-cane-2.png', kind: 'cane', hCss: 32, label: '拐杖糖-红绿条纹' },
  { id: 'lights-1', file: 'decor-lights-1.png', kind: 'light', hCss: 42, label: '彩灯串-十只灯' },
  { id: 'lights-2', file: 'decor-lights-2.png', kind: 'light', hCss: 42, label: '彩灯串-六只灯' },
];

/**
 * 读 PNG：有些导出文件在 IEND 之后还带着多余的字节，pngjs 会报
 * “unrecognised content at end of stream”，这里先截断到 IEND。
 */
function readPng(file) {
  const buf = fs.readFileSync(file);
  let off = 8;
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    off += 12 + len;
    if (type === 'IEND') break;
  }
  return PNG.sync.read(buf.subarray(0, off));
}

function alphaBox(p) {
  let minX = p.width, minY = p.height, maxX = -1, maxY = -1;
  for (let y = 0; y < p.height; y++) {
    for (let x = 0; x < p.width; x++) {
      if (p.data[(y * p.width + x) * 4 + 3] > 4) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return { x: 0, y: 0, w: p.width, h: p.height };
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

function resizeArea(p, box, outW, outH) {
  const out = new PNG({ width: outW, height: outH });
  const sx = box.w / outW;
  const sy = box.h / outH;
  for (let ty = 0; ty < outH; ty++) {
    const y0 = box.y + ty * sy;
    const y1 = box.y + (ty + 1) * sy;
    const iy0 = Math.floor(y0);
    const iy1 = Math.max(iy0 + 1, Math.ceil(y1));
    for (let tx = 0; tx < outW; tx++) {
      const x0 = box.x + tx * sx;
      const x1 = box.x + (tx + 1) * sx;
      const ix0 = Math.floor(x0);
      const ix1 = Math.max(ix0 + 1, Math.ceil(x1));
      let sumA = 0, sumR = 0, sumG = 0, sumB = 0, count = 0;
      for (let y = iy0; y < iy1; y++) {
        for (let x = ix0; x < ix1; x++) {
          if (x < box.x || y < box.y || x >= box.x + box.w || y >= box.y + box.h) continue;
          const i = (y * p.width + x) * 4;
          const a = p.data[i + 3] / 255;
          sumA += a;
          sumR += p.data[i] * a;
          sumG += p.data[i + 1] * a;
          sumB += p.data[i + 2] * a;
          count++;
        }
      }
      const o = (ty * outW + tx) * 4;
      if (count === 0 || sumA <= 0.0001) {
        out.data[o + 3] = 0;
        continue;
      }
      out.data[o] = Math.round(sumR / sumA);
      out.data[o + 1] = Math.round(sumG / sumA);
      out.data[o + 2] = Math.round(sumB / sumA);
      out.data[o + 3] = Math.round((sumA / count) * 255);
    }
  }
  return out;
}

const results = [];
for (const item of ITEMS) {
  const src = readPng(path.join(SRC, item.file));
  const box = alphaBox(src);
  const outH = item.hCss * 2;
  const outW = Math.max(1, Math.round((box.w / box.h) * outH));
  const png = resizeArea(src, box, outW, outH);
  const outFile = path.join(OUT, `${item.id}.png`);
  fs.writeFileSync(outFile, PNG.sync.write(png));
  results.push({ ...item, png, outW, outH });
  console.log(`${item.id}: ${src.width}x${src.height} bbox ${box.w}x${box.h} -> ${outW}x${outH} (${item.hCss} CSS high)`);
}

// 预览拼图（深色底）
const PAD = 14;
const sheetW = results.reduce((s, r) => s + r.outW + PAD, PAD);
const sheetH = Math.max(...results.map((r) => r.outH)) + PAD * 2;
const sheet = new PNG({ width: sheetW, height: sheetH });
for (let i = 0; i < sheet.data.length; i += 4) {
  sheet.data[i] = 18; sheet.data[i + 1] = 34; sheet.data[i + 2] = 52; sheet.data[i + 3] = 255;
}
let ox = PAD;
for (const r of results) {
  const oy = sheetH - PAD - r.outH;
  for (let y = 0; y < r.outH; y++) {
    for (let x = 0; x < r.outW; x++) {
      const si = (y * r.outW + x) * 4;
      const a = r.png.data[si + 3] / 255;
      if (a <= 0) continue;
      const oi = ((oy + y) * sheetW + ox + x) * 4;
      for (let c = 0; c < 3; c++) {
        sheet.data[oi + c] = Math.round(r.png.data[si + c] * a + sheet.data[oi + c] * (1 - a));
      }
      sheet.data[oi + 3] = 255;
    }
  }
  ox += r.outW + PAD;
}
fs.writeFileSync(path.join(WORK, 'preview-decor.png'), PNG.sync.write(sheet));
console.log('preview ->', path.join(WORK, 'preview-decor.png'));
