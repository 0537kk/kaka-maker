# kaka-chat → DeepSeek：本地配置与验证说明

> 基础 DeepSeek 改版已由用户验证后提交并推送私有库 `6086a94`；其后工作区运行增强与「自选思考/推理强度」为**本机工作区修改，尚未 git commit / push / 上传 GitHub**。测试、种子与文档不含真实 DeepSeek API Key；正式本机库由用户填写的密钥、开关、模型和既有用量保留，开发未读取或输出密钥。自动化只用一次性模拟 Key 与本地模拟上游，不产生官方调用或费用。

## 1. 你只需要在原 kaka-chat 配置里填一个 Key

1. 仅在隔离开发项目目录执行 `NODE_ENV=development npm start`，确认 <http://127.0.0.1:8787/api/health> 可访问且已加载新后端。
2. 打开管理后台，使用仅在隔离开发库中创建的合成演示平台管理员（新 fixture 手机号 `13800000099`）或你自己的授权测试账号。本文不再记录历史登录密码；正式账号和真实数据不得用于演示登录。
3. 左侧进入 **计费与用量 → 计费与模型**（`/admin/billing`）。页面上没有另设的顶部「真实模型接入」卡片；原来的模型列表即配置入口，`kaka-chat` 一行现在直接显示 `deepseek · 上游地址 · 实际调用 <实际模型>`（新库默认 `deepseek-chat`，可以配置为 `deepseek-flash` 等）。
4. 点击 `kaka-chat` 右侧 **编辑**，打开原来的 **编辑模型 · kaka-chat** 弹窗。控制台标识 `kaka-chat`、能力类型对话、计费单价、默认模型都沿用原配置。
5. 在弹窗内嵌的 **DeepSeek 接入 · kaka-chat 的真实模型配置** 区域粘贴你自己的 **DeepSeek API Key**（仅密码框写入；保存后只显示末四位，不再回显完整 Key）。这是唯一的必填项。
6. 其余默认值可直接用，也可按开通情况调整：
   - 供应商：`deepseek`（固定随 kaka-chat 配置，不再单独选择）
   - 上游地址 / Base URL：`https://api.deepseek.com`（也支持带 `/v1` 的 OpenAI-compatible 地址）
   - DeepSeek 模型名：`deepseek-chat`（默认；也可按账号可用型号改为 `deepseek-flash`、`deepseek-reasoner` 等。正式库已由你配置为 `deepseek-flash`，界面保留并显示该名称）
   - 控制台别名：`kaka-chat`（保持不变，模型目录、调用历史与积分结算继续使用这个名称）
7. 弹窗底部的 **启用该模型** 沿用 `kaka-chat` 原有启用状态：若原来已启用，填好 Key 后直接 **保存配置** 即可打开真实调用；若原来关闭，才需要打开该开关。弹窗不再要求你到顶部另点“启用 DeepSeek 真实模型”。保存后点 **测试已保存的连接**，或重开后点该按钮，服务端会请求已保存的 Base URL 的 `/models` 并显示绿色成功提示。停用、清除 Key、允许/禁止手工切回本地演示也都在这个编辑弹窗中完成。
8. 完全退出并重新打开 `releases/mac-arm64/咔咔创客.app`（或重启云端并重新登录，让主进程重新读取模型配置），用学员小满登录。登录后工作台输入框旁模型按钮 **只显示模型名**，例如 `deepseek-chat` 或你配置的 `deepseek-flash`（不是 `Hermes · DeepSeek · …`）；模型名来自后台实际配置，不额外加厂商、框架或别名前缀。底部仍显示“由 Hermes Agent 驱动 · …经咔咔云端网关调用，按 token 结算机构积分”。发一条创作指令即可验证真实生成与工具写入。若在允许回退的模式中选了演示，按钮只显示 `kaka-local`。
9. **可选思考与推理强度（本地新增）**：点击仍是纯模型名的按钮，打开模型路由菜单。左侧可搜索模型，右侧是选项：实际模型支持思考（如 `deepseek-flash`、`deepseek-reasoner`）时显示 **思考** 开关与 **最小 / 低 / 中 / 高 / 最高** 五档，默认开启思考、低档；点选后自动保存并重启 Hermes 网关。关闭思考时五档禁用，提示模型将直接回答；再次开启保留上次高档。`deepseek-chat` 等普通对话模型与 `kaka-local` 不显示思考选项。按钮始终只显示模型名，强度只在菜单/提示/运行状态说明中展示。

