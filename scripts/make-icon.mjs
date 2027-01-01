// Run on macOS with node scripts/make-icon.mjs. Keep the supplied transparent
// artwork in desktop/build/icon.png as the single source for all resolutions.
import {execFileSync} from 'node:child_process';
import {copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const desktop = fileURLToPath(new URL('../desktop/', import.meta.url));
const build = join(desktop, 'build');
const source = join(build, 'icon.png');
const iconset = join(build, 'icon.iconset');
const assets = join(desktop, 'src', 'assets');
const temp = mkdtempSync(join(tmpdir(), 'desktop-icons-'));
const sizes = [16, 24, 32, 48, 64, 96, 128, 256];

// ICO directory entries point to PNG payloads with their original alpha.
function windowsIcon() {
  const entries = Buffer.alloc(6 + 16 * sizes.length);
  entries.writeUInt16LE(1, 2);
  entries.writeUInt16LE(sizes.length, 4);
  let offset = entries.length;
  const frames = sizes.map((size, i) => {
    const png = readFileSync(join(temp, size + '.png'));
    const at = 6 + 16 * i;
    entries[at] = entries[at + 1] = size === 256 ? 0 : size;
    entries.writeUInt16LE(1, at + 4);
    entries.writeUInt16LE(32, at + 6);
    entries.writeUInt32LE(png.length, at + 8);
    entries.writeUInt32LE(offset, at + 12);
    offset += png.length;
    return png;
  });
  return Buffer.concat([entries, ...frames]);
}

try {
  mkdirSync(iconset, {recursive: true});
  mkdirSync(assets, {recursive: true});
  for (const size of [...sizes, 512, 1024]) {
    execFileSync('sips', ['-z', String(size), String(size), source, '--out', join(temp, size + '.png')]);
  }
  for (const size of [16, 32, 128, 256, 512]) {
    const name = join(iconset, `icon_${size}x${size}`);
    copyFileSync(join(temp, size + '.png'), name + '.png');
    copyFileSync(join(temp, size * 2 + '.png'), name + '@2x.png');
  }
  execFileSync('iconutil', ['-c', 'icns', iconset, '-o', join(build, 'icon.icns')]);
  writeFileSync(join(build, 'icon.ico'), windowsIcon());
  copyFileSync(join(temp, '512.png'), join(assets, 'brand-logo.png'));
} finally {
  rmSync(temp, {recursive: true, force: true});
}
