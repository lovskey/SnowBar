// 把 tauri build 的产物同步到 dist/：
//   src-tauri/target/release/<cargo 名>.exe            -> dist/<productName>.exe
//   src-tauri/target/release/bundle/nsis/*_x64-setup.exe -> dist/<同名>
// 用法：npm run package（= tauri build + 本脚本）
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const conf = JSON.parse(readFileSync(join(root, 'src-tauri', 'tauri.conf.json'), 'utf8'));
const product = conf.productName ?? 'app';
const version = conf.version ?? '0.0.0';

// Cargo 的可执行文件名来自 [package] name，可能和 productName 不同（这里是 snowbar vs SnowBar）
const cargoToml = readFileSync(join(root, 'src-tauri', 'Cargo.toml'), 'utf8');
const cargoName = (cargoToml.match(/^\s*name\s*=\s*"([^"]+)"/m) ?? [])[1] ?? product;

const releaseDir = join(root, 'src-tauri', 'target', 'release');
const distDir = join(root, 'dist');
mkdirSync(distDir, { recursive: true });

const outputs = [];
const warnings = [];

function copy(from, to, label) {
  copyFileSync(from, to);
  const size = (statSync(to).size / 1048576).toFixed(2);
  outputs.push(`${label}: dist/${to.split(/[\\/]/).pop()}  (${size} MB)`);
}

// 1) 免安装 exe
const exeCandidates = [
  join(releaseDir, `${cargoName}.exe`),
  join(releaseDir, `${product}.exe`)
];
const exe = exeCandidates.find((p) => existsSync(p));
if (exe) {
  copy(exe, join(distDir, `${product}.exe`), '免安装版');
} else {
  warnings.push(`找不到 release exe：${exeCandidates.join(' / ')}（先跑 tauri build）`);
}

// 2) 安装包：优先匹配当前版本的 setup，否则取最新修改的那个
const nsisDir = join(releaseDir, 'bundle', 'nsis');
if (existsSync(nsisDir)) {
  const setups = readdirSync(nsisDir).filter((f) => f.toLowerCase().endsWith('.exe'));
  const versioned = setups.filter((f) => f.includes(`_${version}_`));
  const pick = (versioned.length ? versioned : setups).sort(
    (a, b) => statSync(join(nsisDir, b)).mtimeMs - statSync(join(nsisDir, a)).mtimeMs
  )[0];
  if (pick) {
    copy(join(nsisDir, pick), join(distDir, pick), '安装包');
    // 清掉 dist 里同产品但旧版本的安装包，避免混淆
    for (const old of readdirSync(distDir)) {
      if (old.toLowerCase().endsWith('-setup.exe') && old !== pick && old.startsWith(product)) {
        rmSync(join(distDir, old));
        warnings.push(`已删除旧安装包：dist/${old}`);
      }
    }
  } else {
    warnings.push(`bundle/nsis 里没有安装包（用了 --no-bundle?）`);
  }
} else {
  warnings.push(`没有 bundle/nsis 目录（用了 --no-bundle?），只同步了免安装 exe`);
}

console.log(`\n${product} ${version} 已打包到 dist:`);
for (const line of outputs) console.log(`  - ${line}`);
if (warnings.length) {
  console.log('');
  for (const line of warnings) console.log(`  ! ${line}`);
}
