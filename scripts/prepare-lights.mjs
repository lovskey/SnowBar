// 彩灯串：两组素材，每组两帧（亮 / 暗），用于 2fps 轮播闪烁。
// 输入：src/assets/lights{组}-{帧}.png
// 输出：src/assets/decor/lights-{组}-{帧}.png，尺寸为显示尺寸的 2 倍（DPR 2 清晰度）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src', 'assets');
const OUT = path.join(SRC, 'decor');
fs.mkdirSync(OUT, { recursive: true });

// 每组两帧；两帧必须同尺寸，输出也按同一裁切框缩放，保证轮播时画面不跳
const GROUPS = [
  { id: 'lights-1', files: ['lights1-1.png', 'lights1-2.png'], hCss: 42, label: '彩灯串-A' },
  { id: 'lights-2', files: ['lights2-1.png', 'lights2-2.png'], hCss: 42, label: '彩灯串-B' },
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

/** 预乘 alpha 的区域平均缩放：透明像素不会把颜色渗进边缘 */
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

for (const group of GROUPS) {
  const frames = group.files.map((file) => readPng(path.join(SRC, file)));
  const first = frames[0];
  if (frames.some((p) => p.width !== first.width || p.height !== first.height)) {
    throw new Error(`${group.id}: 同组两帧尺寸不一致，轮播会跳动`);
  }
  // 两帧共用同一个裁切框和输出尺寸，避免切换帧时整体位移
  const box = alphaBox(first);
  const outH = group.hCss * 2;
  const outW = Math.max(1, Math.round((box.w / box.h) * outH));

  frames.forEach((png, i) => {
    const out = resizeArea(png, box, outW, outH);
    const outFile = path.join(OUT, `${group.id}-${i + 1}.png`);
    fs.writeFileSync(outFile, PNG.sync.write(out));
    console.log(`${group.id} frame ${i + 1}: ${png.width}x${png.height} bbox ${box.w}x${box.h} -> ${outW}x${outH}`);
  });
  console.log(`  ${group.label}: ${group.files.length} 帧，显示高度 ${group.hCss} CSS px`);
}