如果旧开发进程仍在监听，先确认其身份和维护范围，由负责人按原启动方式明确停止；新启动器拒绝复用任意占用端口，不会停止未知监听者。生产升级应先备份并在独立恢复副本中验收迁移，不能用开发重置替代迁移。`NODE_ENV=development KAKA_DATA_DIR="<已核验的临时合成库绝对目录>" KAKA_DB="<该目录下的临时 SQLite 文件绝对路径>" npm run seed:reset` 是破坏性演示重置（底层 `seed.js --force`），只能对明确指定、已核验的专用临时合成测试数据库使用，禁止正式或恢复数据；正式环境 CLI 会拒绝。

### 界面证据（打包版 + 本地模拟 DeepSeek 上游）

在 `kaka-chat` 原编辑弹窗填写模拟测试 Key、启用并测试连接成功（无顶部独立配置卡）：

![kaka-chat 原编辑弹窗中的 DeepSeek 配置](screenshots/desktop-13-deepseek-admin.png)

保存后模型列表的 `kaka-chat` 行真实状态：

![kaka-chat 已改为 DeepSeek](screenshots/desktop-17-deepseek-models-enabled.png)

桌面端自动切到 DeepSeek 路由（API Key 在云端，不下发桌面），模型按钮只显示实际模型名 `deepseek-chat`：

![桌面端 DeepSeek 路由与仅模型名按钮](screenshots/desktop-14-workspace-deepseek.png)

基础版模型菜单（后续菜单已增强为左搜索+右侧选项，见下）：

![桌面端 DeepSeek 模型菜单](screenshots/desktop-15-deepseek-models.png)

助手回复与作品由上游协议响应及 Hermes `write_file` 工具产生：

![DeepSeek 协议回复与作品](screenshots/desktop-16-deepseek-reply.png)

**本地新增：支持思考的模型（截图夹具为 `deepseek-flash`）**

左搜索模型、右侧选思考开关与五档强度（此时低档被选中；按钮只显示 `deepseek-flash`）：

![模型搜索、思考开关与五档强度](screenshots/desktop-21-model-thinking-menu.png)

选择高档后，菜单说明与顶部 toast 反馈，用户偏好和 Hermes 配置同步：

![推理强度设为高](screenshots/desktop-22-model-reasoning-high.png)

关闭思考，强度五档禁用；再开启保留用户已选高档：

![关闭思考](screenshots/desktop-23-model-reasoning-off.png)

> 截图里的地址 `127.0.0.1:8815` 与末四位 `2c1d` 属于自动化测试的本地模拟上游和一次性假 Key，不是真实凭据，也未写入正式数据库。

## 2. 相关业务逻辑如何同步

