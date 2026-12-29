# 咔咔创客 KAKA MAKER · 四角色 AI 教学与创作平台（Hermes Agent）

> 当前源码版本：桌面 **1.0.0** / Hermes Agent **0.18.21** / 运行时 **0.18.21-kaka.2** / Electron 锁定 **45.8.2**（Node.js ≥22.12）。
> 已按业务模块实现本轮开发路线；源码与合成验收不等同正式部署、签名发行或真实外部服务启用。

**[当前开发与验收状态：31项功能、统一复验及上线清单](docs/当前开发与验收状态.md)**
> 打包版实际运行上游 Hermes，安装包不内置 Python/Hermes；每次启动检查并从自营镜像补全运行时。

运维文档：[云端备份、恢复与升级验收](docs/云端备份恢复与升级验收.md)（维护前停写、私有备份、独立恢复和验收；不自动切换正式服务）。
- [生产部署与运行监控](docs/生产部署与运行监控.md)：只读预检、HTTPS 反向代理示例及平台就绪监控。
- [Windows x64 构建准备与发布验收](docs/Windows构建与发布验收.md)：未签名开发构建、平台独立运行时及手动源码检查；正式签名与实际 Windows 分发尚待验收。
- [签名更新检查与代码签名](docs/签名更新检查与代码签名.md)：可信更新源、离线签名及下载文件本机核验。
- [白标构建与品牌隔离](docs/白标构建与品牌隔离.md)：独立源码/配置、应用身份、运行时与签名更新边界；真实部署和校区开通待单独验收。

## 0. 原有四模型实际协议与独立绑定

管理员在后台 **计费与用量 → 计费与模型**，直接点击下列任意一行右侧的 **编辑**：

| 原有模型行 | 独立供应商、实际上游模型（同供应商共享连接） | 实际调用协议 | 默认积分 |
|---|---|---|---|
| `kaka-chat` | 可独立选择 DeepSeek 或豆包；独立选实际上游模型；同供应商共享 Key 和地址 | Hermes 对话、流式输出、工具调用、写盘；DeepSeek 保留思考与五档强度 | 输入 1 / 千 tokens，输出 2 / 千 tokens |
| `kaka-image` | 直接绑定豆包图片模型（目录中实际返回的 Seedream 等图片候选） | 调用真实的图片生成接口，下载、校验并保存图片素材 | 默认 8 / 次 |
| `kaka-video` | 直接绑定豆包视频模型（目录中实际返回的 Seedance 等视频候选） | 提交真实异步视频任务、查询终态、保存视频并嵌入预览 | 默认 50 / 次 |
| `kaka-voice` | 直接绑定豆包音频模型（目录中实际返回的文生音频/TTS 候选） | 调用兼容的 Ark 同步文生音频接口，保存音频并嵌入播放 | 默认 4 / 次 |

不再把三个媒体模型当作 `kaka-chat` 的附属映射或灰色占位。填写所选供应商的 Key 后，后台读取该供应商的 `/models`，**只把与当前行能力匹配的真实候选放进本行下拉框**；例如编辑 `kaka-image` 时选中的是 Seedream 图片模型，`kaka-video` 是 Seedance 视频模型，`kaka-voice` 是目录中识别出的音频模型。首次用同一豆包 Key 保存任一媒体行时，服务端会把其他尚未配置的豆包媒体行补成各自对应的真实模型，**不覆盖已有选择，也不会把原本使用 DeepSeek 的 `kaka-chat` 改成豆包**。四行分别启用、分别计费。同一供应商的 Key/Base URL 是共享连接，影响其他实际绑定时须明确确认，不能误认为每行都有互不关联的 Key。

> **实际接入边界**：原四模型阶段用隔离库、一次性假 Key 和本地兼容协议模拟上游，在当时的打包 App 上完成端到端验收；该历史包不是本轮最终发行物。没有使用真实豆包/DeepSeek Key 做公网生成或产生官方费用；真实模型是否可调，还取决于你的账号已开通该模型、可用区、访问权限和额度。后续已增加独立真实协议的 `kaka-code`、`kaka-vision` 和 `kaka-asr`，这些通道默认未配置/停用，需管理员实际配置，并另行验证官方账户能力及计费；`kaka-local` 仍是明确的本地演示，不是实际大模型。

![管理端四个原有模型行直接绑定真实模型](docs/screenshots/admin-28-four-models-doubao.png)

## 1. 原有四模型实际运行链路

### 1.1 本机 Hermes 运行时

