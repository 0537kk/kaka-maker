# 咔咔创客 KAKA MAKER · 复刻工程（Hermes Agent 真集成 + 自动补全运行环境 + DeepSeek 可配置）

> 原创品牌、本地可运行的 AI 创意学习平台复刻。当前版本 **桌面 1.0.0 / Hermes 引擎 0.18.21 / 运行时 `0.18.21-kaka.2`**。
> 桌面端**真正运行上游 `hermes-agent`**；同时安装包保持轻量，**首次启动及每次启动自动检查本机运行环境，缺失或损坏时自动从咔咔自营运行时镜像下载、校验、补全，再启动 Hermes**。
>
> **GitHub 源码仓库说明**：仓库保存可维护的源码、测试、截图、验收文档和小型发布清单；`node_modules/`、虚拟环境、本机运行数据库、临时日志以及签名后的 `.app`、ZIP、运行时归档等大型生成物不入 Git 历史。克隆后请按第 6 节安装依赖、构建并运行；预构建安装包与运行时归档可以从原交付目录取得，或查看本仓库的 Releases。
>
> **2026-12-29 本轮增量（仅本机，尚未 commit/push）**：控制台原有模型 `kaka-chat` 已直接改为 **DeepSeek**，没有另设顶部接入卡；管理员在 `/admin/billing` 的模型列表点 `kaka-chat` 的「编辑」，在实际模型配置内自行填 API Key。启用后桌面端 Hermes 经咔咔云端代理真实调用所配置的 DeepSeek 模型（流式文本 + tool_calls + 积分台账）；未配置时仍明确回退 `kaka-local` 演示。客户端模型按钮只显示模型名（如 `deepseek-chat`）。配置、加密与验证步骤见 [`docs/DeepSeek接入说明.md`](docs/DeepSeek接入说明.md)。GitHub 私有库目前仍是上一版 `882e3ca`，**等用户验证通过后再上传**。

![咔咔创客桌面端 · 真实 Hermes Agent 已就绪](docs/screenshots/desktop-02-workspace-hermes.png)

## 1. 一眼看懂：哪些是真的，哪些是本地演示

| 问题 | 真实情况 |
|---|---|
| 桌面端是不是真的用 `hermes-agent`？ | **是。** 打包版主进程先准备本机 Python/Hermes 运行时，再启动上游 `hermes_cli.web_server.start_server`，经 WebSocket JSON-RPC 调用 `session.create → prompt.submit → session.interrupt`，由上游 `AIAgent` 完成会话、模型请求、工具调用、文件写入、流式事件与中断。 |
| 运行时是否随安装包附带？ | **不是。** 最终 `.app` 约 233 MB（仅 Electron/React 应用），`Resources` 只有 `app.asar`、`runtime-manifest.json`、`update.json` 等，**没有 `engine/` 或 `runtime/`**。Hermes 运行时单独放在咔咔自营镜像 `releases/runtime-mirror/`，由应用自动下载到本机。 |
| 何时自动下载/补全？ | **每次启动**先检查本机 `runtime-env`：安装记录、运行时版本、归档 SHA-256/字节数、关键文件存在与大小、Python 可执行权限、关键文件 SHA-256、Python 依赖导入自检。全部通过就复用缓存（不联网下载）；缺失、版本过旧或不完整/损坏就自动重新下载、校验、解压、自检并激活，随后才启动 Hermes。 |
| 从哪里下载？ | 默认从咔咔自家云端 API 提供的只读镜像 `http://127.0.0.1:8787/runtime`（由 `cloud-api` 托管 `releases/runtime-mirror/`）。可用 `KAKA_RUNTIME_MIRROR` 指向自建 HTTPS/内网静态镜像；`runtime-manifest.json` 也可配置备用 `mirrorBases`。下载边下边算 SHA-256，多镜像可依次回退。 |
| 上游版本和来源 | gitee `shi-nan/vibe-agent` 的 `vibe/stable`，Python 包 `hermes-agent 0.18.21`，基线 commit `73ebbb3ff1c1ec22ca1d8951a09d2d93c092b541`（短哈希 `73ebbb3`），fork 分支 `kaka/stable`。保留上游 MIT `LICENSE`/`NOTICE`，未改核心循环。 |
| 模型是谁？ | **两种模式，界面如实标注。**① 平台管理员在后台保存 DeepSeek API Key 并启用：`kaka-chat` 由 Hermes 经咔咔云端 OpenAI-compatible 代理真实调用供应商模型（默认 `deepseek-chat`），可流式返回文本/工具调用；② 未配置/关闭/明确允许回退：使用随运行时提供的 **`kaka-local` 本地离线演示模型**（`engine/kaka/hermes_local_model.py`），它是规则演示、**不是大模型**。 |
| 没有 API Key 吗？ | 干净种子**不带任何真实 Key**，默认以 `kaka-local` 离线演示启动。管理员在 <http://127.0.0.1:8787/admin/billing> 自行填入 DeepSeek API Key，服务端 AES-256-GCM 加密；Key 不下发桌面、不写进本地配置/日志、不出现在管理端回显。 |
| 之前那份 `kaka_engine.py` 呢？ | 作为早期 **stdlib 离线兼容/回归入口**保留（`npm run test:engine` 的 4 项旧回归仍覆盖它），但**桌面端主进程、IPC、最终运行链路不加载也不启动它**。 |
| 阿飞人格 | 保留「阿飞」人格与教学规则，`engine/kaka/home/SOUL.md` 在启动时复制到 `userData/hermes-home/SOUL.md`，由 Hermes 载入。旧品牌「魔法学院」→「咔咔创客」。 |

