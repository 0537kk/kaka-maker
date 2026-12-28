// 机构 AI 网关：扣减机构积分、记用量、课堂次数上限。
// 说明：这是可离线运行的“演示模型”实现——不调用任何外部大模型，回复由本地模板生成，
// 计费/用量/限次/台账均走真实数据库逻辑；替换上游只需在此文件接入实际供应商。
import crypto from 'node:crypto';
import { rows, row, run, tx, now, insertRow, addPoints, parseJson } from '../db.js';
import { guard } from '../auth.js';
import { HttpError } from '../crud.js';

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
    return { data: list, mode: 'demo' };
  });

  app.post('/api/org/ai/chat', { preHandler: orgAny }, async (req) => {
    const orgId = orgOf(req); const b = req.body || {};
    const messages = Array.isArray(b.messages) ? b.messages.filter(m => m && typeof m.content === 'string') : [];
    if (!messages.length) throw new HttpError(400, 'messages 不能为空', 'invalid_messages');
    if (messages.length > 60) throw new HttpError(400, '对话消息过多', 'too_many_messages');
    const lastUser = [...messages].reverse().find(m => m.role === 'user');
    if (!lastUser) throw new HttpError(400, '缺少用户消息', 'invalid_messages');
    const model = resolveModel(b.model, 'chat');
    const meeting = b.meeting_id ? checkMeeting(Number(b.meeting_id), req) : null;
    const lesson = meeting ? row(db, 'SELECT title FROM lessons WHERE id = ?', [meeting.lesson_id]) : null;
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