```text
点击 咔咔创客.app
 └─ Electron 主进程 initRuntimePipeline()
    ├─ RuntimeBootstrap.ensure()：检查 userData/runtime-env 的版本、关键文件/权限/摘要
    │   ├─ 完整：cache 直接复用
    │   └─ 首次/缺失/损坏：从 /runtime 下载 tar → 流式 SHA-256/字节数 → staging 解压自检 → 原子 rename
    └─ HermesRuntime：CPython 3.12.13 启动上游 hermes-agent 0.18.21 的 tui_gateway / WebSocket JSON-RPC
        ├─ 真实对话模式：config.yaml 指向咔咔云端 OpenAI-compatible 代理
        └─ 无 Key/关闭真实调用/允许回退：kaka-local 本地规则模型（不是大模型）
```

Hermes 上游基线为 `73ebbb3ff1c1ec22ca1d8951a09d2d93c092b541`；只启用 `file` 工具白名单。运行时的来源、下载校验与故障恢复见第 6 节和 `docs/evidence/`。

### 1.2 四类真实媒体链路

```text
管理后台按行配置真实模型与 Key
        │ AES-256-GCM 加密存于云端；Key 不下发桌面
学员在作品里点击 生成图片 / 生成视频 / 生成播客 / 生成配音
        │ 桌面 IPC → 登录机构令牌 → 云端按 kaka-image / kaka-video / kaka-voice 取各行配置
        ▼
图片：POST {base_url}/images/generations，校验返回或下载的真实图片字节，保存到作品 assets/
视频：POST {base_url}/contents/generations/tasks → 后台自动 GET …/tasks/{id} 至终态 → 下载成片保存到 assets/
音频：POST {base_url}/contents/generations（Ark 同步音频生成）→ 校验音频字节，保存到 assets/
        ▼
桌面通过项目内受限 kaka:// 协议读取并经 CSP 允许的图片/音频/视频预览；云端按对应行成功生成次数记积分
```

- 媒体接口实现位于 `cloud-api/src/ai-media.js`，属于云端调用，不依赖 Hermes 的工具循环。桌面只拿结果文件，不接触供应商 Key。
- 图片和音频会按真实魔数识别 MIME，拒绝文本、HTML、损坏或不匹配的响应；不把错误页当图片。图片支持 `b64_json` 或允许下载的 HTTPS `url`，带超时/字节上限。
- 视频异步任务先按该行价格预扣积分并记录本机持久任务；云端轮询至 `succeeded` 后下载成片，失败/取消/过期按退款规则退回预扣积分，最终成片或失败结果均通过状态查询交给桌面。一次任务只结算一次。
- 每次成功生成使用控制台该模型的 `price_per_call`，记录 `usage_records` 与积分台账；未配置/停用/供应商错误/响应不可用时不会伪装成功。
- 生成后弹出结果卡，显示真实供应商、实际模型、保存路径、本次积分与余额。历史四模型打包版用本地模拟上游验证过图片、视频、播客、配音的实际预览，不等同本轮新包实测。
- 支持的上游协议是 Ark OpenAI-compatible `/api/v3` 下的上述媒体端点和返回结构；不同模型的参数、时长、输出格式、排队时间和账号权限以上游为准。DeepSeek 没有这三类生成接口，因此当前媒体行的供应商选项只提供豆包，服务端也拒绝把 DeepSeek 绑定到媒体模态。

### 1.3 真实对话链路

`kaka-chat` 可为 DeepSeek 或豆包。Hermes 通过本机网关把请求交给云端 `/api/org/ai/hermes/v1/chat/completions`，云端匹配 `kaka-chat` 当前实际供应商并只转发到该供应商的 `{base_url}/chat/completions`。工具 schema/调用、工具结果续轮、文本流和 usage/机构积分均由实际链路完成。

- DeepSeek 支持模型保留 `thinking`、`reasoning_effort` 五档与工具续轮回传 `reasoning_content`。
- 豆包/普通对话模型剥离 DeepSeek 专用思考字段，不继承高预算；客户端模型菜单只显示实际模型名，不展示伪思考档位。
- 两类 Key 各自独立保存，供应商之间不挪用地址或凭据。豆包按用量计费，不会标成 DeepSeek。

## 2. 管理员配置真实模型