### 1.1 启动与运行链路

```text
未配置 API Key 时的默认演示分支（配置 DeepSeek 后见下文“真实模型路由”）：

```text
点击打开 咔咔创客.app（只有 Electron + React + 检查/下载器，没有 Python/Hermes）
 └─ 主进程 initRuntimePipeline()  (desktop/electron/main.cjs)
      └─[A] RuntimeBootstrap.ensure()  (desktop/electron/runtime-bootstrap.cjs)
            ① 每次启动检查 userData/runtime-env：安装记录/版本/关键文件/权限/关键 SHA-256/Python 自检
            ② 全部正常 → source=cache（直接复用，不下载）
            ③ 首次/缺失/损坏 → 全屏进度卡显示真实阶段与百分比
                 GET <镜像>/kaka-hermes-runtime-0.18.21-kaka.2.tar.gz（默认 127.0.0.1:8787/runtime）
                 → 流式写入 userData 下私有临时目录，限制期望字节数并实时 SHA-256
                 → 与 runtime-manifest.json 的归档 bytes + sha256 比对
                 → 解压到临时 staging → 校验关键文件大小/摘要 → 试跑自带 CPython 导入依赖
                 → 通过后同一文件系统 rename 到 userData/runtime-env（写入安装标记）
                 → 失败清理临时文件；不完整/离线时显示错误与「重新检测并修复」
      └─[B] 用刚校验好的 runtime-env 启动 HermesRuntime (desktop/electron/hermes-runtime.cjs)
            ├─ CPython 3.12.13  engine/kaka/hermes_local_model.py --port <随机空闲端口>
            │    本地 OpenAI-compatible 演示模型（/health、/v1/chat/completions，流式 tool_calls）
            └─ 同一 CPython  −u −c "from hermes_cli.web_server import start_server; …"
                  HERMES_HOME=userData/hermes-home（隔离 config.yaml 与 SOUL.md）
                  HERMES_TUI_TOOLSETS=file · PYTHONPATH=<runtime>/engine 依赖 + 源码
                  model.default=kaka-local · provider=custom · base_url=http://127.0.0.1:<modelPort>/v1
                  │
                  ▼  上游真正的 hermes-agent 0.18.21
                  hermes_cli.web_server → tui_gateway (JSON-RPC / WebSocket)
                    └─ AIAgent 会话循环 → 请求模型 → 收到 write_file tool_call
                         → tools/registry.py → tools/file_tools.py 写项目真实 cwd
                         → tool 结果回填模型 → 助手回复（delta / complete / tool 事件）
                         │
                         ▼ 主进程转 project 级事件 → 渲染层流式显示 / 预览刷新