| 位置 | 行为 |
|---|---|
| 模型目录 `ai_models` | 不是新增第二个聊天模型：原有 `kaka-chat` 一行升级为 `provider=deepseek`、`base_url=https://api.deepseek.com`、实际上游模型由 `ai_providers.upstream_model` 配置，保留 `1/2 积分每千 tokens` 单价、启用与默认状态。管理员自定义过的地址不会被覆盖。客户端安全目录同时返回别名 `id/kaka-chat`、实际模型 `upstream_model`，以及仅针对思考模型的 `supports_thinking` 和白名单五档 `reasoning_efforts`。 |
| 供应商配置 `ai_providers` | 管理端仅保存一个 DeepSeek 配置：Base URL、实际模型、启用状态、是否允许手动回退本地演示、API Key 密文与末四位。GET 永不返回 Key/密文。前端不再在其上方另渲染一张独立接入卡，而是把这张配置表单并入原 `kaka-chat` 编辑弹窗。 |
| 启停一致性 | `saveProviderConfig` 把 `kaka-chat` 的 `ai_models.enabled` 与真实配置的启用状态同步写为同一个值：弹窗保存启用→目录启用；后台停用或清除 Key→目录也停用；未填 Key 不能启用。不会出现“模型目录已启用但真实配置关闭”的分裂状态。 |
| API Key 保护 | 服务端用 AES-256-GCM（随机 96-bit IV、认证标签）加密后入库。主密钥取 `KAKA_AI_ENC_KEY` 的 SHA-256，或 `KAKA_AI_ENC_KEY_FILE`，默认首次保存时在数据目录生成 `.ai-secret.key`（权限 600）。换机器/迁移数据目录请同时保留该文件；若丢失，后台清除 Key 后重新填写。 |
| 管理 API | `GET/PUT /api/admin/ai-provider`、`POST /api/admin/ai-provider/test` 仅平台管理员可用；前端正确解包统一 `{data: …}` 响应，保存成功的绿色提示表示服务端确认 `active=true`，测试成功显示连接结果，不再把成功误报为失败。测试连接由服务端请求 `{base_url}/models`。通用设置接口不能改写 `ai.mode` 或塞入明文密钥。 |
| 机构聊天接口 | `POST /api/org/ai/chat` 在 DeepSeek 激活时走真实非流式调用；上游失败返回可读错误、不扣积分、不写成功用量。未配置 Key/关闭时仍是 `kaka-local` 离线演示，响应带 `demo_notice`。 |
| 桌面 Hermes 网关与思考选项 | 主进程登录后拉取 `/api/org/ai/runtime-config`（只含别名、实际模型名、能力/档位与代理路径，**无 Key、无供应商地址**），把 Hermes 的 `provider/base_url/model` 指到咔咔云端同源代理 `/api/org/ai/hermes/v1`。为让 Hermes 识别实际模型的 thinking 协议，`config.yaml` 的 `model.default` 使用实际模型名（如 `deepseek-flash`），`api_key` 用 `${KAKA_GATEWAY_TOKEN}`，令牌只经子进程环境传递；Key 不进入 Electron 渲染层、本地配置或应用日志。模型支持思考时 `config.yaml` 写 `agent.reasoning_effort`（开启为五档当前值，如 `high`；关闭为 `none`），思考模型输出预算 8192，普通模型仍 2048。切换/选项变更仅在空闲时执行并重启本机网关，偏好按用户保存；演示/普通对话模型不写思考能力。 |
| OpenAI-compatible 代理 | `GET /api/org/ai/hermes/v1/models`、`POST /api/org/ai/hermes/v1/chat/completions`：校验登录与机构隔离、模型必须启用；Hermes 使用已配置实际模型名（如 `deepseek-flash`）调用时，网关映射到 `ai_models` 中启用的 `kaka-chat` 计费行，同时兼容直接传 `kaka-chat`；未知或未启用名拒绝。对外上游正文统一用 `rt.upstreamModel`，思考模型按白名单处理 `thinking`/`reasoning_effort`（最小→low，低→low，中→high，高→high，最高→max；关闭删除 effort 并标 disabled），普通模型剥离这些字段；流式文本、`tool_calls` 与工具续轮的 `reasoning_content` 原样保留。Hermes 仍负责 Agent 循环、工具 schema、文件工具白名单和落盘。 |
| 用量与积分 | 成功完成后按上游 `usage`（缺失时估算）以 `ai_models` 的输入/输出单价结算，写 `usage_records`（`source=deepseek`、`model=kaka-chat`、token/积分、实际上游模型），同事务扣机构积分；流式响应只记一次账。预检余额不足直接 402，不发上游请求。请求前失败的调用不计费。 |
| 桌面模型按钮与目录 | 输入框旁按钮只显示 `modelShort`：真实模型取 `activeModel.upstream_model`（如 `deepseek-flash`），不额外拼 `Hermes · DeepSeek ·` 或强度；主进程 `publicModelCatalog()` 同步提供安全的 `upstream_model`、`supportsReasoning`、`reasoningEfforts`。菜单左搜索+右侧选项，实时更新用户偏好与运行状态；对话气泡的 Agent 标注、模型菜单与底部计费说明仍保留来源信息。真实模式只列已启用的 DeepSeek 模型，默认不允许 `kaka-local`；管理员可打开“允许回退”，菜单才出现本地演示。空闲切换/选项保存会重启 Hermes，创作进行中拒绝切换或改思考选项；无登录、云端不可达或关闭真实模型时安全回退演示并明确标注。 |
| 上游错误脱敏 | 401/403→提示管理员检查 Key；402→供应商余额；429→限流；5xx→服务暂不可用。其他错误截断并移除具体 Key 与 `sk-*` 形态。 |

## 3. 如何关闭、回退与重置