1. 仅在隔离开发环境执行 `NODE_ENV=development npm start` 启动本机云端 API、管理后台和自营运行时镜像；打开 <http://127.0.0.1:8787/admin>，用自己的授权开发平台管理员账号登录。正式环境按[生产部署与运行监控](docs/生产部署与运行监控.md)操作。
2. 进入 **计费与用量 → 计费与模型**。点击你要修改的那一行的 **编辑**：`kaka-chat`、`kaka-image`、`kaka-video`、`kaka-voice` 都有各自独立的配置弹窗。
3. 在弹窗选择供应商与结算币种。DeepSeek 默认地址 `https://api.deepseek.com`，豆包默认地址 `https://ark.cn-beijing.volces.com/api/v3`。可填写自己的兼容网关地址。
4. 填当前供应商的 API Key。Key 留空可沿用该供应商已存 Key；输入新 Key 自动读取兼容的 `{base_url}/models`，也可点击「识别并填入模型」。**只显示当前行能力对应的真实候选**，保存前可调整本行的实际上游模型。发现过程不会把未保存的新 Key 写入数据库或回显。
5. 核对「积分计费单价」、**启用本行**以及是否设为该能力默认模型，然后点击 **保存配置**。首次保存豆包媒体行时，尚缺的同厂媒体映射会按本次识别目录补齐；已有选择不会被覆盖。
6. 用「测试已保存的连接」验证当前供应商目录；用生成按钮实际创建作品验证模型权限/额度。修改后请完全退出再重新打开桌面 App，让客户端重新获取模型目录；后端改动需重启云端服务。

> 历史四模型开发阶段没有替用户填写豆包 Key，也没有清空用户先前配置的 DeepSeek 与已有用量；本轮开发同样不操作真实数据库。三个媒体行在未配置时显示「豆包 · 待配置真实模型」，需要管理员用自己的真实豆包 Key 配置并启用；不会把 `mock://kaka-demo` 当真实模型，也不会用 DeepSeek Key 调用豆包。

## 3. 架构与目录

```text
replica/
├── cloud-api/
│   ├── src/ai-provider.js       # 两供应商加密凭据、目录发现、模型分类、真实模型绑定
│   ├── src/ai-media.js          # 图片生成、视频异步任务/轮询/退款、音频生成及结果校验
│   ├── src/routes/ai.js         # 对话代理、媒体生成、任务查询、用量/积分
│   ├── src/routes/admin.js      # 管理端模型/供应商/发现/连接测试
│   ├── src/schema.sql + seed.js # 模型、供应商、任务、用量台账与演示数据
│   ├── test/                    # 云端单元与隔离协议测试
│   └── data/cloud/              # 本机私有云文件；数据库/密钥须单独私有保护，不入 Git
├── admin-web/src/pages/PlatformFinance.jsx # 四个原有模型各自编辑、发现、测试、启停
├── desktop/
│   ├── electron/main.cjs / preload.cjs   # 媒体 IPC、受限 kaka://、结果回调
│   ├── electron/media-assets.cjs         # 按任务保存/校验真实图片、视频、音频与清理
│   ├── electron/hermes-runtime.cjs       # Hermes 配置与供应商泛化
│   ├── src/pages/Workspace.jsx            # 四个生成入口、真实结果卡及预览
│   ├── scripts/e2e-{hermes,doubao,deepseek,runtime-recovery}.mjs
│   ├── scripts/pack.mjs                  # .app、zip、runtime-mirror、更新描述
│   └── test/                              # 桌面、运行时与媒体单测
├── releases/                             # 本机发行输出（旧包不等于本轮新发行）、运行时、摘要
└── docs/                                 # 验收报告、接入说明、截图、原始日志
```

## 4. 历史发布物与校验值（原四模型阶段，不适用于本次源码）

以下是旧包的历史记录，未声称当前路线已生成或正式分发新包。

| 文件（`releases/` 下） | 大小（字节） | SHA-256 |
|---|---:|---|
| `KakaMaker-1.0.0-mac-arm64.zip` | 97,829,470 | `a33d88523833965e8f13b21e73f0fcad137297205c657f80f39e764eac256448` |
| `runtime-mirror/kaka-hermes-runtime-0.18.21-kaka.2.tar.gz` | 76,172,198 | `e03eebfe3bdc6e269e07bee4e4a53550d1a987838afc6cda18b26aca2598bf81` |
| `runtime-mirror/runtime-manifest.json` | — | `18bec2147125745167a630d36d3f458fa61e5dfc766deead18ca4a98d1f59798` |
| `update.json` | — | `3542590151a8e584c1f27e5011c99b9ab0815b07e4e25cc407851181364450e6` |
| `latest-mac.yml` | — | `c02785607bf9d328d33b164d02a92d40fc8cc42be0943d442272da107ec6f43d` |
| `engine-manifest.json` | — | `6cb45a69135adad10320ea443aac3707fc900cd0255723b26379b410071ffcf2` |