```

**真实模型路由（管理员启用 DeepSeek + 已有 Key）**：`HermesRuntime` 不启动本地演示模型进程，也不传 `OPENAI_API_KEY`；`config.yaml` 为 `model.default=kaka-chat / provider=custom / base_url=<云端 API>/api/org/ai/hermes/v1 / api_key="${KAKA_GATEWAY_TOKEN}"`。主进程经子进程环境传当前登录令牌；云端校验机构身份后，用服务端加密保存的供应商 Key 转发请求到 `{base_url}/chat/completions` 并把实际模型映射为 `deepseek-chat`。Hermes 的 Agent 循环、工具 schema、`write_file` 执行、流式事件完全不变；成功完成后云端按上游 usage 扣机构积分并写入 `usage_records(source=deepseek)`。桌面端只收到安全模型目录（无 Key、无供应商地址），切换/回退会重启本机网关。

- 创建会话：`session.create {title, cwd: <项目绝对目录>}`（项目在 `userData/projects/<id>/`）；后续 `prompt.submit`；停止 `session.interrupt`；关闭 `session.close`。工具仅 `HERMES_TUI_TOOLSETS=file`（read/write/patch/search），没有终端、浏览器或外网工具。
- `kaka-local` 演示模型能力范围：**贪吃蛇、接星星、烟花、像素画板、彩色小猫、冬日雪花、创意主页** 7 个原创 HTML 模板，以及“把背景换成某色”修改已有作品；其余走阿飞引导性文本。模板为工程原创，未搬原站素材/课程正文。接入真实 DeepSeek 后，创作内容与工具调用由供应商模型决定，不再受这 7 个模板限制。
- 主进程只在启动运行环境或网关失败时进入错误态，不启动半成品 Hermes；渲染层显示「正在准备本机创作环境 / 解压 / 校验 / 激活」进度，完成后回到登录/工坊，底部显示「网关就绪」。
- 关于页显示桌面版本、Hermes 版本与 commit、模型、网关状态、实际运行环境安装目录；图片/视频/播客/配音按钮仍只是 UI 提示（未接第三方媒体生成）。

初次启动自动补全（实拍）：

![首次启动自动下载校验运行时](docs/screenshots/desktop-00-runtime-bootstrap.png)

### 1.2 测试边界说明

- 上游文件工具保护：macOS `os.tmpdir()` 为 `/var/folders/...` → realpath `/private/var/folders/...`，命中上游 `tools/file_tools.py` 的敏感前缀而拒绝写；正常 `userData` 在 `~/Library/Application Support/咔咔创客` 不受影响。**自动化临时用户数据因此固定在 `/tmp`**，不是绕过安全策略，未修改上游工具。
- 真实部分：运行时自动下载/校验/恢复、Hermes 进程与会话、OpenAI-compatible 请求、tool_calls 解析、工具注册执行、文件落盘、流式回复、停止/退出清理、UI 预览、云端同步/发布/撤回。
- 真实模型部分（管理员自行配置后）：云端用保存的供应商 Key 向 DeepSeek OpenAI-compatible 端点发起 HTTPS 请求，转发流式文本/tool_calls，Hermes 执行文件工具并按云端返回的 usage 记账。**自动化验收使用本地模拟上游，未用真实 DeepSeek Key 发过公网请求。**
- 仍为演示的部分：未配置 Key 或关闭 DeepSeek 时的 `kaka-local` 规则模型；其他 `kaka-code/vision/image/video/voice` 模态、媒体生成按钮；支付模拟回调；短信开发验证码；无真实微信小程序/音视频生成；App 更新只做离线版本检查。未把未接入能力伪装为已上线。

## 2. 快速开始

环境：macOS arm64（Apple Silicon）。打包运行**不需要本机预装 Python、pip、Hermes 或任何依赖**；首次启动会从镜像补全。只有维护云端 API/开发源码时需要 Node.js ≥ 22.5（本机 v22.17.1）与 npm。

```bash
cd "/Users/xiaoxiaoazhe/Documents/cc/ai魔法学院/replica"

# 1) 先启动本地云端 API + 咔咔运行时镜像 + 管理后台（127.0.0.1:8787），已启动则复用
npm start

# 2) 打开打包版（首次启动观察自动补全进度：默认 72.6 MiB 运行时，本机镜像通常数秒）
open "releases/mac-arm64/咔咔创客.app"
```

- 管理后台：<http://127.0.0.1:8787/admin> → 未登录时进入 `/login`。云端健康：`curl -s http://127.0.0.1:8787/api/health`。
- 运行时镜像：`curl -s http://127.0.0.1:8787/runtime/runtime-manifest.json`；归档同目录 `kaka-hermes-runtime-0.18.21-kaka.2.tar.gz`。**先 `npm start`**，否则全新机器没有可下载的镜像（已有完整缓存时仍可离线复用运行时）。
- 首次启动流程：进度卡真实显示检查 → 下载 → 校验 SHA-256 → 解压 → 自检 → 激活（`source=download`）→ 启动 Hermes 网关（约几秒）→ 登录页。此后启动走本机缓存（`source=cache`），约几秒就绪。
- 若下载失败/文件损坏且镜像不可达：显示「本机运行环境没有准备好」、原因和「重新检测并修复」；修复网络或启动 `npm start` 后点按钮会原地重新下载补全，无需重装 App、无需重启（实测）。错误态实拍：

![离线且运行时缺失时的可恢复错误页](docs/screenshots/desktop-12-runtime-repair-error.png)

