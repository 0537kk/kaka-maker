# kaka-chat → DeepSeek：本地配置与验证说明

> 本轮仅修改本机工作区；**尚未 git commit / push / 上传 GitHub**。测试、种子与文档不含真实 DeepSeek API Key；正式本机库由用户自行填写的密钥、开关、模型和既有用量保留，开发未读取或输出密钥。请按本文用你自己的 Key 验证，确认后再同步仓库。

## 1. 你只需要在原 kaka-chat 配置里填一个 Key

1. 在项目目录执行 `npm start`，确认 <http://127.0.0.1:8787/api/health> 可访问且已加载新后端。
2. 打开 <http://127.0.0.1:8787/admin>，用平台管理员（如 `13287210621 / ke123456`）登录。
3. 左侧进入 **计费与用量 → 计费与模型**（`/admin/billing`）。页面上没有另设的顶部「真实模型接入」卡片；原来的模型列表即配置入口，`kaka-chat` 一行现在直接显示 `deepseek · 上游地址 · 实际调用 deepseek-chat`。
4. 点击 `kaka-chat` 右侧 **编辑**，打开原来的 **编辑模型 · kaka-chat** 弹窗。控制台标识 `kaka-chat`、能力类型对话、计费单价、默认模型都沿用原配置。
5. 在弹窗内嵌的 **DeepSeek 接入 · kaka-chat 的真实模型配置** 区域粘贴你自己的 **DeepSeek API Key**（仅密码框写入；保存后只显示末四位，不再回显完整 Key）。这是唯一的必填项。
6. 其余默认值可直接用，也可按开通情况调整：
   - 供应商：`deepseek`（固定随 kaka-chat 配置，不再单独选择）
   - 上游地址 / Base URL：`https://api.deepseek.com`（也支持带 `/v1` 的 OpenAI-compatible 地址）
   - DeepSeek 模型名：`deepseek-chat`（默认；正式库中若已由你改为其他实际模型则保留并显示该模型名）
   - 控制台别名：`kaka-chat`（保持不变，模型目录、调用历史与积分结算继续使用这个名称）
7. 弹窗底部的 **启用该模型** 沿用 `kaka-chat` 原有启用状态：若原来已启用，填好 Key 后直接 **保存配置** 即可打开真实调用；若原来关闭，才需要打开该开关。弹窗不再要求你到顶部另点“启用 DeepSeek 真实模型”。保存后点 **测试已保存的连接**，或重开后点该按钮，服务端会请求已保存的 Base URL 的 `/models` 并显示绿色成功提示。停用、清除 Key、允许/禁止手工切回本地演示也都在这个编辑弹窗中完成。
8. 完全退出并重新打开 `releases/mac-arm64/咔咔创客.app`（或重启云端并重新登录，让主进程重新读取模型配置），用学员小满登录。登录后工作台输入框旁模型按钮 **只显示模型名**，例如 `deepseek-chat`（不是 `Hermes · DeepSeek · deepseek-chat`）；模型名来自后台实际配置，不额外加厂商、框架或别名前缀。底部仍显示“由 Hermes Agent 驱动 · …经咔咔云端网关调用，按 token 结算机构积分”。发一条创作指令即可验证真实生成与工具写入。若在允许回退的模式中选了演示，按钮只显示 `kaka-local`。

若之前已经开着旧版云端进程，先 `npm stop && npm start` 让新后端生效。数据库在本机原库上幂等迁移，**不会清空作品、账号、你已填写的 Key 或计费记录**；`npm run seed:reset` 才会把整个演示库重置为空 Key，切勿用它代替迁移。

### 界面证据（打包版 + 本地模拟 DeepSeek 上游）

在 `kaka-chat` 原编辑弹窗填写模拟测试 Key、启用并测试连接成功（无顶部独立配置卡）：

![kaka-chat 原编辑弹窗中的 DeepSeek 配置](screenshots/desktop-13-deepseek-admin.png)

保存后模型列表的 `kaka-chat` 行真实状态：

![kaka-chat 已改为 DeepSeek](screenshots/desktop-17-deepseek-models-enabled.png)

桌面端自动切到 DeepSeek 路由（API Key 在云端，不下发桌面），模型按钮只显示实际模型名 `deepseek-chat`：

![桌面端 DeepSeek 路由与仅模型名按钮](screenshots/desktop-14-workspace-deepseek.png)

模型菜单仍明确说明真实模型来源与计费，不把按钮之外的说明信息删掉：

