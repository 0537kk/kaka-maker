// 演示种子数据（全部为本项目原创示例，不取自原站真实内容）。
// 仅显式 NODE_ENV=development/test 的本地演示环境：node src/seed.js [--force]。
// --force 会删除指定开发数据库与云端作品目录，再重建合成演示数据。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openDb, rows, row, run, tx, now, insertRow, addPoints, DATA_DIR, CLOUD_DIR } from './db.js';
import { hashPassword, randomCode } from './auth.js';
import { ensureProvider, DEEPSEEK, DEFAULT_BASE_URL } from './ai-provider.js';
import { packageDateToday } from './package-rules.js';

const daysFromNow = (d) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 19).replace('T', ' ');
const packageDaysFromNow = d => packageDateToday(Date.now()+d*86400000);
const svgCover = (title, c1, c2, sub = '咔咔创客 · 示例作品') => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient></defs><rect width="640" height="360" fill="url(#g)"/><circle cx="548" cy="66" r="88" fill="rgba(255,255,255,.16)"/><circle cx="72" cy="318" r="120" fill="rgba(255,255,255,.10)"/><text x="44" y="176" font-family="sans-serif" font-size="44" font-weight="800" fill="#fff">${title}</text><text x="46" y="226" font-family="sans-serif" font-size="20" fill="rgba(255,255,255,.88)">${sub}</text></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
};