- 停止云端：`npm stop`。重置演示数据并重启：`npm stop && npm run seed:reset && npm start`（同时清空 `cloud-api/data/cloud`；**会清掉后台保存的 DeepSeek 配置，慎用**）。只想更新代码不改数据：`npm stop && npm start`，启动时幂等迁移旧库。
- 桌面端开发：`cd desktop && npm start`（开发态直接用 `engine/.venv` 源码，不下载）；`KAKA_FORCE_BOOTSTRAP=1` 可在源码态演练补全。
- 安装位置：默认 `~/Library/Application Support/咔咔创客/runtime-env/`，含 `engine/`（上游源码+overlay+适配依赖）与 `runtime/python/`（CPython 3.12.13）。作品仍在 `~/Library/Application Support/咔咔创客/projects/`，升级/修复运行时不动作品。

### 2.1 本地演示账号（全部为自建 seed 数据）

| 身份 | 手机号 | 密码 | 说明 |
|---|---|---|---|
| **平台超级管理员（指定账号）** | `13287210621` | `ke123456` | 本地自建平台管理员，可登录后台；不是原站在线登录 |
| 平台管理员 | `13800000000` | `kaka123456` | 本地演示管理员 |
| 机构管理员（咔咔创客演示机构） | `13800000001` | `org123456` | 林晓，机构工作台 |
| 机构管理员（滨江少年创客中心） | `13800000010` | `org123456` | 第二家机构 |
| 老师 | `13800000002` | `teacher123` | 阿哲老师 |
| 学员 | `13800000003` | `student123` | 小满（桌面登录卡一键填充） |
| 学员 | `13800000004` | `student123` | 小星 |

> 干净种子：2 家机构、7 个账号、3 个套餐、4 门原创示例课程（共 7 课时）、2 个班级（1 活跃 + 1 归档）、2 个已发布社区示例作品（「星星收集小游戏」「会呼吸的小夜灯」）+ 1 个本地草稿、1 个黑客松待审提交；不导入原站真实课时目录或学员数据。

### 2.2 填入 DeepSeek API Key（管理员自行操作，本轮新增）

1. 打开 <http://127.0.0.1:8787/admin> 用 `13287210621 / ke123456` 登录，进入 **计费与用量 → 计费与模型**。
2. 在模型列表中直接点 `kaka-chat` 右侧 **编辑**。弹窗仍是原来的「编辑模型 · kaka-chat」：保留控制台标识 `kaka-chat` 与计费单价，在其中配置 DeepSeek 供应商、Base URL（默认 `https://api.deepseek.com`）、实际模型（默认 `deepseek-chat`）及 **DeepSeek API Key**。粘贴自己的 Key（保存后仅显示末四位，留空不改）；模型开关沿用 `kaka-chat` 原本的启用状态，保存配置后即同步生效，不需要去顶部另开开关。点 **保存配置**，再点 **测试已保存的连接**。
3. 完全退出后重新打开打包版，用学员 `13800000003 / student123` 登录；工作台输入框右下角模型按钮应只显示实际模型名 `deepseek-chat`（不再带 `Hermes` 或 `DeepSeek` 前缀），底部仍说明经咔咔云端网关调用并结算积分。若之前已打开会话或后台刚改配，重开桌面端或从网关/重启刷新。若未配置而处于允许回退的演示模式，按钮只显示 `kaka-local`。
4. Key 只在云端加密保存（AES-256-GCM；主密钥在数据目录 `.ai-secret.key` 或 `KAKA_AI_ENC_KEY`），管理端 GET 只返回末四位/是否已存。清除/停用/回退、换地址及常见错误见 [`docs/DeepSeek接入说明.md`](docs/DeepSeek接入说明.md)。

## 3. 功能与范围

