// 生成应用图标：像素雪花 + 底部积雪，32x32 像素画放大到 1024
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(root, '.install', 'icon-source.png');
const ART = 32;
const SCALE = 32;
const size = ART * SCALE;
const png = new PNG({ width: size, height: size });

const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const put = (x, y, c) => {
  if (x < 0 || y < 0 || x >= ART || y >= ART) return;
  const i = (y * ART + x) * 4;
  png.data[i] = c[0];
  png.data[i + 1] = c[1];
  png.data[i + 2] = c[2];
  png.data[i + 3] = c[3] ?? 255;
};

const radius = 5.5;
const insideRound = (x, y) => {
  const dx = Math.min(x + 0.5, ART - x - 0.5);
  const dy = Math.min(y + 0.5, ART - y - 0.5);
  if (dx >= radius || dy >= radius) return true;
  const cx = dx - radius;
  const cy = dy - radius;
  return cx * cx + cy * cy <= radius * radius - 0.8;
};

// 背景：深夜蓝渐变 + 边缘高光
for (let y = 0; y < ART; y++) {
  for (let x = 0; x < ART; x++) {
    if (!insideRound(x, y)) continue;
    const t = y / (ART - 1);
    const top = hex('#103653');
    const bottom = hex('#071322');
    const mixed = [
      Math.round(top[0] + (bottom[0] - top[0]) * t),
      Math.round(top[1] + (bottom[1] - top[1]) * t),
      Math.round(top[2] + (bottom[2] - top[2]) * t),
      255,
    ];
    put(x, y, mixed);
    if (
      !insideRound(x - 1, y) ||
      !insideRound(x + 1, y) ||
      !insideRound(x, y - 1) ||
      !insideRound(x, y + 1)
    ) {
      put(x, y, hex('#2a6084'));
    }
  }
}

// 雪花（16x16，居中）
const FLAKE = [
  '.......XX.......',
  '.......XX.......',
  '...X...XX...X...',
  '....X..XX..X....',
  '.....X.XX.X.....',
  '......XXXX......',
  'XXXXXXXXXXXXXXXX',
  '......XXXX......',
  '.....X.XX.X.....',
  '....X..XX..X....',
  '...X...XX...X...',
  '.......XX.......',
];
const fx = 8;
const fy = 9;
for (let r = 0; r < FLAKE.length; r++) {
  for (let c = 0; c < 16; c++) {
    if (FLAKE[r][c] !== 'X') continue;
    const center = r >= 5 && r <= 6 && c >= 6 && c <= 9;
    put(fx + c, fy + r, center ? hex('#7de3ff') : hex('#e9f8ff'));
  }
}

// 底部积雪
for (let x = 0; x < ART; x++) {
  const topY = 26 + ((x * 7) % 3 === 0 ? 1 : 0);
  for (let y = topY; y < ART; y++) {
    if (!insideRound(x, y)) continue;
    put(x, y, y === topY ? hex('#ffffff') : hex('#dceefb'));
  }
}

// 最近邻放大
const out = new PNG({ width: size, height: size });
for (let y = 0; y < size; y++) {
  for (let x = 0; x < size; x++) {
    const si = (((y / SCALE) | 0) * ART + ((x / SCALE) | 0)) * 4;
    const di = (y * size + x) * 4;
    out.data[di] = png.data[si];
    out.data[di + 1] = png.data[si + 1];
    out.data[di + 2] = png.data[si + 2];
    out.data[di + 3] = png.data[si + 3];
  }
}
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, PNG.sync.write(out));
console.log('icon ->', OUT);
