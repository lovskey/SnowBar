/**
 * 加油站图标：裁掉透明留白和底部的浅灰投影 + 面积平均缩到 2.8 倍显示尺寸。
 * 输入：assets-src/fuel-station.png（原始透明 PNG）
 * 输出：src/assets/fuel-station.png（56px 宽，透明背景；显示时缩到 20px）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'assets-src', 'fuel-station.png');
const OUT = path.join(ROOT, 'src', 'assets', 'fuel-station.png');
const TARGET_W = 56;
const PAD = 2;

const src = PNG.sync.read(fs.readFileSync(SRC));
const { width: sw, height: sh, data } = src;

// 1) 只按不透明的主体找包围盒（alpha ≥ 200）：这样底部那圈很淡的灰色投影会被裁掉
let minX = sw;
let minY = sh;
let maxX = -1;
let maxY = -1;
for (let y = 0; y < sh; y++) {
  for (let x = 0; x < sw; x++) {
    if (data[(y * sw + x) * 4 + 3] < 200) continue;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
}
if (maxX < minX || maxY < minY) throw new Error('加油站素材是空的');

const cropX = Math.max(0, minX - PAD);
const cropY = Math.max(0, minY - PAD);
const cropW = Math.min(sw, maxX + PAD + 1) - cropX;
const cropH = Math.min(sh, maxY + PAD + 1) - cropY;

// 2) 面积平均缩放（预乘 alpha，避免透明边缘发黑）
const outW = TARGET_W;
const outH = Math.max(1, Math.round((cropH * outW) / cropW));
const out = new PNG({ width: outW, height: outH });
for (let oy = 0; oy < outH; oy++) {
  const y0 = cropY + Math.floor((oy * cropH) / outH);
  const y1 = cropY + Math.max(y0 - cropY + 1, Math.ceil(((oy + 1) * cropH) / outH));
  for (let ox = 0; ox < outW; ox++) {
    const x0 = cropX + Math.floor((ox * cropW) / outW);
    const x1 = cropX + Math.max(x0 - cropX + 1, Math.ceil(((ox + 1) * cropW) / outW));
    let r = 0;
    let g = 0;
    let b = 0;
    let a = 0;
    let count = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * sw + x) * 4;
        const alpha = data[i + 3] / 255;
        r += data[i] * alpha;
        g += data[i + 1] * alpha;
        b += data[i + 2] * alpha;
        a += alpha;
        count++;
      }
    }
    const oi = (oy * outW + ox) * 4;
    if (a <= 0) {
      out.data[oi] = 0;
      out.data[oi + 1] = 0;
      out.data[oi + 2] = 0;
      out.data[oi + 3] = 0;
      continue;
    }
    out.data[oi] = Math.round(r / a);
    out.data[oi + 1] = Math.round(g / a);
    out.data[oi + 2] = Math.round(b / a);
    out.data[oi + 3] = Math.round((a / count) * 255);
  }
}

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, PNG.sync.write(out));
console.log(`fuel-station: ${cropW}×${cropH} → ${outW}×${outH}  ${path.relative(ROOT, OUT)}`);