| 模块 | 已实现 |
|---|---|
| 运行时自动补全（本轮新增） | 打包 App 不嵌 Python/Hermes；每次启动自动完整性检查；缺失/损坏/过期自动从自营镜像下载（流式进度/字节上限/SHA-256、多镜像回退、临时下载与 staging、解压后关键文件自检与 Python 导入自检、同文件系统 rename 激活、清理临时文件、保留旧缓存直到新包校验通过）、错误页与一键重试、退出/切换取消；干净模拟目录、仅缺一个关键文件、损坏+离线+镜像恢复均已真机实测。 |
| 桌面端（Electron 33 + React 18 + Vite） | 浅蓝紫三栏创意工坊（左侧品牌与最近创作、中间阿飞对话、右侧文件/云空间）、顶栏对话/预览/代码、源码编辑器（行号、⌘/Ctrl+S、脏标记/stale 提示）、`kaka://` 自定义协议 iframe 预览、流式内容与工具状态、停止任务、自动标题、文件/文件夹管理、云空间卡、素材中心、课程中心、黑客松真实接口、关于/版本/网关、本次启动进度卡与错误修复。**不做公开分享站、外链、海报二维码或原站链接。** |
| 本机 Hermes 引擎 | 自动补全后的真实上游 `hermes-agent 0.18.21` + overlay + 随运行时 CPython 3.12.13，经 WS JSON-RPC 运行；真实模式直连云端代理使用 DeepSeek，无 Key/回退模式用 `kaka-local`（7 模板与换色）；仅文件工具白名单，cwd 由主进程控制；运行中按模型状态重启并安全清理演示模型进程。 |
| 真实模型接入（本轮新增） | `kaka-chat`→DeepSeek；服务端 AES-256-GCM 加密保存 Key、掩码、连接测试、清除/停用/回退；OpenAI-compatible `/api/org/ai/hermes/v1` 流式文本与 tool_calls 转发、token usage→机构积分单次结算；`/api/org/ai/chat` 同步支持真实非流式；错误脱敏、余额预检、失败不扣分；桌面自动读取安全目录并显示真实模型/演示回退。 |
| 云端 API（Node 22 + Fastify 5 + SQLite WAL，约 41 表） | scrypt 认证 + HMAC token、四角色与机构隔离、机构/账号/班级、课程/课时/素材/提示词/示例、教师个人覆盖、作品草稿/云修订/发布分离、社区、真实 DeepSeek/演示双通道 AI 网关、积分计费/套餐幂等、充值模拟、CSV、培训、宣传物料、黑客松、站内信；只读 `/runtime/*` 自营运行时镜像。 |
| 管理后台（React 18 + Vite，`/admin`） | 机构端与平台端真实接口；模型页提供 DeepSeek Key/地址/实际模型/启用/回退/清除/测试连接与加密状态说明；48 条路由 Chrome 冒烟全部通过。 |
| 更新源 | `releases/runtime-mirror/`：`kaka-hermes-runtime-0.18.21-kaka.2.tar.gz`、`.sha256`、`runtime-manifest.json`；`releases/update.json`、`latest-mac.yml`、`engine-manifest.json`、`SHA256SUMS.txt`。App 本身仅离线检查更新，不自动替换 `.app`；自动下载只针对 Hermes 运行环境。 |
| 白标 | `white-label/profile.json`、`example.sprout.json`、`scripts/rebrand.mjs`（示例改名「星芽创客」到临时目录验证通过）。 |

## 4. 复刻工程目录

```text
replica/
├── desktop/                         # Electron 主进程 + preload + React 渲染层
│   ├── electron/main.cjs            # 窗口/项目/IPC/登录态 + initRuntimePipeline 启动顺序
│   ├── electron/runtime-bootstrap.cjs # 每次检查、自营镜像下载、SHA-256、解压自检、激活/重试
│   ├── electron/hermes-runtime.cjs  # 安装后 Python + 本地模型 + 上游 Hermes WS 网关/JSON-RPC
│   ├── electron/preload.cjs         # contextBridge 白名单 window.kaka
│   ├── src/App.jsx                  # 浅色壳体 + RuntimeSplash 自动补全进度/错误页
│   ├── src/pages/Workspace.jsx      # 对话/预览/代码 + 右侧文件树与云空间
│   ├── src/pages/{Community,Courses,Hackathon}.jsx
│   ├── src/styles.css + styles-v2.css
│   ├── scripts/pack.mjs             # 构建轻量 .app/zip + runtime tar + manifest + 更新源
│   ├── scripts/e2e-hermes.mjs       # 真实打包 App 主流程 26 项（含首启下载）
│   ├── scripts/e2e-runtime-recovery.mjs # 运行时补全/缓存/修复 14 项
│   └── test/                        # 旧 kaka_engine 兼容回归 4 项
├── engine/                          # 上游 fork 源码（未改核心）+ overlay + 开发用 .venv
│   ├── hermes_cli/web_server.py … tui_gateway/ … agent/ … tools/scaffolding
│   └── kaka/                        # brand, SOUL, 模板, legacy kaka_engine, hermes_local_model
├── cloud-api/                       # Fastify API + SQLite + seed + test + 静态 /runtime 托管
├── admin-web/                       # 管理后台源码与 dist
├── releases/                        # .app、zip、runtime-mirror、update.json、latest-mac.yml、SHA256SUMS
├── white-label/ + scripts/          # 白标配置与示例、启动/停止/验收脚本
└── docs/                            # 验收报告 md/html/pdf、screenshots、evidence 原始日志
```

