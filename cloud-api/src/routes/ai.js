// 机构 AI 网关：扣减机构积分、记用量、课堂次数上限。
// 两种聊天通道：
// 1. `/api/org/ai/chat`：兼容旧前端的模板对话；平台配置并可回退演示时也走离线模板。
// 2. `/api/org/ai/hermes/v1/*`：OpenAI 兼容代理，把本机 Hermes Agent 的模型请求安全转发到
//    管理后台配置的真实供应商（DeepSeek）。API Key 只存在云端，Hermes 只拿得到登录令牌。
// 生图 / 视频 / 配音仍明确是占位实现。
import crypto from 'node:crypto';
import { rows, row, run, tx, now, insertRow, addPoints, parseJson } from '../db.js';
import { guard } from '../auth.js';
import { HttpError } from '../crud.js';
import {
  LOCAL_MODEL_ID, ensureProvider, runtimeConfigForClient, getActiveRuntime, getProviderState,
  upstreamUrl, upstreamErrorMessage, chargeChatUsage, estimateTokens as roughTokens,
} from '../ai-provider.js';

const estimateTokens = (s) => Math.max(1, Math.ceil([...String(s ?? '')].length / 2));

function mockChatReply(prompt, opts = {}) {
  const p = String(prompt || '').trim();
  const short = p.length > 36 ? `${p.slice(0, 36)}…` : p;
  const lesson = opts.lessonTitle ? `《${opts.lessonTitle}》` : '';
  let body;
  if (/代码|code|html|python|javascript|游戏|网页|函数|bug|报错|算法/i.test(p)) {
    body = [
      `（咔咔演示模型 · 离线模拟回复）你问的是「${short}」。我们可以把它拆成三步：`,
      '1. 先把目标缩小：只做一个最小的、能运行的小效果，例如画面里有一个会动的小角色。',
      '2. 再写清楚“什么时候发生什么”：按下按键 → 角色移动；时间到 → 增加分数。这一步就是程序里的“事件”和“循环”。',
      '3. 每加一小步就运行一次，看看画面有没有变化，再决定下一步改哪里。',
      '小提示：如果出现报错，先读报错的第一行，找到是哪一个文件、哪一行，再把那一行的代码发给老师一起看。',
    ].join('\n');
  } else if (/画|图|颜色|设计|海报|想象/i.test(p)) {
    body = `（咔咔演示模型 · 离线模拟回复）你的想法「${short}」很有意思。试试把它变成画面：先想清楚“主体是什么、在哪里、正在做什么”，再挑 2 个主要颜色，最后加一个让人一眼看到的小细节。你可以把这三句话写成提示词，让生图工具帮你做一版草图。`;
  } else {
    body = `（咔咔演示模型 · 离线模拟回复）我听到你说「${short}」。我们可以先问自己：你想让别人看到什么、感受到什么？把它写成一句话，再加入一个具体的画面或动作，你的点子就会变得更清楚。${lesson ? `结合今天的${lesson}，` : ''}试着做一个最小的版本，做完后再改一版。`;
  }
  if (opts.meetingTitle) body += `\n\n（课堂：${opts.meetingTitle}）`;
  return body;
}

function mockSvgImage(prompt) {
  const text = String(prompt || '咔咔创客').trim().slice(0, 40).replace(/[<>&"]/g, ' ');
  const hue = crypto.randomInt(0, 360);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="420" viewBox="0 0 640 420">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue},90%,72%)"/><stop offset="1" stop-color="hsl(${(hue + 70) % 360},85%,58%)"/></linearGradient></defs>
  <rect width="640" height="420" rx="28" fill="url(#g)"/>
  <circle cx="520" cy="90" r="54" fill="rgba(255,255,255,.35)"/>
  <circle cx="110" cy="330" r="86" fill="rgba(255,255,255,.18)"/>
  <text x="36" y="92" font-family="sans-serif" font-size="26" font-weight="700" fill="#fff">咔咔创客 · 演示生图</text>
  <text x="36" y="150" font-family="sans-serif" font-size="20" fill="rgba(255,255,255,.92)">${text}</text>
  <text x="36" y="386" font-family="sans-serif" font-size="15" fill="rgba(255,255,255,.8)">离线演示占位图（未调用外部模型）</text>
</svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
}