export function seedDatabase(db, cloudDir = CLOUD_DIR) {
  // Check before *any* read or write, even when a database already has users.
  if (process.env.NODE_ENV==='production') throw Object.assign(Error('生产环境禁止导入演示种子数据'),{code:'seed_production_forbidden'});
  if (Number(row(db, 'SELECT COUNT(*) AS n FROM users').n) > 0) return { seeded: false, message: '数据库已有用户，跳过种子数据' };
  fs.mkdirSync(cloudDir, { recursive: true });
  ensureProvider(db,{createCode:false});
  const accounts = [];
  let out = {};

  tx(db, () => {
    const t = now();
    const adminId = insertRow(db, 'users', { phone: '13800000000', name: '平台管理员', role: 'platform_admin', org_id: null, status: 'active', password_hash: hashPassword('kaka123456'), created_at: t });
    accounts.push({ role: '平台管理员', phone: '13800000000', password: 'kaka123456' });

    // ---------- 平台设置 / 模型 ----------
    const settings = {
      'platform.name': '咔咔创客', 'sms.mode': 'dev', 'ai.mode': 'demo', 'billing.points_per_yuan': 100,
      'region.warning_ratio': 0.8, 'seat.warning_ratio': 0.9, 'access.rate_limit_default': 60,
      'platform.notice': '欢迎使用咔咔创客云端控制台（kaka-chat 已接入 DeepSeek 真实模型；平台管理员填写 API Key 前使用本地演示模型，支付仍为模拟通道）。',
    };
    for (const [k, v] of Object.entries(settings)) insertRow(db, 'platform_settings', { key: k, value_json: JSON.stringify(v), updated_at: t });
    const models = [
      ['kaka-chat', 'kaka', 'chat', 1, 2, 0, 1, 1], ['kaka-code', 'deepseek', 'code', 2, 3, 0, 0, 0], ['kaka-vision', 'doubao', 'vision', 2, 3, 0, 0, 0],
      ['kaka-image', 'kaka', 'image', 0, 0, 8, 1, 0], ['kaka-video', 'kaka', 'video', 0, 0, 50, 1, 0], ['kaka-voice', 'kaka', 'audio', 0, 0, 4, 1, 0],
    ];
    for (const [name, provider, modality, ip, op, ppc, en, def] of models) {
      if(['kaka-code','kaka-vision'].includes(name)&&row(db,"SELECT id FROM ai_models WHERE name=?",[name]))continue;
      insertRow(db, 'ai_models', { name, provider, base_url: name==='kaka-code'?DEFAULT_BASE_URL:name==='kaka-vision'?'https://ark.cn-beijing.volces.com/api/v3':'mock://kaka-demo', modality, input_price: ip, output_price: op, price_per_call: ppc, currency: 'CNY', enabled: en, is_default: def, created_at: t });
    }
    // kaka-chat 已从 kaka 模拟模型改为 DeepSeek 真实模型（API Key 由管理员稍后在控制台填写，不在种子中写死）。
    run(db, "UPDATE ai_models SET provider = ?, base_url = ?, modality = 'chat' WHERE name = 'kaka-chat'", [DEEPSEEK, DEFAULT_BASE_URL]);
    const connectors = [
      ['课程素材库', '官方素材与课件的只读检索连接器（演示占位，默认未启用）。', '内容', 'http', 'https://mcp.example.invalid/course-assets', 0],
      ['课堂计时器', '让 AI 读取课堂剩余时间并提醒老师（演示占位，默认未启用）。', '课堂', 'http', 'https://mcp.example.invalid/timer', 0],
    ];
    for (const [name, description, category, transport, endpoint, enabled] of connectors) insertRow(db, 'mcp_connectors', { name, description, category, transport, endpoint, enabled, created_at: t });

    // ---------- 机构 ----------
    const org1 = insertRow(db, 'orgs', { name: '咔咔创客演示机构', code: 'KAKA-DEMO', contact: '林晓', phone: '0571-88001001', region: '浙江·杭州', address: '杭州市西湖区文三路 88 号创客空间 3 层', status: 'active', plan: 'flagship', seats_teacher: 20, seats_student: 300, balance_points: 0, contract_start: '2026-01-01', contract_end: '2027-12-31', notes: '演示机构（seed 脚本生成）', created_at: t });
    const org2 = insertRow(db, 'orgs', { name: '滨江少年创客中心', code: 'BINJIANG-DEMO', contact: '周主任', phone: '0571-88001002', region: '浙江·杭州', address: '杭州市滨江区江南大道 200 号', status: 'active', plan: 'standard', seats_teacher: 5, seats_student: 100, balance_points: 0, contract_start: '2026-03-01', contract_end: '2027-12-31', notes: '合作机构（seed 脚本生成，含一门已上架广场的课程）', created_at: t });
    for (const oid of [org1, org2]) { insertRow(db, 'account_policies', { org_id: oid, unified_activation: 0, updated_at: t }); insertRow(db, 'org_notify_settings', { org_id: oid, master_enabled: 0, bound: 0, schedule_time: '18:00', updated_at: t }); insertRow(db, 'rate_limits', { org_id: oid, scope: 'org', max_per_minute: 60, enabled: 1, updated_at: t }); }

    // ---------- 机构 1 的账号 ----------
    const o1admin = insertRow(db, 'users', { phone: '13800000001', name: '林晓（机构管理员）', role: 'org_admin', org_id: org1, status: 'active', password_hash: hashPassword('org123456'), created_at: t });
    accounts.push({ role: '机构管理员', phone: '13800000001', password: 'org123456', org: '咔咔创客演示机构' });
    const pkg1 = insertRow(db, 'billing_packages', { org_id: org1, name: '体验套餐 · 1000 积分/月', monthly_points: 1000, monthly_price: 0, features_json: JSON.stringify(['AI 对话与生图体验', 'AI 视频（演示环境未接通上游）', 'AI 播客脚本创作', 'AI 配音（演示额度）']), sort: 1, active: 1, created_at: t });
    const pkg2 = insertRow(db, 'billing_packages', { org_id: org1, name: '成长套餐 · 5000 积分/月', monthly_points: 5000, monthly_price: 199, features_json: JSON.stringify(['每月 5000 机构积分', '课堂 AI 对话限额管理', '学生作品云端同步', '机构用量明细与台账']), sort: 2, active: 1, created_at: t });
    const pkg3 = insertRow(db, 'billing_packages', { org_id: org1, name: '旗舰套餐 · 20000 积分/月', monthly_points: 20000, monthly_price: 699, features_json: JSON.stringify(['每月 20000 机构积分', '不限班级数量（本校课程）', '课程广场优先审核', '专属服务群与教师培训']), sort: 3, active: 1, created_at: t });
    insertRow(db, 'billing_packages', { org_id: org2, name: '标准套餐 · 1000 积分/月', monthly_points: 1000, monthly_price: 99, features_json: JSON.stringify(['每月 1000 机构积分', '作品云端同步']), sort: 1, active: 1, created_at: t });
    const teacher1 = insertRow(db, 'users', { phone: '13800000002', name: '阿哲老师', role: 'teacher', org_id: org1, status: 'active', package_id: pkg1, package_expire_at: packageDaysFromNow(120), valid_until: daysFromNow(120), password_hash: hashPassword('teacher123'), created_at: t });
    accounts.push({ role: '老师', phone: '13800000002', password: 'teacher123', org: '咔咔创客演示机构' });
    const stu1 = insertRow(db, 'users', { phone: '13800000003', name: '小满', role: 'student', org_id: org1, status: 'active', package_id: pkg1, package_expire_at: packageDaysFromNow(30), valid_until: daysFromNow(30), password_hash: hashPassword('student123'), created_at: t });
    const stu2 = insertRow(db, 'users', { phone: '13800000004', name: '小星', role: 'student', org_id: org1, status: 'active', package_id: pkg2, package_expire_at: packageDaysFromNow(45), valid_until: daysFromNow(45), password_hash: hashPassword('student123'), created_at: t });
    accounts.push({ role: '学员', phone: '13800000003', password: 'student123', org: '咔咔创客演示机构' }, { role: '学员', phone: '13800000004', password: 'student123', org: '咔咔创客演示机构' });
    insertRow(db, 'users', { phone: '13800000010', name: '周主任（机构管理员）', role: 'org_admin', org_id: org2, status: 'active', password_hash: hashPassword('org123456'), created_at: t });
    accounts.push({ role: '机构管理员', phone: '13800000010', password: 'org123456', org: '滨江少年创客中心' });
    // 额外合成开发测试总管理员，不对应真实个人；正式环境禁止使用固定演示密码。
    insertRow(db, 'users', { phone: '13800000099', name: '平台超级管理员', role: 'platform_admin', org_id: null, status: 'active', password_hash: hashPassword('KakaDevOnlyFixture!2026'), created_at: t });
    accounts.push({ role: '平台超级管理员', phone: '13800000099', password: 'KakaDevOnlyFixture!2026' });

    // 初始积分台账
    addPoints(db, org1, { userId: o1admin, kind: 'initial_grant', points: 3000, note: '演示机构初始积分（seed）' });
    addPoints(db, org2, { userId: null, kind: 'initial_grant', points: 1200, note: '演示机构初始积分（seed）' });
    addPoints(db, org1, { userId: stu1, kind: 'package_grant', points: 1000, note: '体验套餐 × 1 月（种子示例）', refType: 'seed', refId: null });
    insertRow(db, 'student_orders', { org_id: org1, student_id: stu1, package_id: pkg1, kind: 'package', months: 1, amount: 0, status: 'activated', scope_json: '{}', note: '体验套餐（种子示例）', created_at: t, activated_at: t });

    // ---------- 课程 ----------
    const c1 = insertRow(db, 'course_series', { org_id: org1, source: 'school', title: 'AI 创意启蒙 · 会发光的小作品', description: '从一盏会呼吸的灯开始，认识程序、事件与循环。两节课做出第一个可以分享的互动作品。', grade: '小学 3–5 年级', difficulty: 1, cover: svgCover('会发光的小作品', '#ffb86b', '#ff6b8b', '机构自建课 · 咔咔创客'), status: 'published', plaza_status: 'pending', plaza_note: '申请上架课程广场：已完成校内一轮试讲。', version: 1, tags: JSON.stringify(['AI 创意', '硬件启蒙', '入门']), created_by: teacher1, created_at: t, updated_at: t });
    const l1 = insertRow(db, 'lessons', { series_id: c1, position: 1, title: '第 1 课 · 点亮第一盏灯', summary: '认识开发板与 LED，让灯听你的话：顺序、循环和“呼吸”的节奏。', minutes: 40, points_estimate: 100, status: 'published', created_at: t });
    const l2 = insertRow(db, 'lessons', { series_id: c1, position: 2, title: '第 2 课 · 会说话的小夜灯', summary: '加入光线传感器和声音，让作品对身边的环境有反应。', minutes: 45, points_estimate: 120, status: 'published', created_at: t });
    insertRow(db, 'lesson_assets', { lesson_id: l1, group: '课件', title: '开场：身边会亮的灯', kind: 'text', content: '点亮第一盏灯\n\n想一想：教室里哪些灯是“一亮一灭”的？哪些是“慢慢变亮”的？\n今天我们要让一盏小灯按照自己的节奏呼吸。', meta_json: '{}', sort: 1 });
    insertRow(db, 'lesson_assets', { lesson_id: l1, group: '课件', title: '认识开发板和 LED', kind: 'html', content: '<div style="font-family:system-ui;padding:28px;background:#fff7ed;border-radius:16px"><h2 style="margin:0 0 12px">认识开发板和 LED</h2><p>开发板是一块会“听指令”的小电脑；LED 是一盏可以编程的小灯。</p><ul><li>长脚接正极，短脚接负极</li><li>串联一个电阻，保护小灯</li><li>在程序里告诉它：什么时候亮、亮多久</li></ul></div>', meta_json: '{}', sort: 2 });
    insertRow(db, 'lesson_assets', { lesson_id: l1, group: '素材', title: '呼吸灯节奏卡', kind: 'text', content: '亮 0.2 秒 → 稍亮 0.2 秒 → 最亮 0.2 秒 → 稍暗 0.2 秒 → 最暗 0.2 秒，然后循环往复。', meta_json: '{}', sort: 1 });
    for (const [i, title, summary, body, category] of [
      [1, '小小灯光师', '从生活里的灯开始想', '我想做的灯是……它会在什么时候亮起来？请帮我用一句话说清楚。', '课堂引导'],
      [2, '呼吸灯挑战', '用循环让灯“呼吸”', '请用 Arduino 写一个让 LED 像呼吸一样渐亮渐暗的程序，每次变化 0.05 秒，并解释 loop() 是怎么一遍遍运行的。', '动手创作'],
    ]) insertRow(db, 'prompt_templates', { lesson_id: l1, title, body, summary, category, sort: i });
    insertRow(db, 'prompt_overrides', { lesson_id: l1, teacher_id: teacher1, title: '阿哲老师的课堂提示词', body: '同学们好！今天我们做【呼吸灯】。先用一句话说出你想让灯怎么“呼吸”，再让 AI 帮你写 Arduino 程序。记得检查：亮和暗之间有没有慢慢过渡？', summary: '阿哲老师自定义', updated_at: t });
    insertRow(db, 'lesson_notes', { lesson_id: l1, teacher_id: teacher1, body: '开场先让学生观察教室里的灯：哪些是“一亮一灭”，哪些是“慢慢变亮”？再引出循环。最后 8 分钟请两位同学展示作品。', updated_at: t });
    insertRow(db, 'lesson_assets', { lesson_id: l2, group: '课件', title: '给灯加上“感觉”', kind: 'text', content: '会说话的小夜灯\n\n如果天黑了，小夜灯应该怎么做？如果太亮了，又应该怎么做？\n传感器让程序“看见”周围，条件判断让程序做出选择。', meta_json: '{}', sort: 1 });
    insertRow(db, 'prompt_templates', { lesson_id: l2, title: '小夜灯的触感', body: '我想让小夜灯在……的时候变亮或变暗。请帮我写一个读取传感器并控制 LED 的程序，并解释 if 语句。', summary: '把条件说具体', category: '动手创作', sort: 1 });
    insertRow(db, 'prompt_templates', { lesson_id: l2, title: '给作品起个名字', body: '请给我三个温暖的小夜灯名字，并说明每个名字的理由。', summary: '创意表达', category: '拓展', sort: 2 });

    const c2 = insertRow(db, 'course_series', { org_id: org1, source: 'school', title: '我的第一个创意网页', description: '学会用一句话向 AI 说清“我想做一个怎样的网页”，并在浏览器里打开自己的作品。', grade: '小学 4–6 年级', difficulty: 1, cover: svgCover('我的第一个创意网页', '#5aa9ff', '#7c5cff', '机构自建课 · 咔咔创客'), status: 'published', version: 1, tags: JSON.stringify(['网页', 'AI 对话']), created_by: teacher1, created_at: t, updated_at: t });
    const l21 = insertRow(db, 'lessons', { series_id: c2, position: 1, title: '第 1 课 · 让网页听我的', summary: '认识网页的“骨架”和“衣服”，向 AI 描述你的第一个页面。', minutes: 40, points_estimate: 80, status: 'published', created_at: t });
    insertRow(db, 'lesson_assets', { lesson_id: l21, group: '课件', title: '网页是什么？', kind: 'text', content: '网页是什么？\n\n网页 = 内容（文字、图片）+ 样式（颜色、大小、位置）+ 互动（点击后发生什么）。\n做出你的第一页：一句自我介绍 + 一张喜欢的图 + 一个按钮。', meta_json: '{}', sort: 1 });
    insertRow(db, 'prompt_templates', { lesson_id: l21, title: '我的自我介绍页', body: '请帮我用 HTML 和 CSS 做一个单文件网页，介绍我自己。我的名字是……，我喜欢……，我希望页面看起来……。请告诉我怎么保存并打开它。', summary: '四要素说清楚', category: '动手创作', sort: 1 });

    const c3 = insertRow(db, 'course_series', { org_id: null, source: 'official', title: 'AI 魔法第一课：学会向 AI 提好问题', description: '平台官方通识课：用“目标—画面—动作—感受”四步法，把脑中的点子说清楚，让 AI 真正帮上忙。', grade: '小学 3–6 年级', difficulty: 1, cover: svgCover('向 AI 提好问题', '#43c6ac', '#1e88e5', '官方通识课 · 咔咔创客'), status: 'published', version: 1, tags: JSON.stringify(['AI 素养', '通识']), created_by: adminId, created_at: t, updated_at: t });
    const l31 = insertRow(db, 'lessons', { series_id: c3, position: 1, title: '第 1 课 · 好问题长什么样', summary: '用四步提问法，把“帮我做个东西”变成清楚、具体的创作需求。', minutes: 35, points_estimate: 60, status: 'published', created_at: t });
    const l32 = insertRow(db, 'lessons', { series_id: c3, position: 2, title: '第 2 课 · 让 AI 当你的美术搭档', summary: '学习描述色彩、构图和风格，把想象变成画面提示词。', minutes: 35, points_estimate: 60, status: 'published', created_at: t });
    insertRow(db, 'lesson_assets', { lesson_id: l31, group: '课件', title: '四步提问法', kind: 'text', content: '四步提问法\n\n1. 目标：我想做一个什么？\n2. 画面：里面有什么、在哪里？\n3. 动作：它正在做什么？\n4. 感受：希望看到的人有什么感觉？\n\n把四句话连起来，就是一个好问题。', meta_json: '{}', sort: 1 });
    insertRow(db, 'prompt_templates', { lesson_id: l31, title: '四步提问法模板', body: '我想做的是……；画面里会有……；它正在……；希望看到的人感到……。请根据我的描述给出一个最小的实现方案。', summary: '好问题的四个要素', category: '课堂引导', sort: 1 });
    insertRow(db, 'lesson_assets', { lesson_id: l32, group: '课件', title: '给出画面的三个词', kind: 'text', content: '描述画面时，先说清三个词：\n\n主体（是谁 / 是什么）、风格（可爱 / 科幻 / 手绘）、光线与颜色（暖色 / 清晨 / 霓虹）。', meta_json: '{}', sort: 1 });
    insertRow(db, 'prompt_templates', { lesson_id: l32, title: '我的第一张提示词', body: '请画一只正在看书的小狐狸，风格是温暖的儿童绘本，背景是秋天的森林，主色调是橙色和金色。', summary: '主体 + 风格 + 颜色', category: '动手创作', sort: 1 });

    const c4 = insertRow(db, 'course_series', { org_id: org2, source: 'school', title: '声音的魔法：用代码做一首歌', description: '合作机构上架课程：认识节奏、音符与循环，用几行代码排出属于自己的小旋律。', grade: '小学 3–6 年级', difficulty: 2, cover: svgCover('用代码做一首歌', '#a66bff', '#ff5c8a', '课程广场 · 滨江少年创客中心'), status: 'published', plaza_status: 'approved', version: 1, tags: JSON.stringify(['音乐', '编程']), created_by: 6, created_at: t, updated_at: t });
    const l41 = insertRow(db, 'lessons', { series_id: c4, position: 1, title: '第 1 课 · 用代码排出节奏', summary: '把“咚—哒—哒”的节奏翻译成代码里的节奏型，并重复四遍。', minutes: 40, points_estimate: 80, status: 'published', created_at: t });
    insertRow(db, 'lesson_assets', { lesson_id: l41, group: '课件', title: '节奏是什么', kind: 'text', content: '节奏是什么？\n\n长短不同的声音排在一起，就成了节奏。\n试一试：先拍手四下，读出“咚—哒—哒—咚咚”，这就是一个节奏型。', meta_json: '{}', sort: 1 });
    insertRow(db, 'prompt_templates', { lesson_id: l41, title: '我的节奏型', body: '请用 JavaScript 的 Web Audio API 写一个单文件网页，循环播放我给定的节奏型“咚—哒—哒—咚咚”，并告诉我在哪里可以修改速度。', summary: '让 AI 写出第一段节奏', category: '动手创作', sort: 1 });

    // ---------- 班级 ----------
    const cls1 = insertRow(db, 'classes', { org_id: org1, name: '创客启蒙 A 班', teacher_id: teacher1, mode: 'live', status: 'active', package_id: pkg1, schedule_mode: 'custom', schedule_json: JSON.stringify([{ weekday: 3, time: '18:30', lesson_id: l1, title: '点亮第一盏灯' }]), note: '周三傍晚班，混合三年级与四年级。', revision: 1, created_at: t, updated_at: t });
    insertRow(db, 'classes', { org_id: org1, name: '创意网页 B 班', teacher_id: teacher1, mode: 'online', status: 'archived', package_id: pkg2, schedule_mode: 'custom', schedule_json: '[]', note: '往期班（归档示例）', revision: 1, created_at: t, updated_at: t, archived_at: t });
    for (const sid of [stu1, stu2]) insertRow(db, 'class_members', { class_id: cls1, user_id: sid, joined_at: t });

    // ---------- 示例作品（本地云端目录） ----------
    const saveWorkRevision = (workId, number, files, note = '初始版本') => {
      const relDir = `works/${workId}/r${number}`;
      const absDir = path.join(cloudDir, 'works', String(workId), `r${number}`);
      fs.mkdirSync(absDir, { recursive: true });
      const manifest = [];
      let total = 0;
      for (const f of files) {
        const buf = Buffer.from(f.content, 'utf8');
        const target = path.join(absDir, ...f.path.split('/'));
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, buf);
        total += buf.length;
        manifest.push({ path: f.path, size: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex'), encoding: 'base64' });
      }
      return insertRow(db, 'work_revisions', { work_id: workId, number, manifest_json: JSON.stringify(manifest), note, storage_dir: relDir, size_bytes: total, created_at: t });
    };
    const htmlNight = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>会呼吸的小夜灯</title>
<style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#171326;color:#fff;font-family:system-ui,"PingFang SC",sans-serif;overflow:hidden}
.room{text-align:center}.lamp{width:180px;height:180px;border-radius:50%;margin:0 auto 28px;background:radial-gradient(circle at 38% 32%,#fff6d5,#ffc46b 45%,#ff8c5a);animation:breathe 4s ease-in-out infinite}
@keyframes breathe{0%,100%{box-shadow:0 0 18px 4px rgba(255,190,110,.25);transform:scale(.92)}50%{box-shadow:0 0 90px 38px rgba(255,170,90,.55);transform:scale(1.05)}}
h1{font-size:24px;margin:0 0 8px;font-weight:700}p{color:#d9ccf5;margin:0;font-size:15px}
</style></head><body><div class="room"><div class="lamp"></div><h1>小满的呼吸小夜灯</h1><p>慢慢亮起，再慢慢暗下去。</p></div></body></html>`;
    const htmlStars = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>星星收集小游戏</title>
<style>body{margin:0;background:#0c1230;color:#fff;font-family:system-ui,"PingFang SC",sans-serif;display:grid;place-items:center;min-height:100vh}canvas{border-radius:18px;background:radial-gradient(circle at 50% 0%,#26346e,#0b1030);box-shadow:0 16px 50px rgba(0,0,0,.45)}.tip{margin-top:10px;color:#b8c4ff;font-size:14px}</style></head>
<body><div style="text-align:center"><canvas id="c" width="480" height="360"></canvas><div class="tip">← → 移动小篮子，每接住一颗星星得 1 分</div></div>
<script>
const c=document.getElementById("c"),g=c.getContext("2d");let bx=220,score=0,stars=[],t=0;
addEventListener("keydown",e=>{if(e.key==="ArrowLeft")bx=Math.max(0,bx-32);if(e.key==="ArrowRight")bx=Math.min(420,bx+32);});
function loop(){t++;g.clearRect(0,0,480,360);g.fillStyle="#ffe066";g.beginPath();g.arc(390,40,18,0,7);g.fill();
if(t%26===0)stars.push({x:24+Math.random()*430,y:-16,v:1.6+Math.random()*1.6});
stars.forEach(s=>s.y+=s.v);stars=stars.filter(s=>{const hit=s.y>304&&s.y<326&&s.x>bx&&s.x<bx+60;if(hit)score++;return s.y<380&&!hit;});
g.fillStyle="#ffd43b";stars.forEach(s=>{g.beginPath();g.arc(s.x,s.y,8,0,7);g.fill();});
g.fillStyle="#8fe3ff";g.fillRect(bx,318,60,24);g.fillStyle="#fff";g.font="20px sans-serif";g.fillText("得分 "+score,18,32);requestAnimationFrame(loop);}
loop();
</script></body></html>`;
    const htmlDraft = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>我的像素画板（草稿）</title><style>body{font-family:system-ui,"PingFang SC",sans-serif;background:#faf7ff;color:#3b2b63;padding:32px}button{padding:8px 16px;border-radius:8px;border:0;background:#7c5cff;color:#fff}</style></head><body><h1>我的像素画板</h1><p>草稿：16 × 16 网格正在搭建中……</p><button>还没做完，先把画布搭起来</button></body></html>`;
    const mkWork = (userId, projectId, title, kind, description, cover, files, published) => {
      const wid = insertRow(db, 'works', { org_id: org1, user_id: userId, class_id: cls1, project_id: projectId, title, kind, description, cover, status: 'draft', views: published ? 0 : 0, created_at: t, updated_at: t });
      const rid = saveWorkRevision(wid, 1, files);
      if (published) run(db, "UPDATE works SET current_revision_id = ?, published_revision_id = ?, status = 'published', published_at = ?, views = ? WHERE id = ?", [rid, rid, t, 0, wid]);
      else run(db, 'UPDATE works SET current_revision_id = ? WHERE id = ?', [rid, wid]);
      return wid;
    };
    const w1 = mkWork(stu1, 'breathing-night-light', '会呼吸的小夜灯', 'web', '用色彩和光晕慢慢“呼吸”的小夜灯，夜晚看起来暖暖的。', svgCover('会呼吸的小夜灯', '#ffb86b', '#ff6b8b'), [{ path: 'index.html', content: htmlNight }], true);
    const w2 = mkWork(stu2, 'star-collector', '星星收集小游戏', 'game', '移动小篮子接住掉下来的星星，看谁接得又快又准。', svgCover('星星收集小游戏', '#4f6bff', '#8a5cff'), [{ path: 'index.html', content: htmlStars }], true);
    const w3 = mkWork(stu1, 'pixel-board-draft', '我的像素画板（草稿）', 'web', '还在搭建中的 16 × 16 像素画板。', svgCover('像素画板（草稿）', '#8fb8ff', '#b89aff'), [{ path: 'index.html', content: htmlDraft }], false);
    insertRow(db, 'cloud_kv', { work_id: w1, key: 'breath_seconds', value_json: '4', updated_at: t });
    insertRow(db, 'lesson_examples', { lesson_id: l1, work_id: w1, title: '小满的呼吸小夜灯', cover: svgCover('会呼吸的小夜灯', '#ffb86b', '#ff6b8b'), sort: 1, created_at: t });
    insertRow(db, 'lesson_examples', { lesson_id: l31, work_id: w2, title: '小星的星星收集器', cover: svgCover('星星收集小游戏', '#4f6bff', '#8a5cff'), sort: 1, created_at: t });

    // ---------- 黑客松 / 站内信 ----------
    insertRow(db, 'hackathon_settings', { org_id: org1, season: '2026 春季创意黑客松', reward_points: 100, student_entry_enabled: 1, status: 'active', updated_at: t });
    insertRow(db, 'hackathon_submissions', { org_id: org1, user_id: stu1, work_id: w1, title: '会呼吸的小夜灯', status: 'pending', created_at: t });
    insertRow(db, 'inbox_messages', { user_id: o1admin, org_id: org1, title: '欢迎来到咔咔创客机构工作台', body: '林老师你好：\n\n这里可以管理班级、老师与学员账号、积分套餐和学员开通。建议先在「课程中心 → 课程广场」看看官方课与广场课，再到「班级管理」为班级选择今天要上的课时。\n\n祝教学顺利！', kind: 'system', created_at: t });
    insertRow(db, 'inbox_messages', { user_id: o1admin, org_id: org1, title: '模型升级提示：kaka-chat 支持 DeepSeek 真实模型', body: '平台已在管理后台接入 DeepSeek。管理员填写并启用 API Key 后，桌面端 kaka-chat 将调用真实模型并照常按 token 记录积分与用量；未配置时回退到本地离线演示模型，回复会明确标注。生图仍为演示占位 SVG，视频生成上游未接通，不会扣除积分。', kind: 'system', read_at: daysFromNow(-1), created_at: daysFromNow(-2) });

    // ---------- 师资培训 ----------
    const tr1 = insertRow(db, 'teacher_trainings', { org_id: null, title: 'AI 创意教学法 · 入门', description: '了解如何把 AI 变成课堂里的创意伙伴，而不是答案机器。', cover: svgCover('AI 创意教学法', '#43c6ac', '#1e88e5', '教师培训 · 咔咔创客'), minutes: 90, status: 'published', created_by: adminId, created_at: t });
    for (const [pos, title, summary, minutes] of [[1, '认识 AI 创意课堂', '从“教工具”转向“教创造”：一节课的三个环节。', 20], [2, '用提示词把想法说清楚', '四步提问法与课堂示范话术。', 35], [3, '作品分享与正向点评', '如何组织 5 分钟作品展示，让学生越做越想再做。', 35]]) insertRow(db, 'training_lessons', { training_id: tr1, position: pos, title, summary, minutes, resource_url: '', created_at: t });
    const tr2 = insertRow(db, 'teacher_trainings', { org_id: org1, title: '咔咔创客课堂管理实操', description: '机构内部培训：开课、课堂码、AI 次数上限和作品云同步。', cover: svgCover('课堂管理实操', '#ffb86b', '#ff6b8b', '机构内训 · 咔咔创客'), minutes: 30, status: 'published', created_by: o1admin, created_at: t });
    for (const [pos, title, summary, minutes] of [[1, '课堂与 AI 次数上限', '开课时如何为学生设置 AI 对话次数，以及如何实时调整。', 15], [2, '学生作品发布到作品社区', '云同步、发布和撤回的正确顺序。', 15]]) insertRow(db, 'training_lessons', { training_id: tr2, position: pos, title, summary, minutes, resource_url: '', created_at: t });

    // ---------- 宣传物料 / 素材 / 知识库 ----------
    insertRow(db, 'promo_materials', { org_id: null, title: '2026 春季招生海报模板', usage: '招生宣传', cover: svgCover('招生海报模板', '#7c5cff', '#ff5c8a', '宣传物料 · 咔咔创客'), description: '可替换机构名称与联系方式的基础海报版式（演示模板）。', url: 'builtin://promo/spring-poster', sort: 1, downloads: 23, status: 'published', created_at: t });
    insertRow(db, 'promo_materials', { org_id: null, title: ' Scratch 创意课家长说明单', usage: '课程说明', cover: svgCover('家长说明单', '#43c6ac', '#1e88e5', '宣传物料 · 咔咔创客'), description: '用一页纸向家长说明创意编程课学什么、怎么学。', url: 'builtin://promo/parent-handout', sort: 2, downloads: 18, status: 'published', created_at: t });
    insertRow(db, 'promo_materials', { org_id: org1, title: '咔咔创客 A 班课堂邀请卡', usage: '班级通知', cover: svgCover('课堂邀请卡', '#ffb86b', '#ff6b8b', '机构宣传物料'), description: '发给家长的课堂展示邀请卡。', url: 'builtin://promo/class-invite', sort: 3, downloads: 5, status: 'published', created_at: t });
    const cats = ['图标', '背景', '音效', '角色'];
    const catIds = cats.map((name, i) => insertRow(db, 'material_categories', { name, sort: i + 1 }));
    for (const [i, title, type, tags, downloads] of [[0, '像素星星图标包', 'PNG', ['像素', '星星'], 156], [1, '星空渐变背景', 'JPG', ['星空', '渐变'], 98], [2, '清脆提示音合集', 'WAV', ['提示音', '课堂'], 64], [3, '会跳舞的小机器人', 'GIF', ['机器人', '像素'], 121]]) insertRow(db, 'creative_materials', { org_id: null, category_id: catIds[i], title, type, url: `builtin://materials/${i + 1}`, cover: svgCover(title, ['#7c5cff', '#5aa9ff', '#43c6ac', '#ffb86b'][i], ['#ff5c8a', '#7c5cff', '#1e88e5', '#ff6b8b'][i], '官方素材 · 演示占位'), tags: JSON.stringify(tags), status: 'published', downloads, created_at: t });
    const kb1 = insertRow(db, 'knowledge_bases', { org_id: null, name: 'AI 创意课程设计指南', description: '面向小学与初中的项目式 AI 创意课程设计方法（平台官方知识库）。', doc_count: 3, status: 'published', created_at: t });
    for (const [title, content] of [['如何设计一节 40 分钟的创客课', '建议结构：10 分钟情境导入 → 10 分钟示范与拆解 → 15 分钟动手创作 → 5 分钟展示点评。\n\n关键原则：让学生先说出想法，再打开工具；每节课只聚焦一个新概念。'], ['课堂中的 AI 使用边界与约定', '1. AI 是创作伙伴，不是替你完成作业的人。\n2. 先自己想，再用提示词把想法说清楚。\n3. 引用 AI 生成的内容时要说明。\n4. 不向 AI 输入个人隐私信息。'], ['家校沟通：怎样向家长说明 AI 创作课', '用“孩子做出了什么”来讲课程：展示作品、说明孩子在过程中练到的表达能力、逻辑思维与审美判断。少讲技术名词，多讲成长故事。']]) insertRow(db, 'knowledge_docs', { kb_id: kb1, title, content, created_at: t });
    const kb2 = insertRow(db, 'knowledge_bases', { org_id: org1, name: '咔咔创客教师手册', description: '本机构课堂流程、账号与积分说明。', doc_count: 2, status: 'published', created_at: t });
    for (const [title, content] of [['上课流程速查', '① 机构管理员在「班级管理」确认班级与学员；② 老师在「教学首页」选择课时并点击「开启课堂」；③ 学生输入课堂码加入；④ 学生用 AI 对话时每次扣减机构积分并计入次数；⑤ 老师超管可在「积分用量」查看明细。'], ['学员账号与积分规则', '每位学员的套餐开通会按「月积分 × 月数」发放到机构积分池；AI 对话按输入/输出 token 估算扣点。若机构余额不足，AI 调用会提示余额不足，请先在「积分充值」充值。']]) insertRow(db, 'knowledge_docs', { kb_id: kb2, title, content, created_at: t });
    // 访客/接入事件（少量演示数据，不来自原站）
    for (const [openid, nickname, city] of [['demo_mp_0001', '小树苗', '杭州'], ['demo_mp_0002', '爱画画的豆豆', '宁波'], ['demo_mp_0003', '编程小达人', '温州']]) insertRow(db, 'mp_visitors', { openid, nickname, city, visited_at: t, created_at: t });

    out = { org1, org2, adminId, o1admin, teacher1, stu1, stu2, pkg1, pkg2, pkg3, c1, c2, c3, c4, l1, l2, l21, l31, l32, l41, cls1, w1, w2, w3, tr1, tr2, kb1, kb2 };
  });

  return { seeded: true, accounts, ids: out };
}

// Resolve only the entrypoint itself; no database/data path is opened until the
// explicitly allowed mode and exact CLI arguments have been checked.
let isMain=false;
try{isMain=Boolean(process.argv[1]&&fs.realpathSync(process.argv[1])===fileURLToPath(import.meta.url));}catch{}
if(isMain){
  const args=process.argv.slice(2);
  if(!['development','test'].includes(process.env.NODE_ENV)){
    console.error('seed_environment_forbidden: 仅显式 NODE_ENV=development 或 test 可执行演示数据初始化。');
    process.exitCode=1;
  }else if(args.length>1||(args.length===1&&args[0]!=='--force')){
    console.error('seed_invalid_arguments: 仅支持无参数或显式 --force。');
    process.exitCode=1;
  }else{
    const dbPath=process.env.KAKA_DB||path.join(DATA_DIR,'kaka.sqlite');
    let db;
    try{
      if(args[0]==='--force'){
        for(const suffix of ['','-wal','-shm'])fs.rmSync(dbPath+suffix,{force:true});
        fs.rmSync(CLOUD_DIR,{recursive:true,force:true});
      }
      db=openDb(dbPath);
      const res=seedDatabase(db,CLOUD_DIR);
      console.log(res.seeded?'演示数据已写入（仅开发/测试；不输出账号和口令）。':res.message);
    }catch{
      console.error('seed_failed: 演示数据初始化失败，请核查指定的本地开发数据目录。');
      process.exitCode=1;
    }finally{db?.close();}
  }
}