## 5. 发布物与校验值（含 DeepSeek 接入的最终重打包，2026-12-29 实测）

| 产物 | 大小（字节） | SHA-256 |
|---|---|---|
| `releases/KakaMaker-1.0.0-mac-arm64.zip` | 97,805,095（93.3 MiB） | `1050555ce50b193c57c5155a4ddb7524197b7435e540637dcf98c9e8580d58b2` |
| `releases/runtime-mirror/kaka-hermes-runtime-0.18.21-kaka.2.tar.gz` | 76,172,852（72.6 MiB） | `65c0eff8cd25897b151e0d34b7ee02eddb56707ddfa1a67ec2906664018e0a5a` |
| `releases/runtime-mirror/runtime-manifest.json` | 2,694 | `80a27287881a8cec036422a354a40fc32a70467489f97fc5e05c411a89048a78` |
| `releases/update.json` | 1,674 | `aaad187d5d78d194a729c55085317b6c6078f0a14a5c86a80a9fcddd8ba94b92` |
| `releases/latest-mac.yml`（zip sha512 base64） | 1,508 | `uL/93Jvx5F9LGIChqiRyzYS9MdPbZs9bwO1VqHaRO5IVRgbVA/uptgAQe2p8RBDTlvNz1UYwFBz3Eq8gz8Ka6w==` |

- `SHA256SUMS.txt` 与 manifest/update 的归档摘要一致（在 `releases/` 内执行 `shasum -a 256 -c SHA256SUMS.txt` 全部 OK）；`latest-mac.yml.size=97805095` 与 zip 一致。**这些是含 DeepSeek 接入的本地新构建，尚未上传 GitHub；远端 Release `v1.0.0` 仍是上一版产物。**
- `releases/mac-arm64/咔咔创客.app`：约 233 MB（`du -sh`），`CFBundleIdentifier=cn.kakamaker.desktop`。`codesign --verify --deep --strict` → `valid on disk / satisfies its Designated Requirement`。**ad-hoc 签名、未公证**，仅本机/内部演示；首次从 Finder 启动若被 Gatekeeper 提示，需右键打开或在开发机允许。
- 包内 `Contents/Resources` **无 `engine`/`runtime`**，只有 `app.asar`（包含 `ws` 依赖）、`runtime-manifest.json`、`update.json` 和 Electron 资源。
- 运行时归档 76,172,852 B（比最初全随包缩小约 5 倍）；解压后为上游 Hermes 核心源（剔除非运行时 tests/apps/website/docs 等）、咔咔 overlay、适配后的 `.venv/lib/python3.12/site-packages`（剔除硬编码源路径的 editable finder）与 CPython 3.12.13，经 `PYTHONPATH` 自包含加载，不依赖开发机源码目录。
- 旧的顶层随包 `releases/kaka-hermes-engine-0.18.21-kaka.2.tar.gz*` 已删除，不再作为发布物；当前唯一运行时归档为 `releases/runtime-mirror/` 下的 `kaka-hermes-runtime-…`。
- `runtime-manifest.json` 的 `checks` 共 10 个关键文件：`hermes_cli/web_server.py`、`tui_gateway/server.py`、`kaka/{hermes_local_model,kaka_engine,extra_templates,templates}.py`、`kaka/home/SOUL.md`、`fastapi/__init__.py`、`uvicorn/__init__.py`、`runtime/python/bin/python3.12`；归档本身另有 SHA-256/字节数校验。

## 6. 自动化验收（全部为最终包真实执行结果，原始日志在 `docs/evidence/`）

