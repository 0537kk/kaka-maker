import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const media = require('../electron/media-assets.cjs');

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const MP3 = Buffer.from('ID3\x04\x00\x00\x00\x00\x00\x00kaka-audio');
const MP4 = Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);

test('媒体保存只接受真实图片/音频/视频字节，拒绝伪装图片与网页', () => {
  const png = media.decodeMediaDataUrl('image', `data:image/png;base64,${PNG.toString('base64')}`);
  assert.equal(png.mime, 'image/png'); assert.equal(png.ext, 'png'); assert.deepEqual(png.buffer, PNG);
  assert.equal(media.decodeMediaDataUrl('audio', `data:audio/mpeg;base64,${MP3.toString('base64')}`).ext, 'mp3');
  assert.equal(media.decodeMediaDataUrl('video', `data:video/mp4;base64,${MP4.toString('base64')}`).ext, 'mp4');
  assert.throws(() => media.decodeMediaDataUrl('image', `data:image/svg+xml;base64,${Buffer.from('<svg/>').toString('base64')}`), /不受支持|不是受支持/);
  assert.throws(() => media.decodeMediaDataUrl('image', `data:image/png;base64,${Buffer.from('<html>not png</html>').toString('base64')}`), /不是受支持的媒体/);
  assert.throws(() => media.decodeMediaDataUrl('image', `data:text/html;base64,${Buffer.from('<script/>').toString('base64')}`), /不受支持|不是受支持/);
  assert.throws(() => media.decodeMediaDataUrl('video', `data:video/mp4;base64,${PNG.toString('base64')}`), /不是受支持的媒体/);
  assert.throws(() => media.decodeMediaDataUrl('image', 'data:image/png;base64,@@@'), /损坏|不正确/);
  assert.throws(() => media.validateBytes('image', 'image/png', Buffer.alloc(0)), /大小限制/);
});

test('媒体下载 URL 只允许可信火山官方 HTTPS 域名，测试模式才允许本机', () => {
  assert.equal(media.validateMediaUrl('https://ark-content-generation-v2-cn-beijing.tos-cn-beijing.volces.com/object/video.mp4').hostname.includes('volces.com'), true);
  assert.equal(media.validateMediaUrl('https://result.byteimg.com/p/a.png').hostname, 'result.byteimg.com');
  for (const bad of ['http://result.byteimg.com/a.png', 'https://evil.com/a.png', 'https://byteimg.com.evil.test/a', 'https://user:pass@result.byteimg.com/a', 'file:///etc/passwd', 'javascript:alert(1)', 'https://result.byteimg.com:8443/a']) assert.throws(() => media.validateMediaUrl(bad), /HTTPS|可信|域名|端口|账号|不正确/);
  assert.equal(media.validateMediaUrl('http://127.0.0.1:1234/a.mp4', true).hostname, '127.0.0.1');
  assert.throws(() => media.validateMediaUrl('http://127.0.0.1:1234/a.mp4'), /HTTPS|可信|域名/);
});

test('下载后校验 MIME/魔数/大小，不把 HTML 错误页保存为媒体', async () => {
  const server = http.createServer((req, res) => {
    if (req.url === '/a.png') { res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(PNG); return; }
    if (req.url === '/redirect') { res.writeHead(302, { Location: '/a.png' }); res.end(); return; }
    if (req.url === '/bad-redirect') { res.writeHead(302, { Location: 'https://evil.test/a.png' }); res.end(); return; }
    if (req.url === '/html') { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<html>error</html>'); return; }
    if (req.url === '/bad-type') { res.writeHead(200, { 'Content-Type': 'image/png' }); res.end('<html>not png</html>'); return; }
    res.writeHead(404); res.end('missing');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const got = await media.downloadMediaUrl('image', `${base}/redirect`, { localTest: true });
    assert.deepEqual(got.buffer, PNG); assert.equal(got.mime, 'image/png');
    await assert.rejects(media.downloadMediaUrl('image', `${base}/bad-redirect`, { localTest: true }), /下载地址/);
    await assert.rejects(media.downloadMediaUrl('image', `${base}/html`, { localTest: true }), /不是受支持/);
    await assert.rejects(media.downloadMediaUrl('image', `${base}/bad-type`, { localTest: true }), /不是受支持的媒体/);
    await assert.rejects(media.downloadMediaUrl('image', `${base}/missing`, { localTest: true }), /HTTP 404/);
  } finally { server.close(); }
});

test('生成媒体只写入当前项目的 assets 目录，文件名不受渲染层控制', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kaka-media-save-'));
  try {
    const a = media.saveMediaAsset(dir, 'image', { buffer: PNG, mime: 'image/png' }, new Date('2026-12-29T06:07:08Z'));
    assert.match(a.path, /^assets\/generated-image-20261229060708-[a-f0-9]{8}\.png$/); assert.equal(a.size, PNG.length); assert.equal(a.mime, 'image/png');
    assert.deepEqual(fs.readFileSync(path.join(dir, a.path)), PNG);
    assert.equal(fs.readdirSync(path.join(dir, 'assets')).some((n) => n.includes('kaka-tmp')), false);
    assert.throws(() => media.saveMediaAsset(dir, 'image', { buffer: Buffer.from('<html/>'), mime: 'image/png' }), /不是受支持的媒体/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
