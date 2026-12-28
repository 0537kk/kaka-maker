#!/usr/bin/env node
// 白标改名生成器：把本项目源码复制到一个新目录，并对自有源码做受控字符串替换，生成独立品牌的源码副本。
// 不在此处 npm install / 构建；生成后的目录按 README 的 4 条命令安装依赖并重新构建即可。
// 用法：node scripts/rebrand.mjs white-label/example.sprout.json --out /path/to/new-empty-or-absent-dir
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const profilePath = args.find((a) => !a.startsWith('--')) || path.join(ROOT, 'white-label', 'profile.json');
const outIdx = args.indexOf('--out');
const profile = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), profilePath), 'utf8'));
for (const k of ['slug', 'productName', 'productNameEn', 'brandShort', 'persona', 'asciiName', 'bundleId']) {
  if (!profile[k] || typeof profile[k] !== 'string') { console.error(`profile 缺少字段：${k}`); process.exit(1); }
}
if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(profile.slug)) { console.error('slug 仅允许小写字母、数字、连字符'); process.exit(1); }
if (!/^[A-Za-z][A-Za-z0-9.-]+$/.test(profile.bundleId)) { console.error('bundleId 格式不合法'); process.exit(1); }
const out = path.resolve(process.cwd(), outIdx >= 0 ? args[outIdx + 1] : path.join(ROOT, 'white-label', 'out', profile.slug));
if (!args[outIdx + 1] && outIdx >= 0) { console.error('--out 需要一个目录参数'); process.exit(1); }
if (fs.existsSync(out) && fs.readdirSync(out).length) { console.error(`输出目录已存在且非空：${out}`); process.exit(1); }
if (ROOT === out || out.startsWith(ROOT + path.sep) && out.includes(`${path.sep}white-label${path.sep}out${path.sep}`) === false) { console.error('拒绝写入源目录本身'); process.exit(1); }

// 仅复制自有源码与配置，不复制依赖、构建产物、数据库、文档与发布物
const COPY = [
  'package.json', 'cloud-api/package.json', 'cloud-api/src', 'admin-web/package.json', 'admin-web/index.html', 'admin-web/vite.config.js', 'admin-web/src',
  'desktop/package.json', 'desktop/index.html', 'desktop/vite.config.mjs', 'desktop/electron', 'desktop/src', 'desktop/scripts', 'desktop/build/icon.icns',
  'engine/kaka', 'scripts/start.mjs', 'scripts/stop.mjs', 'scripts/api-flows.mjs', 'scripts/smoke-admin.mjs', 'scripts/make-icon.py',
];
const SKIP = new Set(['node_modules', '.venv', '.git', '__pycache__', 'dist', 'out', '.DS_Store']);
fs.mkdirSync(out, { recursive: true });
for (const rel of COPY) {
  const src = path.join(ROOT, rel);
  if (!fs.existsSync(src)) continue;
  const dest = path.join(out, rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const st = fs.statSync(src);
  if (st.isDirectory()) fs.cpSync(src, dest, { recursive: true, filter: (p) => !SKIP.has(path.basename(p)) });
  else fs.copyFileSync(src, dest);
}
// 受控替换表（顺序重要：先长词，再短词；只作用于自有源码的文本文件）
const RULES = [
  ['咔咔创客', profile.productName],
  ['KAKA MAKER', profile.productNameEn],
  ['阿飞', profile.persona],
  ['咔咔', profile.brandShort],
  ['KakaMaker', profile.asciiName],
  ['cn.kakamaker.desktop', profile.bundleId],
].filter(([from, to]) => from && to !== from);
const TEXT_EXT = new Set(['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.json', '.html', '.css', '.py', '.md', '.yaml', '.yml', '.txt', '.plist']);
let changed = 0, scanned = 0;
function walk(dir) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(ent.name)) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) { walk(full); continue; }
    if (!TEXT_EXT.has(path.extname(ent.name))) continue;
    let txt = fs.readFileSync(full, 'utf8'); const before = txt; scanned += 1;
    for (const [from, to] of RULES) { if (txt.includes(from)) txt = txt.split(from).join(to); }
    if (txt !== before) { fs.writeFileSync(full, txt); changed += 1; }
  }
}
walk(out);
// 生成白标说明（不参与替换）
fs.writeFileSync(path.join(out, 'WHITE-LABEL-INFO.md'), `# ${profile.productName}（${profile.productNameEn}）\n\n由咔咔创客白标生成器创建。默认品牌短名：${profile.brandShort}；AI 人格：${profile.persona}；桌面 bundle id：${profile.bundleId}。\n\n下一步：\n1. cd cloud-api && npm install && npm run seed\n2. cd admin-web && npm install && npm run build\n3. cd desktop && npm install && npm run pack\n\n注意：内部技术标识（KAKA_* 环境变量、~/.kaka-creator 数据根、kaka:// 协议、数据库文件名）保持不变以保证兼容性；更新源 URL、图标和配色未自动替换，请按实际品牌替换。\n`);
console.log(`白标源码已生成：${out}`);
console.log(`扫描 ${scanned} 个文本文件，改写 ${changed} 个；规则：${RULES.map(([a, b]) => `${a}→${b}`).join('，')}`);