| 命令 | 结果 | 覆盖 |
|---|---|---|
| `npm run test:cloud` | **19/19 PASS** | 原有密码/积分回归 + DeepSeek 加密、篡改拒绝、旧库迁移、启用/禁用/清除/回退、真实协议非流式/流式 tool_calls、完成记账唯一、余额预检、失败不计费、错误脱敏（`deepseek-cloud-unit.log`） |
| `npm run test:engine` | **4/4 PASS** | 旧 stdlib 兼容入口回归（非运行链路，`unit-engine.log`） |
| `npm run verify:cloud` | **79/79 PASS** | 四角色登录、权限、课程/社区/机构/平台只读契约（`deepseek-verify-cloud.log`） |
| `npm run test:api` | **44/44 PASS** | 临时实例业务写路径：幂等开通、广场审核、教师个人提示词覆盖、同步/发布/下架恢复、黑客松、广播；结束自清理（`deepseek-api-flows.log`） |
| `npm run smoke:admin` | **48/48 PASS** | 真实 Chrome 逐页 19 机构 + 29 平台路由，无 pageerror/console error/HTTP≥400（`deepseek-smoke-admin.log`，`docs/admin-smoke-report.json`） |
| `npm run test:desktop` | **26/26 PASS** | 默认**最终打包 `.app`**、全新 `/tmp` 用户数据与 72.6 MiB 自营镜像：自动下载安装 → Hermes ready → 贪吃蛇生成/自动命名/真实落盘 → canvas → 助手回复 → 改蓝背景工具调用 → 手工改码 → 同步 r1 → 发布 → 社区试玩 → 无分享入口 → 撤回/再发 → 课程/黑客松 → 0 错误（`deepseek-hermes-packaged.log`） |
| `npm run e2e:runtime` | **14/14 PASS** | 运行时专项（下方 A–D），真实打包 App 四次启动（`deepseek-runtime-recovery.log`） |
| `npm run e2e:deepseek` | **21/21 PASS** | 后台无独立顶部接入卡；在 `kaka-chat` 原编辑弹窗填测试 Key → 保存（含成功 toast）→ 测试连接（含成功 toast）；打包桌面自动切 DeepSeek 路由 → 模型按钮仅显示 `deepseek-chat` → 云端代理 → 本地模拟上游两轮流式 tool_calls → Hermes `write_file` → 磁盘/预览/回复 → usage/扣分/API Key 不泄露（`deepseek-e2e.log`） |
| `node desktop/scripts/pack.mjs` | **成功** | 运行时 tar + manifest + 轻量 `.app` + zip + 更新源 + codesign 校验（`deepseek-pack.log`） |

运行时专项 `e2e-runtime-recovery.mjs`（最终包实测）：

- **A 全新目录**（4 项+无错）：`history=downloading → extracting → verifying → ready(source=download)`；截图确实捕到真实进度；归档摘要等于 manifest；文件装到 `<userData>/runtime-env`；随后 `engine=hermes-agent, version=0.18.21, model=kaka-local, ready=true`。
- **B 二次启动 + 镜像离线**：`source=cache`、`installedAt` 与 marker mtime 不变（不重下/不重装）；即使 `KAKA_RUNTIME_MIRROR` 指向不可达地址，缓存仍启动 Hermes ready。
- **C 删除关键文件**：删 `engine/kaka/hermes_local_model.py` → 下次启动自动检测 → 重新下载安装（`installedAt` 更新）→ 文件恢复（13,164 B）→ Hermes ready。
- **D 损坏 + 镜像不可达 → 原地修复**：把关键文件改坏且镜像端口无服务 → `state=error`，显示「本机运行环境没有准备好」+ 原因 + 「重新检测并修复」，不启动半成品；随后在同一端口恢复咔咔静态镜像 → 点击重试（同一 App 进程，无需重启）→ 自动重新下载/修复 → 进入 ready 且回到登录页。错误消息单层清晰：`运行时下载失败：连接不上运行时镜像（fetch failed）`。

补充：开发版 `KAKA_E2E_TARGET=dev node desktop/scripts/e2e-hermes.mjs` 可测源码态 Hermes 链路；开发态直接用 `engine/.venv`，不经过首次下载。测试用账号登录只写 `login_logs`；任何业务写验收均使用临时 SQLite，交付前已 `seed:reset` 恢复干净种子（`seed-final.log`）。

## 7. 常见问题排查

- **一直停在「正在准备本机创作环境」/下载报错**：先在 `replica` 执行 `npm start`，检查 `curl -s http://127.0.0.1:8787/api/health` 与 `curl -s http://127.0.0.1:8787/runtime/runtime-manifest.json`；排查网络/端口占号后点「重新检测并修复」。查看安装目录 `~/Library/Application Support/咔咔创客/runtime-env/`。运行时下载失败不删除作品。
- **如何用外部咔咔镜像/内网离线源**：把 `releases/runtime-mirror/` 的文件原样放到支持 GET、Content-Length、流式响应的 HTTPS 静态源/CDN；`KAKA_RUNTIME_MIRROR=https://your-host/kaka-runtime`（多个逗号分隔）。云端 API 也可用 `KAKA_RUNTIME_DIR` 指向自定义目录继续托管 `/runtime/*`。发布正式 App 时建议把该地址写入签名的 manifest `mirrorBases` 或启动环境，而不是依赖 localhost。
- **登录显示「云端服务未连接」**：先 `npm start`，确认 `/api/health` 正常；桌面端可用 `KAKA_CLOUD_API` 指定其他云端地址。
- **网关报错/缓存坏了**：若启动检查发现文件缺失或损坏会自动重下；若是其他启动错误，退出重开或运行 `npm run e2e:runtime` 的同类步骤定位。确认 `codesign --verify --deep --strict releases/mac-arm64/咔咔创客.app`；打包版不再需要检查 `Resources/engine`（它已按设计不存在）。
- **提示「Refusing to write to sensitive system path」**：仅当把 `KAKA_USER_DATA` 放到 `/var/folders/...`（realpath `/private/var/...`）测试时由上游工具触发；生产 `~/Library/Application Support/咔咔创客` 或 `/tmp` 测试目录正常。
- **改代码/换背景后作品没变**：Hermes 写盘后 UI 自动刷新；若手改未保存会显示 stale 提醒，保存会覆盖磁盘版本。
- **版本更新**：App 内的更新检查只读 `Resources/update.json` 做离线提醒，不自动替换 `.app`；运行时版本由 `runtime-manifest.json` 驱动，新运行时会自动下载补全。