export default async function aiRoutes(app, { db }) {
  const orgAny = guard(db, ['org_admin', 'teacher', 'student']);
  const orgOf = (req) => { if (!req.user.org_id) throw new HttpError(403, '账号未归属机构', 'no_org'); return Number(req.user.org_id); };
  ensureProvider(db);

  const resolveModel = (name, modality) => {
    if (name) {
      const m = row(db, 'SELECT * FROM ai_models WHERE name = ?', [name]);
      if (!m || !m.enabled) throw new HttpError(400, '模型不存在或未启用', 'invalid_model');
      return m;
    }
    const m = row(db, 'SELECT * FROM ai_models WHERE modality = ? AND enabled = 1 ORDER BY is_default DESC, id LIMIT 1', [modality]);
    if (!m) { const any = row(db, 'SELECT * FROM ai_models WHERE modality = ? ORDER BY id LIMIT 1', [modality]); if (!any) throw new HttpError(503, '平台未配置该类型模型', 'no_model'); return any; }
    return m;
  };

  // 课堂上下文校验：必须属于本机构、live、且本人已加入
  const checkMeeting = (meetingId, req) => {
    const m = row(db, 'SELECT * FROM meetings WHERE id = ?', [meetingId]);
    if (!m || Number(m.org_id) !== orgOf(req)) throw new HttpError(404, '课堂不存在', 'not_found');
    if (m.state !== 'live') throw new HttpError(409, '课堂已结束，请使用课后模式继续学习', 'meeting_ended');
    if (!row(db, 'SELECT 1 AS ok FROM meeting_members WHERE meeting_id = ? AND user_id = ?', [m.id, req.user.id])) throw new HttpError(403, '请先加入课堂', 'not_joined');
    if (req.user.role === 'student') {
      const used = Number(row(db, 'SELECT COUNT(*) AS n FROM usage_records WHERE meeting_id = ? AND user_id = ?', [m.id, req.user.id]).n);
      if (used >= Number(m.cap_per_student)) throw new HttpError(429, `本堂课 AI 对话次数已用完（上限 ${m.cap_per_student} 次），请完成作品或举手请老师调整`, 'meeting_cap_reached');
    }
    return m;
  };

  app.get('/api/org/ai/models', { preHandler: orgAny }, async (req) => {
    orgOf(req);
    const list = rows(db, 'SELECT name, provider, modality, input_price, output_price, price_per_call, currency, enabled, is_default FROM ai_models WHERE enabled = 1 ORDER BY id');
    const cfg = runtimeConfigForClient(db);
    return { data: list, mode: cfg.mode, default_model: cfg.default_model, models: cfg.models };
  });

  // 桌面端拿到的是“能用哪些模型”和本地代理路径，得到的不是 API Key，也不暴露上游 Base URL。
  app.get('/api/org/ai/runtime-config', { preHandler: orgAny }, async (req) => {
    orgOf(req);
    return { data: runtimeConfigForClient(db) };
  });

  app.get('/api/org/ai/hermes/v1/models', { preHandler: orgAny }, async (req) => {
    orgOf(req);
    const cfg = runtimeConfigForClient(db);
    return { object: 'list', data: cfg.models.map(m => ({ id: m.id, object: 'model', owned_by: m.demo ? 'kaka-local' : m.provider })) };
  });

  app.post('/api/org/ai/chat', { preHandler: orgAny }, async (req) => {
    const orgId = orgOf(req); const b = req.body || {};
    const messages = Array.isArray(b.messages) ? b.messages.filter(m => m && typeof m.content === 'string') : [];
    if (!messages.length) throw new HttpError(400, 'messages 不能为空', 'invalid_messages');
    if (messages.length > 60) throw new HttpError(400, '对话消息过多', 'too_many_messages');
    const lastUser = [...messages].reverse().find(m => m.role === 'user');
    if (!lastUser) throw new HttpError(400, '缺少用户消息', 'invalid_messages');
    const cfg = runtimeConfigForClient(db);
    const requested = String(b.model || cfg.default_model || LOCAL_MODEL_ID);
    const useReal = cfg.mode === 'deepseek' && cfg.models.some(m => m.id === requested && !m.demo);
    if (cfg.mode === 'deepseek' && !useReal && !(requested === LOCAL_MODEL_ID && cfg.allow_demo_fallback)) {
      throw new HttpError(400, cfg.allow_demo_fallback ? '模型不存在或未启用' : '当前未开放离线演示模型，请使用平台配置的 DeepSeek 模型', 'invalid_model');
    }
    const meeting = b.meeting_id ? checkMeeting(Number(b.meeting_id), req) : null;
    const lesson = meeting ? row(db, 'SELECT title FROM lessons WHERE id = ?', [meeting.lesson_id]) : null;
    if (useReal) {
      // 兼容直接调用 /ai/chat 的客户端：以非流式方式请求真实 DeepSeek，并由云端统一扣积分台账。
      const rt = getActiveRuntime(db);
      const modelRow = rt.active ? rt.models.find(m => m.name === requested) : null;
      if (!rt.active || !modelRow) throw new HttpError(503, '真实模型尚未就绪，请联系平台管理员检查配置', 'provider_not_configured');
      const status = row(db, 'SELECT balance_points FROM orgs WHERE id = ?', [orgId]);
      const messagesText = messages.map(m => String(m.content || '')).join('\n');
      const estimatedIn = roughTokens(messagesText);
      const maxCost = Math.ceil((estimatedIn * 2 / 1000) * Number(modelRow.input_price) + ((Number(b.max_tokens) || Number(b.max_completion_tokens) || 2048) / 1000) * Number(modelRow.output_price));
      if (Number(status?.balance_points || 0) < Math.max(1, maxCost)) throw new HttpError(402, '机构积分余额不足，请联系机构管理员充值后再试', 'insufficient_points');
      let resp;
      try {
        resp = await fetch(upstreamUrl(rt.baseUrl), {
          method: 'POST', headers: { Authorization: `Bearer ${rt.apiKey}`, 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ model: rt.upstreamModel, messages: messages.map(m => ({ role: m.role, content: m.content })), stream: false, max_tokens: Number(b.max_tokens) || undefined }),
          signal: AbortSignal.timeout(120000),
        });
      } catch { throw new HttpError(502, '无法连接 DeepSeek 上游，请检查服务器网络和 Base URL', 'upstream_unreachable'); }
      const rawText = await resp.text();
      if (!resp.ok) throw new HttpError(resp.status === 429 ? 429 : 502, upstreamErrorMessage(resp.status, rawText, rt.apiKey), 'upstream_error');
      let payload; try { payload = JSON.parse(rawText); } catch { throw new HttpError(502, 'DeepSeek 返回了无法解析的响应', 'upstream_bad_response'); }
      const content = payload?.choices?.[0]?.message?.content || '';
      const input_tokens = Number(payload?.usage?.prompt_tokens || payload?.usage?.input_tokens) || roughTokens(messagesText);
      const output_tokens = Number(payload?.usage?.completion_tokens || payload?.usage?.output_tokens) || roughTokens(content);
      let billed;
      try { billed = chargeChatUsage(db, { orgId, userId: req.user.id, meetingId: meeting?.id ?? null, modelRow, inputTokens: input_tokens, outputTokens: output_tokens, source: 'deepseek', detail: { messages: messages.length, real_provider: 'deepseek', model: requested, upstream_model: rt.upstreamModel } }); }
      catch (e) { if (e?.code === 'insufficient_points' || e?.statusCode === 402) throw new HttpError(402, '机构积分余额不足，无法完成本次 AI 结算，请联系机构管理员充值', 'insufficient_points'); throw e; }
      return { data: { reply: { role: 'assistant', content }, model: requested, upstream_model: rt.upstreamModel, usage: { input_tokens, output_tokens, points: billed.points }, balance_points: billed.balance_points, meeting: meeting ? { id: meeting.id, cap_per_student: meeting.cap_per_student } : null, real_provider: 'deepseek', demo_notice: null } };
    }
    // 离线演示：kaka-local 是随桌面端运行的本地 mock 模型，不要求存在于云端 ai_models 表。
    const model = requested === LOCAL_MODEL_ID
      ? { name: LOCAL_MODEL_ID, input_price: 1, output_price: 2 }
      : resolveModel(requested, 'chat');
    const reply = mockChatReply(lastUser.content, { lessonTitle: lesson?.title, meetingTitle: meeting?.title });
    const inText = messages.map(m => m.content).join('\n');
    const input_tokens = estimateTokens(inText);
    const output_tokens = estimateTokens(reply);
    const raw = (input_tokens / 1000) * Number(model.input_price) + (output_tokens / 1000) * Number(model.output_price);
    const points = Math.max(1, Math.ceil(raw));
    const nowStr = now();
    let balance = 0;
    tx(db, () => {
      balance = addPoints(db, orgId, { userId: req.user.id, kind: 'ai_usage', points: -points, note: `AI 对话 · ${model.name}`, refType: 'ai_chat', refId: null });
      insertRow(db, 'usage_records', {
        org_id: orgId, user_id: req.user.id, meeting_id: meeting?.id ?? null, model: model.name, modality: 'chat',
        input_tokens, output_tokens, points, upstream_cost: 0, source: 'demo', detail: JSON.stringify({ messages: messages.length, reply_preview: reply.slice(0, 80) }), created_at: nowStr,
      });
    });
    return {
      data: {
        reply: { role: 'assistant', content: reply }, model: model.name,
        usage: { input_tokens, output_tokens, points }, balance_points: balance,
        meeting: meeting ? { id: meeting.id, cap_per_student: meeting.cap_per_student } : null,
        demo_notice: '离线演示模型：回复由本地模板生成，未调用外部大模型',
      },
    };
  });

  // ---------- Hermes Agent 的真实模型代理（OpenAI Chat Completions 兼容） ----------
  // Hermes 的 model provider=custom/base_url 指向这里，Authorization 是它登录时拿到的云端令牌。
  // 上游地址、API Key 和真实供应商的响应细节不离开云端；返回的只包括模型输出与用量。
  app.post('/api/org/ai/hermes/v1/chat/completions', { preHandler: orgAny }, async (req, reply) => {
    const orgId = orgOf(req);
    const body = (req.body && typeof req.body === 'object') ? req.body : {};
    const rt = getActiveRuntime(db);
    if (!rt.active) {
      return reply.code(503).send({ error: { message: rt.reason === 'not_configured' ? '真实模型尚未配置：请平台管理员在管理后台填写 DeepSeek API Key 并启用。' : '真实模型当前不可用，请联系平台管理员检查供应商配置。', type: 'provider_unavailable', code: 'provider_not_configured' } });
    }
    const requested = String(body.model || rt.defaultModel);
    const modelRow = rt.models.find(m => m.name === requested);
    if (!modelRow) return reply.code(400).send({ error: { message: '模型不存在或未启用', type: 'invalid_request_error', code: 'model_not_found' } });
    const messages = Array.isArray(body.messages) ? body.messages : null;
    if (!messages || !messages.length) return reply.code(400).send({ error: { message: 'messages 不能为空', type: 'invalid_request_error', code: 'invalid_messages' } });
    const bal = row(db, 'SELECT balance_points FROM orgs WHERE id = ?', [orgId]);
    const maxOut = Math.min(8192, Math.max(1, Number(body.max_tokens || body.max_completion_tokens) || 2048));
    const inputHint = roughTokens(messages.map(m => typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '')).join('\n'));
    const maxCostCheck = Math.max(1, Math.ceil((inputHint * 2 / 1000) * Number(modelRow.input_price) + (maxOut / 1000) * Number(modelRow.output_price)));
    if (Number(bal?.balance_points || 0) < maxCostCheck) return reply.code(402).send({ error: { message: '机构积分余额不足，请联系机构管理员充值后再试。', type: 'insufficient_quota', code: 'insufficient_points' } });

    const controller = new AbortController();
    const upstreamBody = { ...body, model: rt.upstreamModel };
    const wantsStream = body.stream === true;
    if (wantsStream) upstreamBody.stream_options = { ...(body.stream_options || {}), include_usage: true };
    let upstream;
    try {
      upstream = await fetch(upstreamUrl(rt.baseUrl), { method: 'POST', headers: { Authorization: `Bearer ${rt.apiKey}`, 'Content-Type': 'application/json', Accept: wantsStream ? 'text/event-stream' : 'application/json' }, body: JSON.stringify(upstreamBody), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(180000)]) });
    } catch (e) {
      const message = e?.name === 'TimeoutError' ? '连接 DeepSeek 超时，请稍后再试。' : '无法连接 DeepSeek 上游，请平台管理员检查服务器网络和 Base URL。';
      return reply.code(502).send({ error: { message, type: 'provider_unreachable', code: 'upstream_unreachable' } });
    }
    if (!upstream.ok) {
      const text = await upstream.text().catch(() => '');
      const status = upstream.status === 429 ? 429 : 502;
      return reply.code(status).send({ error: { message: upstreamErrorMessage(upstream.status, text, rt.apiKey), type: 'provider_error', code: 'upstream_error' } });
    }

    const settle = (inputTokens, outputTokens, extra = {}) => {
      const inTok = Math.max(1, Math.round(Number(inputTokens) || 0));
      const outTok = Math.max(0, Math.round(Number(outputTokens) || 0));
      try {
        const billed = chargeChatUsage(db, { orgId, userId: req.user.id, modelRow, inputTokens: inTok, outputTokens: outTok, source: 'deepseek', detail: { mode: 'hermes-proxy', real_provider: 'deepseek', model: requested, upstream_model: rt.upstreamModel, ...extra } });
        req.log.info({ usage_id: billed.usage_id, org_id: orgId, model: requested, input_tokens: inTok, output_tokens: outTok, points: billed.points }, 'deepseek proxy usage settled');
        return billed;
      } catch (e) { req.log.error({ err: e, org_id: orgId, model: requested }, 'deepseek proxy usage settlement failed'); return null; }
    };

    if (!wantsStream) {
      const text = await upstream.text();
      let payload; try { payload = JSON.parse(text); } catch { return reply.code(502).send({ error: { message: 'DeepSeek 返回了无法解析的响应。', type: 'provider_bad_response', code: 'upstream_bad_response' } }); }
      const content = payload?.choices?.[0]?.message?.content || '';
      const used = payload?.usage || {};
      const inTok = Number(used.prompt_tokens || used.input_tokens) || inputHint;
      const outTok = Number(used.completion_tokens || used.output_tokens) || roughTokens(content);
      const billed = settle(inTok, outTok, { stream: false });
      if (billed) payload.kaka_usage = { input_tokens: Math.max(1, Math.round(inTok)), output_tokens: Math.max(0, Math.round(outTok)), points: billed.points, balance_points: billed.balance_points };
      return reply.send(payload);
    }

    // 流式：原样转发 SSE，同时按行解析 usage 和文本，流结束后统一记账。
    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    let aborted = false;
    raw.on('close', () => { if (!raw.writableFinished) { aborted = true; controller.abort(); } });
    const decoder = new TextDecoder();
    let lineBuffer = ''; let usage = null; let textOut = ''; let toolArgs = '';
    const consumeEvent = (data) => {
      if (!data || data === '[DONE]') return;
      try {
        const obj = JSON.parse(data);
        if (obj?.usage && typeof obj.usage === 'object') usage = obj.usage;
        const delta = obj?.choices?.[0]?.delta;
        if (typeof delta?.content === 'string') textOut += delta.content;
        if (Array.isArray(delta?.tool_calls)) for (const tc of delta.tool_calls) if (typeof tc?.function?.arguments === 'string') toolArgs += tc.function.arguments;
      } catch { /* 非 JSON 的保活注释或供应商扩展事件直接忽略 */ }
    };
    try {
      for await (const chunk of upstream.body) {
        if (aborted) break;
        raw.write(chunk);
        lineBuffer += decoder.decode(chunk, { stream: true });
        let nl;
        while ((nl = lineBuffer.indexOf('\n')) >= 0) {
          const line = lineBuffer.slice(0, nl).replace(/\r$/, ''); lineBuffer = lineBuffer.slice(nl + 1);
          if (line.startsWith('data:')) consumeEvent(line.slice(5).trim());
        }
      }
      lineBuffer += decoder.decode();
      const tail = lineBuffer.trim(); if (tail.startsWith('data:')) consumeEvent(tail.slice(5).trim());
    } catch (e) {
      if (!aborted) { try { raw.write(`data: ${JSON.stringify({ error: { message: 'DeepSeek 流式响应中断，请重试。', type: 'provider_stream_error' } })}\n\n`); } catch { /* 连接已断开 */ } }
    }
    try { raw.end(); } catch { /* 已结束 */ }
    if (!aborted) {
      const used = usage || {};
      const inTok = Number(used.prompt_tokens || used.input_tokens) || inputHint;
      const outTok = Number(used.completion_tokens || used.output_tokens) || roughTokens(textOut + toolArgs);
      settle(inTok, outTok, { stream: true, tool_call_chars: toolArgs.length });
    }
    return reply;
  });

  app.post('/api/org/ai/image-generate', { preHandler: orgAny }, async (req) => {
    const orgId = orgOf(req); const b = req.body || {};
    const prompt = String(b.prompt || '').trim();
    if (!prompt) throw new HttpError(400, '请填写生图描述', 'invalid_prompt');
    const model = resolveModel(b.model, 'image');
    const meeting = b.meeting_id ? checkMeeting(Number(b.meeting_id), req) : null;
    const points = Math.max(1, Number(model.price_per_call) || 8);
    const url = mockSvgImage(prompt);
    let balance = 0;
    tx(db, () => {
      balance = addPoints(db, orgId, { userId: req.user.id, kind: 'ai_usage', points: -points, note: `AI 生图 · ${model.name}`, refType: 'ai_image', refId: null });
      insertRow(db, 'usage_records', { org_id: orgId, user_id: req.user.id, meeting_id: meeting?.id ?? null, model: model.name, modality: 'image', input_tokens: 0, output_tokens: 0, points, upstream_cost: 0, source: 'demo', detail: JSON.stringify({ prompt: prompt.slice(0, 200), placeholder_svg: true }), created_at: now() });
    });
    return { data: { url, prompt, model: model.name, points, balance_points: balance, demo_notice: '离线演示占位图（SVG），未调用外部图像模型' } };
  });

  app.post('/api/org/ai/video-generate', { preHandler: orgAny }, async (req) => {
    const orgId = orgOf(req); const b = req.body || {};
    if (!String(b.prompt || '').trim()) throw new HttpError(400, '请填写视频描述', 'invalid_prompt');
    orgOf(req);
    const model = resolveModel(b.model, 'video');
    // 演示环境没有真实的视频生成上游；不扣积分、不记虚假用量
    return { data: { status: 'unavailable', model: model.name, task_id: null, url: null, points: 0, message: '当前为离线演示环境，未接入真实视频生成上游；本次未扣除积分。' } };
  });
}