- zip 的 SHA-512（base64）：`Yd5m1CQgqdmy8dRpBUnhQTit8jNnr4CDn8AdRWDCw4dSAbvABaZsNjTHD/9sFYggE6soLfJKiQ+Ly7SWWzmjJw==`，`latest-mac.yml.size=97829470` 一致。
- `shasum -a 256 -c SHA256SUMS.txt` 校验通过；`codesign --verify --deep --strict releases/mac-arm64/咔咔创客.app` 通过（ad-hoc，本地演示，未公证）。
- 包内是轻量 Electron App；Hermes 运行时由自营镜像补全校验。当时记录的 zip 仅为历史本机开发构建，不代表本轮源码已打包、签名或发布。

## 5. 历史四模型打包验收（既有证据在 `docs/evidence/`）

以下旧测试数量不是本轮最终统计；当前源码已复验：云端 303/303、管理端 104/104、桌面 196/196、Electron 45 原生 14/14、小程序 9/9、启动器与白标 20/20；新锁白标双端及原生 3/3。详细边界与提交后课堂复验见[验收总览](docs/当前开发与验收状态.md)。

| 命令/测试 | 结果 | 关键覆盖 |
|---|---|---|
| `npm run e2e:doubao` | **37/37 PASS** | 四个原名模型各有独立编辑/发现/保存；图片行只选图片候选，首次保存补齐同厂媒体、不动 DeepSeek chat；重开复用已存 Key；三媒体真实绑定后，真正调用豆包聊天、图片 `/images/generations`、视频异步任务提交/轮询、音频 `/contents/generations`；落盘校验/魔数/失败与预扣退款；积分分别计；实际预览图片/视频/音频；无假 SVG、无 Key 泄露。 |
| `npm run e2e:deepseek` | **33/33 PASS** | 原 DeepSeek `kaka-chat` 单独编辑、无 Key 不误报启用；自动发现 `deepseek-flash`；打包 App 真实名称到上游、DeepSeek 五档思考协议、工具续轮、写盘/Python 运行/删除、计费与脱敏。 |
| `npm run test:cloud` | **36/36 PASS** | 两供应商凭据/发现/脱敏、聊天工具与计费、媒体两类同步生成及异步视频、失败退款、终态幂等、魔数校验。 |
| `node --test desktop/test/*.test.mjs` | **13/13 PASS** | Hermes 配置、DeepSeek 思考/预算、豆包非思考、持久任务/媒体保存/大小与字节校验。 |
| `npm run test:desktop` | **26/26 PASS** | 最终打包 App：运行时补全→Hermes 就绪→真实写入/预览/社区/课程/黑客松，0 renderer 错误。 |
| `npm run e2e:runtime` | **14/14 PASS** | 打包 App 首次下载/校验、缓存复用、关键文件损坏重下、镜像离线错误页与原地修复。 |
| `npm run test:api` | **44/44 PASS** | 隔离实例业务写路径：机构/课程/社区/发布/积分等回归。 |
| `npm run smoke:admin` | **48/48 PASS** | 真实 Chrome 管理端路由冒烟，无 console/page error。 |

证据日志：`docs/evidence/fourmodels-*.log`（其中 doubao37、deepseek33、cloud36、desktop-unit13、desktop26、runtime14、api44、smoke48）；截图：`docs/screenshots/admin-26..28`、`desktop-26..29`。**模拟上游只验证协议、落盘、界面、计费与失败恢复，不代表真实公网账号已产生图片/视频/音频。**

## 6. 运行时恢复与排错

- **运行时下载**：`RuntimeBootstrap.ensure()` 检查版本/关键文件/摘要/权限；不完整则从 `/runtime` 下载 tar，边下边算 SHA-256、校验字节数、私有 staging 解压、Python 自检、同文件系统 rename 激活；失败不删除作品。
- **排错**：确认这是本机开发环境且端口空闲后 `NODE_ENV=development npm start`，检查 `curl http://127.0.0.1:8787/api/health`；运行时镜像在 `http://127.0.0.1:8787/runtime/runtime-manifest.json`。开发模式可用 `KAKA_RUNTIME_MIRROR` 指向同一结构的静态镜像。
- **模型发现为空/连接失败**：核对供应商、Base URL、Key、模型权限与余额。只显示上游真实 `/models` 返回；若账号要求用 `ep-...` 接入点，可在本行上游模型下拉/兼容输入中使用实际可用标识，并由真实调用确认。不要把真实 Key 贴到日志。
- **生成失败**：图片/视频/音频分别检查该行是否启用、真实模型是否与能力匹配、定价和机构余额。视频任务异步处理中可关闭卡片，后台继续查询；失败/超时会按规则退回预扣积分。媒体任务状态存于云端数据目录，不把浏览器关闭当作取消。
- **预览失败**：仅允许项目 `assets/` 内真实生成且满足类型/大小校验的文件经 `kaka://` 读取；CSP 只放行项目源和 data/blob 媒体，不开放任意文件或网络源。