## 8. 安全边界

- Electron：`contextIsolation:true`、`nodeIntegration:false`、`sandbox:true`；token 仅主进程 + `safeStorage` 加密落盘（不可用不落明文）；渲染层不直接访问 Node/token。
- IPC 文件操作路径规范化与项目边界校验，禁写 `meta.json/chats.json`；`kaka://` 只读项目目录；社区 iframe `sandbox` 不含 `allow-same-origin`，不能读宿主。
- 运行时下载：只接受清单 `mirrorBases`/环境变量给出的 http(s) 地址；归档精确字节数 + SHA-256 必须与打包清单匹配；写私有的 per-run 下载目录与 staging，成功后 rename；所有临时失败清理。SHA-256 防止传输损坏/错误内容，信任锚是安装包内 manifest；正式对外分发应使用 Developer ID 签名+HTTPS，当前本地 ad-hoc/loopback 仅演示。
- `/runtime/*` 只允许单层普通文件名，拒绝 `/`、`..`、缺失（实测穿越 400、缺失 404），只读 GET，无目录列表。
- 上游 Hermes 仅启用 `file` 工具；模型通过受控请求生成工具调用；cwd=项目；退出/切换会清理 Hermes 与模型子进程；无终端/浏览器/外网工具。
- 主界面 CSP 的 `script-src 'unsafe-inline'` 仅服务社区/课程 sandbox iframe 的 `srcdoc` 自有模板；React 宿主仍转义，无任意 HTML 注入。
- 云端：scrypt、HMAC token 带 token_version、机构隔离、仅平台管理员写平台资源、快照 80 文件/8MB 单文件/24MB 总量、preSerialization 脱敏用户敏感字段。
- DeepSeek 凭据：API Key 仅经管理后台受保护接口写入；AES-256-GCM 加密存储，主密钥文件 600 权限且不入 Git；GET/测试响应/桌面配置/日志不返回 Key 或密文；上游错误中 Key 替换为 `[redacted]`。Hermes 使用云端代理与临时登录令牌（仅子进程 env、不写 Key），模型白名单仅 `kaka-chat`→已配置实际模型。当前云端走本机 HTTP 且私钥文件无 KMS/HSM，是本地单管理员部署模型；正式多租户上线应启用 HTTPS、密钥托管与轮换。
- 未做 git commit/push；未访问/搬运原站真实学员与课程正文。

## 9. 目前边界与下一步

1. **运行时托管**：当前镜像由本地云端 `127.0.0.1:8787/runtime` 提供（`releases/runtime-mirror/` 已是可发布的静态产物，外部 HTTPS 托管链路代码支持但本次未实际部署公网 CDN/域名/证书）。
2. **真实在线模型**：已接入可配置 **DeepSeek `kaka-chat` 文本/工具调用**。源码、种子、测试与文档不含任何真实 API Key；本机正式库中由用户本人填写的密钥、启用开关、实际模型与既有用量保持原样，开发未读取或输出。自动化验收只用一次性假 Key 与自建本地模拟上游；在线可用性由用户用正式库验证。其它模型/模态尚未接真实供应商；`kaka-local` 仅作显式回退演示。
3. **媒体生成/支付/短信/微信**：图像/视频/播客/配音只是占位；支付/短信/小程序等是开发演示，不应当作生产能力。
4. **正式分发**：需 Apple Developer ID 签名+公证、正式 HTTPS 运行时镜像与更新服务器、自动更新签名链、HTTPS API/对象存储等；当前是本地演示包。
5. 原站云端其余管理规则为按报告设计实现的演示版，未逐条比对线上行为。

更多验收明细、26 项 E2E 清单与未实现清单见 [`docs/验收报告.md`](docs/验收报告.md) / `.html` / `.pdf`；截图在 `docs/screenshots/`，原始日志在 `docs/evidence/`。
