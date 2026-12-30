// 豆包（火山方舟）真实媒体生成：图片同步、视频异步、SeedAudio 音频同步。
// 供应商 Key 只在云端使用；失败不扣分，视频失败/过期退回已预扣的积分。
import {createHash} from 'node:crypto';
import { rows, row, run, now, tx, insertRow, addPoints, parseJson } from './db.js';
import { HttpError } from './crud.js';
import { getMediaRuntime, upstreamUrl, upstreamErrorMessage, getProviderState } from './ai-provider.js';
import { PROVIDER_DEFAULTS } from './ai-provider-catalog.js';
import {assertStudentAiRequest} from './student-protection.js';
import {safeStudentUsage} from './student-ai-output.js';
import {assertStudentMediaPolicy,inlineGeneratedBytes,completeStudentGeneration,failStudentGeneration,generationReceipt} from './student-media-review.js';

const mask = (text, secret) => {
  let s = String(text || '').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 300);
  if (secret) s = s.split(secret).join('[redacted]').split(encodeURIComponent(secret)).join('[redacted]');
  return s.replace(/sk-[A-Za-z0-9_-]{8,}/g, 'sk-***').replace(/ark-[A-Za-z0-9_-]{8,}/g, 'ark-***');
};

async function upstreamFetch(rt, suffix, { method = 'POST', body, student=false, privateMedia=false, timeout = 180000, noChargeNote = '；本次未扣积分' } = {}) {
  let res;
  try {
    res = await fetch(upstreamUrl(rt.baseUrl, suffix), {
      method, redirect: 'error', headers: { Authorization: `Bearer ${rt.apiKey}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(timeout),
    });
  } catch (e) {
    const why = e?.name === 'TimeoutError' ? '响应超时' : '无法连接';
    throw new HttpError(502, `${rt.label} 媒体服务${why}，请稍后重试${noChargeNote}`, 'upstream_unreachable');
  }
  if((student||privateMedia)&&!res.ok){try{await res.body?.cancel();}catch{}throw new HttpError(res.status===429?429:502,'外部媒体服务请求未成功，请稍后重试或联系机构管理员。','upstream_error');}
  let text;
  if(student||privateMedia){const parts=[];let length=0;for await(const piece of res.body??[]){const b=Buffer.from(piece);length+=b.length;if(length>9*1024*1024)throw new HttpError(502,'媒体服务响应超出审核大小限制，未交付媒体','media_review_output_unavailable');parts.push(b);}try{text=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(parts));}catch{throw new HttpError(502,'媒体服务返回无效响应','upstream_bad_response');}}
  else text=await res.text();
  if (!res.ok) {
    const message = student?'外部媒体服务请求未成功，请稍后重试或联系机构管理员。':upstreamErrorMessage(res.status, mask(text, rt.apiKey), rt.apiKey, rt.provider);
    throw new HttpError(res.status === 429 ? 429 : 502, message, 'upstream_error');
  }
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object') throw new Error('empty');
    return parsed;
  } catch { throw new HttpError(502, `${rt.label} 返回了无法解析的响应${noChargeNote}`, 'upstream_bad_response'); }
}

function pointsFor(rowData) { return Math.max(1, Math.ceil(Number(rowData?.price_per_call) || 0)); }

// 部分 Seedream 模型默认返回 JPEG；不能把 b64_json 一律标成 PNG，否则严格落盘校验会拒绝真图。
// 只读取 Base64 开头几十字节的魔数，不信任上游自述的类型。
function sniffMediaMime(kind, value) {
  if (typeof value !== 'string' || !value || !/^[A-Za-z0-9+/]+={0,2}$/.test(value.slice(0, 64).replace(/=+$/, ''))) return '';
  const b = Buffer.from(value.slice(0, 96), 'base64');
  const ascii = (start, end) => b.subarray(start, end).toString('ascii');
  if (kind === 'image') {
    if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
    if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
    if (b.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
    if (['GIF87a', 'GIF89a'].includes(ascii(0, 6))) return 'image/gif';
  }
  if (kind === 'audio') {
    if (ascii(0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) return 'audio/mpeg';
    if (b.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WAVE') return 'audio/wav';
    if (ascii(0, 4) === 'OggS') return 'audio/ogg';
    if (ascii(0, 4) === 'fLaC') return 'audio/flac';
    if (b[0] === 0xff && (b[1] & 0xf6) === 0xf0) return 'audio/aac';
    if (b.length >= 8 && ascii(4, 8) === 'ftyp') return 'audio/mp4';
  }
  return '';
}

function base64DataUrl(kind, value) {
  if (typeof value !== 'string' || !value) return null;
  if (/^data:/i.test(value)) return value;
  const mime = sniffMediaMime(kind, value);
  return mime ? `data:${mime};base64,${value}` : null;
}

export function settleMedia(db, { model, rt, orgId, userId, meetingId, prompt, points, modality, detail = {} }) {
  const label = rt.label; const stamp = now();
  const org = row(db, 'SELECT balance_points FROM orgs WHERE id = ?', [orgId]);
  if (!org || Number(org.balance_points || 0) < points) throw new HttpError(402, '机构积分余额不足，请联系机构管理员充值后再试', 'insufficient_points');
  const balance = addPoints(db, orgId, { userId, kind: 'ai_usage', points: -points, note: `${label} · ${model.name}（${modality === 'image' ? '生图' : modality === 'video' ? '视频' : '音频'} ${points} 积分/次）`, refType: `ai_${modality}`, refId: null });
  const usage_id = insertRow(db, 'usage_records', {
    org_id: orgId, user_id: userId, meeting_id: meetingId ?? null, model: model.name, modality,
    input_tokens: 0, output_tokens: 0, points, upstream_cost: 0, source: rt.provider,
    detail: JSON.stringify({ provider_label: label, upstream_model: rt.upstreamModel, cost_basis: `按次平台积分；${label} 供应商费用以官方账单为准`, ...detail }),
    created_at: stamp,
  });
  return { points, balance_points: balance, usage_id };
}

function findMediaUrl(payload, kind) {
  const content = payload?.content;
  if (kind === 'audio') {
    const candidates = [
      content?.audios?.[0]?.url, content?.audios?.[0]?.audio_url, content?.audio?.url, content?.audio_url,
      payload?.audio?.url, payload?.audios?.[0]?.url, payload?.data?.[0]?.url, payload?.output?.audio?.url,
      content?.audios?.[0]?.b64_json, payload?.data?.[0]?.b64_json,
    ];
    const found = candidates.find(v => typeof v === 'string' && v.length > 0);
    if (!found) return null;
    if (found.startsWith('data:') || /^https?:\/\//i.test(found)) return found;
    return base64DataUrl('audio', found);
  }
  const item = payload?.data?.[0] || payload?.images?.[0] || {};
  if (typeof item.b64_json === 'string' && item.b64_json) return base64DataUrl('image', item.b64_json);
  if (typeof item.url === 'string' && /^(https?:\/\/|data:image\/)/i.test(item.url)) return item.url;
  return null;
}

/** 豆包图片真实同步接口。 */
export async function generateImage(db, { req, orgId, userId, prompt, model, meetingId }) {
  const rt = getMediaRuntime(db, model); const points = pointsFor(model);
  const balance = row(db, 'SELECT balance_points FROM orgs WHERE id = ?', [orgId]);
  if (!balance || Number(balance.balance_points || 0) < points) throw new HttpError(402, '机构积分余额不足，请联系机构管理员充值后再试', 'insufficient_points');
  assertStudentAiRequest(db,req,{text:prompt});
  const claim=assertStudentMediaPolicy(db,req,'image',model,prompt,meetingId,{claim:true});
  if(claim?.replay)return generationReceipt(claim.record,model,rt);
  try{
  const payload = await upstreamFetch(rt, '/images/generations', {student:req.user?.role==='student', body: { model: rt.upstreamModel, prompt, size:parseJson(model.options_json,{}).size, response_format: 'b64_json', sequential_image_generation: 'disabled', watermark: false } });
  const url = findMediaUrl(payload, 'image');
  if (!url) throw new HttpError(502, `${rt.label} 未返回图片数据，请检查 ${model.name} 绑定的模型是否支持图片生成；本次未扣积分`, 'upstream_bad_response');
  const bytes=claim?inlineGeneratedBytes('image',url):null;
  if(claim){return tx(db,()=>{const billed=settleMedia(db,{model,rt,orgId,userId,meetingId,prompt,points,modality:'image',detail:{mode:'student-media-reviewed',upstream_usage:safeStudentUsage(payload.usage)}});const record=completeStudentGeneration(db,req,claim.record,bytes,billed);return generationReceipt(record,model,rt);});}
  const billed = tx(db, () => settleMedia(db, { model, rt, orgId, userId, meetingId, prompt, points, modality: 'image', detail: { images: Array.isArray(payload.data) ? payload.data.length : 1, upstream_usage: safeStudentUsage(payload.usage) } }));
  return { url, prompt, model: model.name, upstream_model: rt.upstreamModel, provider: rt.provider, provider_label: rt.label, ...billed, demo_notice: null };
  }catch(e){failStudentGeneration(db,claim?.record);throw e;}
}

/** 豆包 Seedream/Seedance 任务创建。先预扣积分；上游未受理不扣。 */
export async function submitVideo(db, { req, orgId, userId, prompt, model, meetingId }) {
  const rt = getMediaRuntime(db, model); const points = pointsFor(model);
  const before = row(db, 'SELECT balance_points FROM orgs WHERE id = ?', [orgId]);
  if (!before || Number(before.balance_points || 0) < points) throw new HttpError(402, '机构积分余额不足，请联系机构管理员充值后再试', 'insufficient_points');
  assertStudentAiRequest(db,req,{text:prompt});
  const payload = await upstreamFetch(rt, '/contents/generations/tasks', {student:req.user?.role==='student', body: { model: rt.upstreamModel, duration:parseJson(model.options_json,{}).duration, content: [{ type: 'text', text: prompt }] }, timeout: 45000 });
  const upstreamTaskId = typeof payload?.id === 'string' ? payload.id.slice(0, 256) : '';
  if (!upstreamTaskId || !/^[A-Za-z0-9_.:-]+$/.test(upstreamTaskId)) throw new HttpError(502, `${rt.label} 未返回视频任务编号，本次未扣积分`, 'upstream_bad_response');
  const stamp = now();
  let jobId; let billed;
  tx(db, () => {
    jobId = insertRow(db, 'ai_media_jobs', { org_id: orgId, user_id: userId, provider: rt.provider, model_name: model.name, upstream_model: rt.upstreamModel, upstream_task_id: upstreamTaskId, status: 'submitted', points, settled: 1, refunded: 0, created_at: stamp, updated_at: stamp });
    billed = settleMedia(db, { model, rt, orgId, userId, meetingId, prompt, points, modality: 'video', detail: { job_id: jobId, video_task_status: 'submitted' } });
    run(db, 'UPDATE ai_media_jobs SET balance_points = ?, usage_id = ? WHERE id = ?', [billed.balance_points, billed.usage_id, jobId]);
  });
  return { status: ['queued', 'running'].includes(payload?.status) ? payload.status : 'queued', task_id: jobId, model: model.name, upstream_model: rt.upstreamModel, provider: rt.provider, provider_label: rt.label, ...billed };
}

function refundVideo(db, job, reason) {
  return tx(db, () => {
    const fresh = row(db, 'SELECT * FROM ai_media_jobs WHERE id = ?', [job.id]);
    if (!fresh || fresh.refunded) return;
    const balance = addPoints(db, fresh.org_id, { userId: fresh.user_id, kind: 'ai_usage_refund', points: Number(fresh.points) || 0, note: `视频任务未成功，退回 ${fresh.points} 积分（${reason}）`, refType: 'ai_video_refund', refId: fresh.id });
    if (fresh.usage_id) {
      const u = row(db, 'SELECT * FROM usage_records WHERE id = ?', [fresh.usage_id]);
      if (u) run(db, 'UPDATE usage_records SET points = 0, detail = ? WHERE id = ?', [JSON.stringify({ ...parseJson(u.detail, {}), refunded: true, refund_points: fresh.points, refund_reason: reason, balance_after_refund: balance }), u.id]);
    }
    run(db, "UPDATE ai_media_jobs SET refunded = 1, balance_points = ?, status = ?, updated_at = ? WHERE id = ?", [balance, reason, now(), fresh.id]);
  });
}

const invalidVideoProof=()=>new HttpError(404,'视频任务不存在或缺少已提交记录','task_not_found');
function assertVideoSubmissionProof(job){
  if(!job||typeof job.upstream_task_id!=='string'||!/^[A-Za-z0-9_.:-]{1,256}$/.test(job.upstream_task_id)||job.settled!==1||
     !job.proof_usage_id||job.proof_model!==job.model_name||job.proof_modality!=='video'||job.proof_source!==job.provider||
     !Number.isSafeInteger(job.points)||job.points<1)throw invalidVideoProof();
}
// A confirmed refund is terminal, even if the provider is later disabled or
// a stale racing poll returns a different upstream state. Its zero-point usage
// is legitimate only when the original job, refund detail and unique ledger
// credit agree. No external query or additional settlement is needed.
function refundedVideoReceipt(db,job){
  assertVideoSubmissionProof(job);
  const detail=parseJson(job.proof_detail,null);
  const terminal=['failed','cancelled','canceled','expired'].includes(job.status);
  const credits=rows(db,"SELECT org_id,user_id,kind,points,balance_after FROM point_ledger WHERE ref_type='ai_video_refund' AND ref_id=?",[job.id]);
  const credit=credits[0];
  if(job.refunded!==1||job.proof_points!==0||!terminal||!detail||detail.job_id!==job.id||detail.refunded!==true||
     detail.refund_points!==job.points||detail.refund_reason!==job.status||credits.length!==1||
     credit.org_id!==job.org_id||credit.user_id!==job.user_id||credit.kind!=='ai_usage_refund'||
     credit.points!==job.points||!Number.isSafeInteger(job.balance_points)||job.balance_points<0||
     credit.balance_after!==job.balance_points||detail.balance_after_refund!==job.balance_points)throw invalidVideoProof();
  return {task_id:job.id,status:job.status==='expired'?'expired':'failed',model:job.model_name,points:0,refunded:true,
    balance_points:job.balance_points,message:`视频生成未成功（${job.status}），已退回 ${job.points} 积分。`};
}

/** 查询上游异步任务；只允许发起人在本机构查询自己的任务，课堂令牌也必须匹配课堂。失败只退一次积分。 */
export async function pollVideo(db, { orgId, userId, meetingId=null, taskId,student=false }) {
  const loadJob=()=>row(db, 'SELECT j.*, u.meeting_id,u.id AS proof_usage_id,u.model AS proof_model,u.modality AS proof_modality,u.source AS proof_source,u.points AS proof_points,u.detail AS proof_detail FROM ai_media_jobs j LEFT JOIN usage_records u ON u.id=j.usage_id AND u.org_id=j.org_id AND u.user_id=j.user_id WHERE j.id=? AND j.org_id=? AND j.user_id=?', [Number(taskId), orgId,userId]);
  const job=loadJob();
  if (!job || (meetingId!==null && Number(job.meeting_id)!==Number(meetingId))) throw new HttpError(404, '视频任务不存在', 'task_not_found');
  // Reconciliation contains only the opaque task ID of an already accepted
  // provider request. It is not a new upload and may proceed after consent
  // is withdrawn, without duplicating the original charge.
  // Every role must have the original accepted-and-metered usage proof,
  // not just students. A new package restriction may not be used to bypass
  // the authorization gate by fabricating or polling an unproved old task.
  assertVideoSubmissionProof(job);
  student=student||job.student_review_required===1;
  if(job.refunded===1)return refundedVideoReceipt(db,job);
  if(job.refunded!==0||job.proof_points!==job.points)throw invalidVideoProof();
  const withheld=j=>({task_id:j.id,status:'review_unavailable',model:j.model_name,points:j.points,balance_points:row(db,'SELECT balance_points FROM orgs WHERE id=?',[orgId])?.balance_points,message:'已受理任务生成结束，但没有已核实的学生视频审核交付通道，结果暂不展示。'});
  if(student&&job.status==='succeeded')return withheld(job);
  // 查询已受理的任务只依赖提交时的供应商与任务编号。管理员之后改模型映射，
  // 不应让已预扣积分的任务失去查询与退款路径。
  const providerState = getProviderState(db, job.provider);
  const ref=row(db,'SELECT provider_fingerprint FROM reference_media_requests WHERE job_id=?',[job.id]);
  if(ref&&ref.provider_fingerprint!==createHash('sha256').update(JSON.stringify([providerState.provider,providerState.base_url,providerState.api_key_enc])).digest('hex'))
    throw new HttpError(409,'已提交参考视频的原供应商连接已改变，请管理员核对原任务；不会重新提交或重复扣费','reference_model_changed');
  if (!providerState.enabled || !providerState.apiKey || providerState.keyError) throw new HttpError(503, `${providerState.label} 凭据尚未就绪，暂时无法查询已提交的视频任务`, 'provider_not_configured');
  const rt = { provider: providerState.provider, label: providerState.label, apiKey: providerState.apiKey, baseUrl: providerState.base_url || PROVIDER_DEFAULTS[providerState.provider].baseUrl };
  const p = await upstreamFetch(rt, `/contents/generations/tasks/${encodeURIComponent(job.upstream_task_id)}`, {
    method: 'GET', student, privateMedia:!!ref, timeout: 30000, noChargeNote: '；任务仍在处理中，本次查询不重复扣积分',
  });
  // Another authorized in-flight poll may already have settled a refund.
  const current=loadJob();
  if(current?.refunded===1)return refundedVideoReceipt(db,current);
  assertVideoSubmissionProof(current);
  if(current.refunded!==0||current.proof_points!==current.points)throw invalidVideoProof();
  const state = String(p?.status || p?.task_status || '').toLowerCase();
  const terminalFailed = ['failed', 'cancelled', 'canceled', 'expired'].includes(state);
  if (terminalFailed) {
    refundVideo(db, job, state);
    return refundedVideoReceipt(db,loadJob());
  }
  if (state === 'succeeded' || state === 'success') {
    const url = p?.content?.video_url || p?.content?.video?.url || p?.video_url || p?.data?.video_url;
    if(student){
      run(db,"UPDATE ai_media_jobs SET status='succeeded',updated_at=? WHERE id=?",[now(),job.id]);
      return withheld(job);
    }
    if(ref){
      let valid=false;try{const u=new URL(url);valid=u.protocol==='https:'&&!u.username&&!u.password&&!u.hash&&(!u.port||u.port==='443')&&['.volces.com','.volcengine.com','.byteimg.com','.volccdn.com','.bytecdntp.com'].some(x=>u.hostname.endsWith(x));}catch{}
      if(!valid)throw new HttpError(502,'参考视频返回的下载地址不属于受信任的官方存储域名，未交付','upstream_bad_response');
    }
    if (typeof url !== 'string' || !url) throw new HttpError(502, `${rt.label} 标记任务成功但未返回视频地址，请稍后重试`, 'upstream_bad_response');
    run(db, 'UPDATE ai_media_jobs SET status = ?, updated_at = ? WHERE id = ?', ['succeeded', now(), job.id]);
    return { task_id: job.id, status: 'succeeded', url, model: job.model_name, upstream_model: job.upstream_model, provider: job.provider, provider_label: rt.label, points: job.points, balance_points: row(db, 'SELECT balance_points FROM orgs WHERE id = ?', [orgId])?.balance_points, usage: student?safeStudentUsage(p?.usage):(p?.usage||null) };
  }
  const next = ['queued', 'running', 'pending', 'submitted'].includes(state) ? state : 'running';
  run(db, 'UPDATE ai_media_jobs SET status = ?, updated_at = ? WHERE id = ?', [next, now(), job.id]);
  return { task_id: job.id, status: next, model: job.model_name, points: job.points, balance_points: row(db, 'SELECT balance_points FROM orgs WHERE id = ?', [orgId])?.balance_points, message: next === 'queued' ? '视频任务已排队，请稍候' : '视频正在生成，请稍候' };
}

/** SeedAudio 同步真实音频生成。 */
export async function generateAudio(db, { req, orgId, userId, prompt, model, meetingId }) {
  const rt = getMediaRuntime(db, model); const points = pointsFor(model);
  const before = row(db, 'SELECT balance_points FROM orgs WHERE id = ?', [orgId]);
  if (!before || Number(before.balance_points || 0) < points) throw new HttpError(402, '机构积分余额不足，请联系机构管理员充值后再试', 'insufficient_points');
  assertStudentAiRequest(db,req,{text:prompt});
  const claim=assertStudentMediaPolicy(db,req,'audio',model,prompt,meetingId,{claim:true});
  if(claim?.replay)return generationReceipt(claim.record,model,rt);
  try{
  const options=parseJson(model.options_json,{});
  const podcast=model.name==='kaka-podcast';
  const instruction=podcast
    ? ['生成一集完整的中文播客节目，包含开场、正文和收尾。',options.speakers===2?'双人对谈。':options.speakers===1?'单人讲述。':'',options.duration?'目标时长约'+options.duration+'分钟。':''].join('')
    : [options.voice?'音色：'+options.voice+'。':'',options.speed?'语速：'+options.speed+'倍。':''].join('');
  const script=instruction ? instruction+'\n'+prompt : prompt;
  const payload = await upstreamFetch(rt, '/contents/generations', {student:req.user?.role==='student', body: { model: rt.upstreamModel, content: [{ type: 'text', text: script }] }, timeout: 240000 });
  const url = findMediaUrl(payload, 'audio');
  if (!url) throw new HttpError(502, `${rt.label} 未返回音频数据，请确认 ${model.name} 选择的是支持文生音频的 SeedAudio 模型；本次未扣积分`, 'upstream_bad_response');
  const bytes=claim?inlineGeneratedBytes('audio',url):null;
  if(claim){return tx(db,()=>{const billed=settleMedia(db,{model,rt,orgId,userId,meetingId,prompt,points,modality:'audio',detail:{mode:'student-media-reviewed',upstream_usage:safeStudentUsage(payload.usage)}});const record=completeStudentGeneration(db,req,claim.record,bytes,billed);return generationReceipt(record,model,rt);});}
  const billed = tx(db, () => settleMedia(db, { model, rt, orgId, userId, meetingId, prompt, points, modality: podcast ? 'podcast' : 'audio', detail: { upstream_usage: safeStudentUsage(payload.usage) } }));
  return { url, prompt, model: model.name, upstream_model: rt.upstreamModel, provider: rt.provider, provider_label: rt.label, ...billed, demo_notice: null };
  }catch(e){failStudentGeneration(db,claim?.record);throw e;}
}