## 7. 安全与能力边界

- 根目录 `npm start` 是**本机开发启动器**，只允许未设置 NODE_ENV 或 `development`（建议显式设置后启动），拒绝生产及其他模式；服务只监听回环地址，强制开发模式和明确合成演示账号开关，正式支付、退款与短信禁用，不会在启动日志打印手机号或密码。若端口被占用直接拒绝，不向旧监听者查询健康状态、复用或发送停止信号。 直接启动云端（`npm --prefix cloud-api start`、`npm --prefix cloud-api run dev` 或在 cloud-api 下运行 `node src/server.js`）则必须预先明确设置 `NODE_ENV=development|test|production` 中的一种；缺省或其他值在打开数据库之前被拒绝。直接开发/测试只使用隔离临时数据，生产使用受控部署环境。
- 默认 `cloud-api/data` 保留既有本机开发使用方式；自定义 `KAKA_DATA_DIR` 必须是物理绝对路径下的新目录或当前账号独占的空目录（POSIX 0700，父目录必须已存在，例如先用 `mktemp -d` 并经 `pwd -P` 获得物理路径）。后续重用只能由原启动器建立的开发身份标记授权；不要手工创建或拷贝标记来打开已存在的生产/恢复数据。可选 `KAKA_DB` 必须是该数据目录直属的普通 SQLite 文件；默认 `kaka.sqlite`。路径、数据库及其 sidecar、云端文件或运行日志中的链接、异常别名与类型均会阻止启动。此策略防止误用，不替代操作系统访问隔离；不要把生产凭据注入开发环境。
- **禁止在正式或恢复数据上执行重置**。底层 `seed.js --force`（例如 `NODE_ENV=development KAKA_DATA_DIR="<已核验的临时合成库绝对目录>" KAKA_DB="<该目录下的临时 SQLite 文件绝对路径>" npm run seed:reset` 或 `NODE_ENV=test` 下同样须显式指定临时 `KAKA_DATA_DIR` 和 `KAKA_DB` 才可执行 `npm --prefix cloud-api run seed`）是破坏性开发操作，仅可在明确指定且核验的专用临时合成数据目录中执行；生产 CLI 会拒绝。正式部署不使用演示账号或固定密码，也不通过 seed 实现升级。
- 已移除本次可见源码、启动输出及指定历史证据中的旧特殊登录凭据。历史 Git 提交、旧制品与本机旧日志并未被追溯改写；如果真实账号曾复用历史的固定演示密码，请管理员立即通过受控流程人工轮换密码、撤销相关会话，审核访问记录，并按保留政策保护/清理旧日志。没有自动修改真实用户或数据库。


- 管理端 API 的供应商/模型绑定受平台管理员认证保护；Key 用 AES-256-GCM 独立加密，返回只给末四位/掩码；测试/发现响应不含明文或密文。未保存的新 Key 只用于该次发现请求，不落库、不回显；空 Key 复用仅限同供应商同地址已有凭据。
- 桌面只持登录机构令牌，不拿供应商 Key。媒体下载有域名/协议、大小、超时和魔数校验；工具唯一可写工作区由主进程控制。上游 Hermes 仅 `file` 工具，没有终端/浏览器/外网工具。
- `kaka-code`、`kaka-vision` 与 `kaka-asr` 已支持独立实际协议和权限/计费配置，默认未配置，实际外部效果仍待授权核验；`kaka-local` 是显式回退演示。微信支付/退款、短信已有真实协议及安全配置路径，但真实商户、短信账户及外部服务未实测；演示模式禁止用于生产。家长提醒是站内功能，微信订阅消息未接通。签名更新支持可信元数据验签及手工核对文件，不代表 OS 代码签名或全自动安装。
- Electron 33.4.11 的旧依赖已结束支持，当前源码锁升级为 Electron 45.8.2（Node.js ≥22.12）；早期 macOS 升级候选已核验官方完整二进制摘要并完成实际桌面 E2E，当前源码原生测试 14/14 通过，正式发布须独立验收。正式分发仍需当时受支持版本、实际 Windows 构建/安装、Authenticode 或 Developer ID 公证、HTTPS 镜像/API、密钥托管与轮换以及授权的生产部署。

更细的步骤、协议与验收对照见 [`docs/豆包接入说明.md`](docs/豆包接入说明.md) 和 [`docs/验收报告.pdf`](docs/验收报告.pdf)。
