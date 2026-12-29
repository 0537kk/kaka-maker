// Internal archive of externally completed invoice/contract evidence only.
// This is NOT a PDF parser, a tax verification service, or electronic signing.
// Routes are responsible for strict authenticated role/tenant/record checks.
// Treat the original bytes as opaque, provide attachment-only downloads,
// and never render, evaluate, rewrite or publish an uploaded document.
import crypto from 'node:crypto';
import {HttpError} from './crud.js';

export const MAX_EVIDENCE_BYTES=5*1024*1024;
export const MAX_EVIDENCE_BASE64=4*Math.ceil(MAX_EVIDENCE_BYTES/3);
const FILES=Object.freeze({
  issued:'invoice-issued.pdf',red:'invoice-red.pdf',void:'invoice-void.pdf',contract:'contract-record.pdf',
});
const invalidPdf=()=>new HttpError(400,'请提供实际外部取得的 PDF 凭证（纯 Base64 原始文件）。','invalid_evidence_pdf');
const tooLarge=()=>new HttpError(413,'PDF 凭证不能超过 5 MiB。','evidence_too_large');
const invalidKind=()=>new HttpError(400,'凭证类型不受支持。','invalid_evidence_kind');
const badStored=()=>new HttpError(409,'已登记凭证的文件完整性无法确认，请联系管理员核对。','evidence_integrity_failed');
const digest=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');

function basicPdfContainer(bytes){
  if(!Buffer.isBuffer(bytes)||bytes.length<15||bytes.length>MAX_EVIDENCE_BYTES)return false;
  // Deliberately require a PDF version line starting at byte zero, and the
  // final EOF marker followed only by limited PDF whitespace. Incremental
  // updates and external signatures remain intact. These checks identify
  // the expected container; they do NOT prove validity or absence of active
  // PDF features. Accordingly the bytes must always be treated as untrusted.
  const head=bytes.subarray(0,16).toString('latin1');
  if(!/^%PDF-(?:1\.[0-7]|2\.0)(?:\r\n|\r|\n)/.test(head))return false;
  const tail=bytes.subarray(Math.max(0,bytes.length-2048)).toString('latin1');
  return /(?:\r\n|\r|\n)%%EOF[ \t\r\n\f]{0,1024}$/.test(tail);
}

export function parseEvidencePdf(value){
  // Validate encoded and decoded sizes before allocating the decoded bytes.
  if(typeof value!=='string'||!value.length)throw invalidPdf();
  if(value.length>MAX_EVIDENCE_BASE64)throw tooLarge();
  if(value.length%4!==0||!/^[A-Za-z0-9+/]+={0,2}$/.test(value))throw invalidPdf();
  const padding=value.endsWith('==')?2:value.endsWith('=')?1:0;
  const size=value.length/4*3-padding;
  if(size>MAX_EVIDENCE_BYTES)throw tooLarge();
  if(size<1)throw invalidPdf();
  const bytes=Buffer.from(value,'base64');
  // Node's permissive decoder silently accepts malformed/padded input.
  // Require identical canonical base64, including zero padding bits.
  if(bytes.length!==size||bytes.toString('base64')!==value||!basicPdfContainer(bytes))throw invalidPdf();
  return {bytes,sha256:digest(bytes),size_bytes:bytes.length};
}

export function sendEvidencePdf(reply,kind,storedBytes,expectedSha,expectedSize){
  if(typeof kind!=='string'||!Object.hasOwn(FILES,kind))throw invalidKind();
  // node:sqlite yields Uint8Array for BLOBs. No strings, file paths, URLs,
  // renderer-selected filenames or transformations may enter this helper.
  if(!(storedBytes instanceof Uint8Array)||storedBytes.byteLength<15||storedBytes.byteLength>MAX_EVIDENCE_BYTES||
     typeof expectedSha!=='string'||!/^[a-f0-9]{64}$/.test(expectedSha)||
     (expectedSize!==undefined&&(!Number.isSafeInteger(expectedSize)||expectedSize!==storedBytes.byteLength)))throw badStored();
  const bytes=Buffer.from(storedBytes);
  if(!basicPdfContainer(bytes)||digest(bytes)!==expectedSha)throw badStored();
  // Check the integrity of the precise bytes to send before setting any
  // download header, so failures remain normal non-document error replies.
  return reply.headers({
    'Content-Type':'application/octet-stream',
    'Content-Length':String(bytes.length),
    'Content-Disposition':'attachment; filename="'+FILES[kind]+'"',
    'Cache-Control':'private, no-store, max-age=0',
    'Pragma':'no-cache',
    'X-Content-Type-Options':'nosniff',
    'X-Frame-Options':'DENY',
    'Content-Security-Policy':"sandbox; default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    'Cross-Origin-Resource-Policy':'same-origin',
    'Referrer-Policy':'no-referrer',
  }).send(bytes);
}