- **暂时停用真实模型**：在模型列表关闭 `kaka-chat` 行开关（等同停用 DeepSeek 配置并保存），或打开 `kaka-chat` 的编辑弹窗关闭「启用该模型」保存；桌面重开/重新登录后回到 `kaka-local`，Key 仍加密保留。列表开关和模型目录状态同步。
- **清除 Key**：在 `kaka-chat` 编辑弹窗打开「保存时清除已存 Key」并保存；密文与末四位清空，真实调用立即停用，模型目录同步停用。
- **换 Key/换模型**：在 `kaka-chat` 编辑弹窗直接填写新 Key（留空不改），或把实际模型名改为已开通的 DeepSeek 模型标识，保存后测试连接，再重开桌面端；按钮会随后台配置只显示新模型名。改成支持思考的型号后菜单出现思考/五档选项；改回 `deepseek-chat` 则菜单不提供思考选项且网关不会透传思考字段。
- **管理端行显示“已保存 Key · 未启用”**：说明 Key 已保存但开关关闭；在列表或编辑弹窗重新启用并保存。无 Key 时行显示“待填写 API Key”。
- **测试连接失败**：核对 Key、服务器到 `api.deepseek.com` 的 DNS/代理/出站 HTTPS 和账户额度；测试失败不会自动尝试本地演示，桌面端也不会把真实调用失败伪装成成功。

## 4. 本轮验证范围（诚实边界）

- **已验证**：AES-GCM 加密/解掩码/篡改拒绝、旧库迁移、禁用/清除/回退、状态同步、错误脱敏、余额不足预检、非流式真实协议、OpenAI 兼容流式 `tool_calls` 分片、完成记账唯一性；原 `kaka-chat` 编辑弹窗配置/保存/测试；打包桌面端从登录→只显示模型名的按钮→云端代理→Hermes→磁盘→预览/IDE运行/单文件删除→积分；**本轮新增**搜索+右侧思考开关/五档强度，低/高保存与重启保留，关闭不显示强度，四次真实模拟调用均到达已配置的 `deepseek-flash`，工具续轮回传 `reasoning_content`。使用本地 OpenAI-compatible 模拟上游与一次性测试假 Key：后端单测 **20/20**、桌面配置单测 **8/8**、打包 E2E **33/33**；API 写路径 **44/44**、运行时恢复 **14/14**。未消耗官方额度，未读/输出正式库真实 Key。
- **开发未使用真实 Key**：自动化没有向官方 DeepSeek 发过请求，也未核对官方实时模型名/账单。正式本机库中由你本人填写的 Key、模型配置与已有用量保持原样；请用你的 Key 点“测试已保存的连接”并实发一条对话确认。`deepseek-chat` 是默认值，实际模型名可以修改。
- **仍是演示**：`kaka-code`、`kaka-vision`、`kaka-image`、`kaka-video`、`kaka-voice` 的旧模板能力未接入 DeepSeek/其他真实模型；桌面图片/视频/播客/配音按钮仍未接媒体生成。真实 DeepSeek 目前接入的是 `kaka-chat` 的文本流式/工具调用通道。
- **提交状态（后续记录）**：基础 DeepSeek 改版经用户验证后已提交并推送私有库 <https://github.com/0537kk/kaka-maker>，提交 `6086a94`。其后新增的工作区文件打开、内置 Python 运行、单文件删除以及本轮的思考开关/推理强度是本地增强，见 README 2.3/2.4 与验收报告，尚未提交或推送。正式 API 已用新代码重启（`ai_mode=deepseek`），保留正式库用户配置及用量；不执行 `seed:reset`。

## 5. 复跑命令

```bash
cd "/Users/xiaoxiaoazhe/Documents/cc/ai魔法学院/replica"
npm run test:cloud          # 20/20：DeepSeek 加密/迁移/启停/代理/计费 + 思考五档收敛/关闭剥离/真实模型名映射
npm run e2e:deepseek        # 33/33：后台 kaka-chat 配置→打包桌面端菜单选档→工具/IDE运行/删除→模拟上游验证协议与计费
npm --prefix desktop test   # 8/8：Hermes 配置、推理强度、输出预算、状态脱敏等单测
npm run test:desktop        # 26/26：无 Key 默认演示模式回归
npm run e2e:runtime         # 14/14：运行环境自动补全/缓存/修复/离线重试
npm run verify:cloud        # 79/79 只读契约
npm run test:api            # 44/44 临时实例写路径（会自清理）
npm run smoke:admin         # 48/48 管理后台路由冒烟
```

证据：`docs/evidence/deepseek-reasoning-{cloud-unit,desktop-unit,e2e,api-flows,runtime-recovery,pack,api-restart}.log`；基础链路原始证据仍保存在 `docs/evidence/deepseek-*.log`。

> 历史证据日志中的明文账号/密码已在当前文件中脱敏，并未改写历史运行结果。Git 历史仍可能保留旧凭据；若任何真实账号复用了历史固定密码，请由授权负责人人工轮换并注销相关会话，核查访问记录。此次修改不改变任何现有数据库、用户密码、Git 历史或正式服务。
