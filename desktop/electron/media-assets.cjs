// 生成媒体的本机落盘：只接受真实图片/音频/视频字节，拒绝网页、脚本和任意协议。
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const LIMITS = { image: 30 * 1024 * 1024, audio: 80 * 1024 * 1024, video: 500 * 1024 * 1024 };
const MIME_EXT = {
  image: { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' },
  audio: { 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/aac': 'aac', 'audio/flac': 'flac' },
  video: { 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov' },
};
const EXT_MIME = {
  image: { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' },
  audio: { mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac' },
  video: { mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime' },
};
const ALLOWED_HOST_SUFFIXES = ['.volces.com', '.volcengine.com', '.byteimg.com', '.volccdn.com', '.bytecdntp.com'];

function mediaKind(kind) {
  if (!Object.prototype.hasOwnProperty.call(LIMITS, kind)) throw new Error('不支持的媒体类型');
  return kind;
}

function mimeFromType(kind, contentType = '') {
  const clean = String(contentType).split(';')[0].trim().toLowerCase();
  const canonical = { 'image/jpg': 'image/jpeg', 'audio/mp3': 'audio/mpeg', 'audio/x-wav': 'audio/wav', 'audio/wave': 'audio/wav', 'audio/x-m4a': 'audio/mp4' }[clean] || clean;
  return MIME_EXT[mediaKind(kind)][canonical] ? canonical : null;
}

function mimeFromPath(kind, fileUrl) {
  const ext = path.posix.extname(String(fileUrl || '').split('?')[0]).slice(1).toLowerCase();
  return EXT_MIME[mediaKind(kind)][ext] || null;
}

function hasMagic(kind, mime, b) {
  if (!Buffer.isBuffer(b) || b.length < 4) return false;
  const ascii = (start, end) => b.subarray(start, end).toString('ascii');
  if (kind === 'image') {
    if (mime === 'image/png') return b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    if (mime === 'image/jpeg') return b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
    if (mime === 'image/gif') return ['GIF87a', 'GIF89a'].includes(ascii(0, 6));
    if (mime === 'image/webp') return b.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP';
  }
  if (kind === 'audio') {
    if (mime === 'audio/mpeg') return ascii(0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0);
    if (mime === 'audio/wav') return b.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WAVE';
    if (mime === 'audio/ogg') return ascii(0, 4) === 'OggS';
    if (mime === 'audio/flac') return ascii(0, 4) === 'fLaC';
    if (mime === 'audio/aac') return b[0] === 0xff && (b[1] & 0xf6) === 0xf0;
    if (mime === 'audio/mp4') return b.length >= 8 && ascii(4, 8) === 'ftyp';
  }
  if (kind === 'video') {
    if (mime === 'video/mp4' || mime === 'video/quicktime') return b.length >= 8 && ascii(4, 8) === 'ftyp';
    if (mime === 'video/webm') return b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3;
  }
  return false;
}

function validateBytes(kind, mime, buf) {
  mediaKind(kind);
  if (!buf.length || buf.length > LIMITS[kind]) throw new Error('生成媒体文件为空或超过大小限制');
  if (!MIME_EXT[kind][mime] || !hasMagic(kind, mime, buf)) throw new Error('返回内容不是受支持的媒体文件，未保存');
  return { mime, ext: MIME_EXT[kind][mime], size: buf.length };
}

/** 解码 data URL；仅限受支持媒体 MIME 的 base64。 */
function decodeMediaDataUrl(kind, value) {
  mediaKind(kind);
  const raw = String(value || '');
  const head = raw.slice(0, 160);
  const m = /^data:([^;,]+);base64,/i.exec(head);
  if (!m) throw new Error('媒体数据格式不正确');
  const mime = mimeFromType(kind, m[1]);
  if (!mime) throw new Error('返回内容不是受支持的媒体类型，未保存');
  const encoded = raw.slice(m[0].length);
  if (!encoded || encoded.length > Math.ceil(LIMITS[kind] / 3) * 4 + 8) throw new Error('生成媒体文件为空或超过大小限制');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length % 4 !== 0) throw new Error('媒体数据损坏，未保存');
  const buf = Buffer.from(encoded, 'base64');
  validateBytes(kind, mime, buf);
  return { buffer: buf, mime, ext: MIME_EXT[kind][mime] };
}

function validateMediaUrl(raw, localTest = false) {
  let u;
  try { u = new URL(String(raw || '')); } catch { throw new Error('生成媒体下载地址不正确'); }
  if (u.username || u.password) throw new Error('生成媒体下载地址不能包含账号信息');
  if (localTest && ['127.0.0.1', 'localhost'].includes(u.hostname) && ['http:', 'https:'].includes(u.protocol)) return u;
  if (u.protocol !== 'https:' || (u.port && u.port !== '443')) throw new Error('仅允许从火山方舟官方 HTTPS 媒体地址下载');
  const host = u.hostname.toLowerCase();
  if (!ALLOWED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) throw new Error('生成媒体下载地址不是受信任的火山方舟存储域名');
  return u;
}

async function downloadMediaUrl(kind, rawUrl, { fetchImpl = fetch, localTest = process.env.KAKA_E2E_LOCAL_MEDIA === '1', signal } = {}) {
  mediaKind(kind);
  let current = validateMediaUrl(rawUrl, localTest);
  const started = Date.now();
  for (let redirects = 0; redirects <= 3; redirects += 1) {
    const res = await fetchImpl(current.href, {
      method: 'GET', redirect: 'manual', headers: { Accept: '*/*' },
      signal: signal || AbortSignal.timeout(120000),
    });
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      if (redirects === 3) throw new Error('生成媒体下载重定向次数过多');
      const location = res.headers.get('location');
      if (!location) throw new Error('生成媒体下载被重定向但缺少目标地址');
      current = validateMediaUrl(new URL(location, current).href, localTest);
      continue;
    }
    if (!res.ok) throw new Error(`生成媒体下载失败（HTTP ${res.status}）`);
    let mime = mimeFromType(kind, res.headers.get('content-type') || '');
    if (!mime) mime = mimeFromPath(kind, current.href);
    if (!mime) throw new Error('下载到的不是受支持的媒体类型，未保存');
    const declared = Number(res.headers.get('content-length') || 0);
    if (declared > LIMITS[kind]) throw new Error('生成媒体文件超过大小限制，未保存');
    if (!res.body) throw new Error('生成媒体下载为空');
    const chunks = []; let total = 0;
    for await (const chunk of res.body) {
      const part = Buffer.from(chunk);
      total += part.length;
      if (total > LIMITS[kind]) throw new Error('生成媒体文件超过大小限制，未保存');
      chunks.push(part);
    }
    if (Date.now() - started > 180000) throw new Error('生成媒体下载超时');
    const buffer = Buffer.concat(chunks);
    validateBytes(kind, mime, buffer);
    return { buffer, mime, ext: MIME_EXT[kind][mime] };
  }
  throw new Error('生成媒体下载失败');
}

/** 把已验证的媒体原子写入项目 assets 目录；文件名由主进程生成，不信任渲染层路径。 */
function saveMediaAsset(projectDir, kind, asset, now = new Date()) {
  if (!asset || !Buffer.isBuffer(asset.buffer)) throw new Error('没有可保存的媒体数据');
  const checked = validateBytes(kind, asset.mime, asset.buffer);
  const dir = path.join(projectDir, 'assets');
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const st=fs.lstatSync(dir);if(st.isSymbolicLink()||!st.isDirectory())throw new Error('素材目录不能是链接或非目录');
  const stamp = now.toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  const name = `generated-${kind}-${stamp}-${crypto.randomBytes(4).toString('hex')}.${checked.ext}`;
  const abs = path.join(dir, name);
  const tmp = `${abs}.kaka-tmp-${crypto.randomBytes(12).toString('hex')}`;
  fs.writeFileSync(tmp,asset.buffer,{flag:'wx',mode:0o600});
  try { fs.renameSync(tmp, abs); } catch (e) { try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ } throw e; }
  return { path: `assets/${name}`, size: asset.buffer.length, mime: asset.mime };
}

module.exports = { LIMITS, mediaKind, mimeFromType, mimeFromPath, validateBytes, decodeMediaDataUrl, validateMediaUrl, downloadMediaUrl, saveMediaAsset };