![桌面端 DeepSeek 模型菜单](screenshots/desktop-15-deepseek-models.png)

助手回复与作品由上游协议响应及 Hermes `write_file` 工具产生：

![DeepSeek 协议回复与作品](screenshots/desktop-16-deepseek-reply.png)

> 截图里的地址 `127.0.0.1:8815` 与末四位 `2c1d` 属于自动化测试的本地模拟上游和一次性假 Key，不是真实凭据，也未写入正式数据库。

## 2. 相关业务逻辑如何同步

| 位置 | 行为 |
|---|---|
| 模型目录 `ai_models` | 不是新增第二个聊天模型：原有 `kaka-chat` 一行升级为 `provider=deepseek`、`base_url=https://api.deepseek.com`、实际上游模型由 `ai_providers.upstream_model` 配置，保留 `1/2 积分每千 tokens` 单价、启用与默认状态。管理员自定义过的地址不会被覆盖。客户端安全目录同时返回别名 `id/kaka-chat` 与实际模型 `upstream_model/deepseek-chat`。 |
| 供应商配置 `ai_providers` | 管理端仅保存一个 DeepSeek 配置：Base URL、实际模型、启用状态、是否允许手动回退本地演示、API Key 密文与末四位。GET 永不返回 Key/密文。前端不再在其上方另渲染一张独立接入卡，而是把这张配置表单并入原 `kaka-chat` 编辑弹窗。 |
| 启停一致性 | `saveProviderConfig` 把 `kaka-chat` 的 `ai_models.enabled` 与真实配置的启用状态同步写为同一个值：弹窗保存启用→目录启用；后台停用或清除 Key→目录也停用；未填 Key 不能启用。不会出现“模型目录已启用但真实配置关闭”的分裂状态。 |
| API Key 保护 | 服务端用 AES-256-GCM（随机 96-bit IV、认证标签）加密后入库。主密钥取 `KAKA_AI_ENC_KEY` 的 SHA-256，或 `KAKA_AI_ENC_KEY_FILE`，默认首次保存时在数据目录生成 `.ai-secret.key`（权限 600）。换机器/迁移数据目录请同时保留该文件；若丢失，后台清除 Key 后重新填写。 |
| 管理 API | `GET/PUT /api/admin/ai-provider`、`POST /api/admin/ai-provider/test` 仅平台管理员可用；前端正确解包统一 `{data: …}` 响应，保存成功的绿色提示表示服务端确认 `active=true`，测试成功显示连接结果，不再把成功误报为失败。测试连接由服务端请求 `{base_url}/models`。通用设置接口不能改写 `ai.mode` 或塞入明文密钥。 |
| 机构聊天接口 | `POST /api/org/ai/chat` 在 DeepSeek 激活时走真实非流式调用；上游失败返回可读错误、不扣积分、不写成功用量。未配置 Key/关闭时仍是 `kaka-local` 离线演示，响应带 `demo_notice`。 |
| 桌面 Hermes 网关 | 主进程登录后拉取 `/api/org/ai/runtime-config`（只含别名、实际模型名、代理路径，**无 Key、无供应商地址**），把 Hermes 的 `provider/base_url/model` 指到咔咔云端同源代理 `/api/org/ai/hermes/v1`。`config.yaml` 用 `${KAKA_GATEWAY_TOKEN}`，登录令牌只经子进程环境传递；Key 不进入 Electron 渲染层、本地配置或应用日志。 |
| OpenAI-compatible 代理 | `GET /api/org/ai/hermes/v1/models`、`POST /api/org/ai/hermes/v1/chat/completions`：校验登录与机构隔离、模型必须启用、只允许对外别名 `kaka-chat`（不能拿真实供应商名绕过），把 `model` 映射为后台配置的实际模型，真实转发流式文本与 `tool_calls` 增量。Hermes 仍负责 Agent 循环、工具 schema、文件工具白名单和落盘。 |
| 用量与积分 | 成功完成后按上游 `usage`（缺失时估算）以 `ai_models` 的输入/输出单价结算，写 `usage_records`（`source=deepseek`、`model=kaka-chat`、token/积分、实际上游模型），同事务扣机构积分；流式响应只记一次账。预检余额不足直接 402，不发上游请求。请求前失败的调用不计费。 |
| 桌面模型按钮与目录 | 输入框旁按钮只显示 `modelShort`：真实模型取 `activeModel.upstream_model`（如 `deepseek-chat`），不额外拼 `Hermes · DeepSeek ·`；主进程 `publicModelCatalog()` 同步向渲染层提供安全的 `upstream_model` 字段。对话气泡的 Agent 标注、模型菜单与底部计费说明仍保留来源信息。真实模式只列已启用的 DeepSeek 模型，默认不允许 `kaka-local`；管理员可打开“允许回退”，菜单才出现本地演示。空闲切换会重启 Hermes，创作进行中拒绝切换；无登录、云端不可达或关闭真实模型时安全回退演示并明确标注。 |
| 上游错误脱敏 | 401/403→提示管理员检查 Key；402→供应商余额；429→限流；5xx→服务暂不可用。其他错误截断并移除具体 Key 与 `sk-*` 形态。 |

## 3. 如何关闭、回退与重置

- **暂时停用真实模型**：在模型列表关闭 `kaka-chat` 行开关（等同停用 DeepSeek 配置并保存），或打开 `kaka-chat` 的编辑弹窗关闭「启用该模型」保存；桌面重开/重新登录后回到 `kaka-local`，Key 仍加密保留。列表开关和模型目录状态同步。
- **清除 Key**：在 `kaka-chat` 编辑弹窗打开「保存时清除已存 Key」并保存；密文与末四位清空，真实调用立即停用，模型目录同步停用。
- **换 Key/换模型**：在 `kaka-chat` 编辑弹窗直接填写新 Key（留空不改），或把实际模型名改为已开通的 DeepSeek 模型标识，保存后测试连接，再重开桌面端；按钮会随后台配置只显示新模型名。
- **管理端行显示“已保存 Key · 未启用”**：说明 Key 已保存但开关关闭；在列表或编辑弹窗重新启用并保存。无 Key 时行显示“待填写 API Key”。
- **测试连接失败**：核对 Key、服务器到 `api.deepseek.com` 的 DNS/代理/出站 HTTPS 和账户额度；测试失败不会自动尝试本地演示，桌面端也不会把真实调用失败伪装成成功。

## 4. 本轮验证范围（诚实边界）

- **已验证**：AES-GCM 加密/解掩码/篡改拒绝、旧库迁移、禁用/清除/回退、两者状态同步、错误脱敏、余额不足预检、非流式真实协议、OpenAI 兼容流式 `tool_calls` 分片、完成记账唯一性；管理后台在 `kaka-chat` 原弹窗填测试 Key、保存成功 toast、连接成功 toast；打包桌面端从登录→只显示模型名的按钮→云端代理→Hermes→磁盘→预览→积分全链路。使用本地 OpenAI-compatible 模拟上游与一次性测试假 Key，后端单测 **19/19**、DeepSeek 专项 **21/21**，未消耗外部额度。
- **开发未使用真实 Key**：自动化没有向官方 DeepSeek 发过请求，也未核对官方实时模型名/账单。正式本机库中由你本人填写的 Key、模型配置与已有用量保持原样；请用你的 Key 点“测试已保存的连接”并实发一条对话确认。`deepseek-chat` 是默认值，实际模型名可以修改。
- **仍是演示**：`kaka-code`、`kaka-vision`、`kaka-image`、`kaka-video`、`kaka-voice` 的旧模板能力未接入 DeepSeek/其他真实模型；桌面图片/视频/播客/配音按钮仍未接媒体生成。真实 DeepSeek 目前接入的是 `kaka-chat` 的文本流式/工具调用通道。
- **尚未发布**：新代码、新构建包、README 与截图仅在本机，等待你验证后才 commit/push：<https://github.com/0537kk/kaka-maker> 仍停在上一版提交 `882e3caa4f0237f268515ef0b6c68217890bd805` / Release `v1.0.0`。

## 5. 复跑命令

```bash
cd "/Users/xiaoxiaoazhe/Documents/cc/ai魔法学院/replica"
npm run test:cloud          # 19/19：含 DeepSeek 加密、迁移、启停同步、代理、流式工具、计费、错误脱敏
npm run e2e:deepseek        # 21/21：后台原 kaka-chat 弹窗配置→打包桌面端→模拟 DeepSeek 上游真实协议链路
npm run test:desktop        # 26/26：无 Key 默认演示模式回归
npm run e2e:runtime         # 14/14：运行环境自动补全/缓存/修复/离线重试
npm run verify:cloud        # 79/79 只读契约
npm run test:api            # 44/44 临时实例写路径（会自清理）
npm run smoke:admin         # 48/48 管理后台路由冒烟
```

证据：`docs/evidence/deepseek-*.log`。
