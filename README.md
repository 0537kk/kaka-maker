# 咔咔创客 · KAKA MAKER

**面向教育机构、教师和学生的 AI 教学与创意创作平台。**

咔咔创客是一个独立开发的 AI 教育应用，以 [Hermes Agent](https://github.com/NousResearch/hermes-agent) 为智能体运行底座，针对创意编程、人工智能素养教学和校区教学管理进行二次开发。项目将本机 AI 创作工作台、课堂教学、作品管理、机构权限与模型服务整合在一起，让学生把想法转化为可运行的作品，让教师组织课堂，让机构统一管理教学资源和 AI 使用成本。

[功能与验收状态](docs/当前开发与验收状态.md) · [历史 macOS 验收包（旧版）](https://github.com/0537kk/kaka-maker/releases/tag/v1.0.0-local.20261230) · [模型接入指南](docs/真实模型验收.md)

## 核心功能

| 模块 | 能力 |
| --- | --- |
| AI 创作工作台 | Hermes Agent 对话、工具调用、代码编辑与运行、网页预览、作品文件管理、检查点恢复、对话归档 |
| AI 多模态 | 对话、编程、图片生成与理解、视频、配音、主动本机录音及 WAV/MP3 转写；成人经确认参考图生图/生视频 |
| 教师工作台 | 班级与课程浏览、排课/调课/考勤/补课、备课、签到、课堂 AI 额度、作业与点评 |
| 学生学习 | 加入课堂、课程与提示词、受限 Python 教学环境、课堂关联创作、作业提交和学习记录 |
| 作品与内容 | 本机作品、云端版本精确恢复、便携作品导入导出、授权素材库、审核后分享、机构作品社区及黑客松 |
| 教学资源 | 私有课程附件（PPT/PDF/图片/视频）、教学提示词、PDF/DOCX/TXT 知识导入与页段引用、可选真实语义检索、受控教学工具 |
| 机构管理 | 多机构隔离、四角色权限、席位/合同/账号独立到期、套餐续期、批量导入分班、独立课时台账及 CSV/XLSX 经营报表 |
| 学生安全与隐私 | 机构管理分项使用权限、学生文本与逐媒体审核、安全反馈、本人隐私数据导出及受控清理 |
| 运营与运维 | 积分与课消账本、支付/退款及短信协议验收、发票/合同登记、受控维护与备份轮换、分发校验和可信更新检查 |

### 四角色协作

| 角色 | 职责 |
| --- | --- |
| 平台总管理员 | 管理机构、平台课程、模型、计费、内容审核、安全配置与运行状态 |
| 机构管理员 | 管理本机构的教师、学员、班级、课程、作品审核、教学授权及运营记录 |
| 教师 | 组织本人任教班级的课堂、备课、下发作业、查看提交与学习情况 |
| 学生 | 参加课堂、使用授权的 AI 能力、创作作品、提交作业并查看自己的学习记录 |

本产品仅保留上述四类角色。学生外部 AI、媒体及公开分享权限由机构管理员按明确用途管理，保留必要的内容和隐私保护。

## 技术架构

```mermaid
flowchart TD
    S[学生 / 教师] --> D[Electron 桌面创作端]
    A[平台 / 机构管理员] --> W[React Web 管理端]
    D --> H[本机 Hermes Agent 运行时]
    D --> B
    W --> B
    H -->|受控模型网关| B
    B --> DB[(SQLite 数据库)]
    B --> F[私有文件与作品版本]
    B -->|按配置和授权调用| M[AI 模型服务]
```

| 层级 | 技术与职责 |
| --- | --- |
| 智能体底座 | Hermes Agent 0.18.21、Python 3.12、WebSocket JSON-RPC、教育场景适配 |
| 桌面应用 | Electron 45.8.2、React 18、Vite，受控 IPC、本机作品目录和运行时管理 |
| 服务端 | Node.js 22、Fastify 5、SQLite，统一身份认证、权限、业务接口和模型代理 |
| 管理端 | React 18、Vite，面向平台与机构的教学、内容及运营工作台 |

桌面端按照服务端、机构及登录账号隔离本机作品。真实模型供应商凭据由服务端加密保管，不下发桌面端。Hermes 运行时使用受控工具白名单，打包版首次启动通过本机运行时镜像下载并校验 Python 与 Hermes 运行环境。

## AI 模型能力

平台管理员在 `/admin/billing` 依次配置「供应商管理」「模型管理」「积分计费」。默认打开的模型列表只显示以下七项。

| 能力 | 模型标识 | 计费依据 |
| --- | --- | --- |
| 对话 | `kaka-chat` | 输入、输出分别按千 Token 计价，含编程、工具调用和可选的图片输入 |
| 生成图片 | `kaka-image` | 每次生成 |
| 生成视频 | `kaka-video` | 每次任务，失败或过期按原流程退回预扣积分 |
| 生成播客 | `kaka-podcast` | 每期音频节目 |
| 生成配音 | `kaka-voice` | 每次语音合成 |
| 语音听写 | `kaka-asr` | 按录音时长，转写文字可追加至草稿 |
| 语音对话 | `kaka-realtime` | 按每轮输入录音时长，模型直接返回语音和文字 |

供应商凭据仅存放在服务端，具体能力取决于所选模型、机构套餐和账号权限。桌面端保留 `kaka-local` 供本机离线演示。历史编程、看图模型及原用量账单保留。接入协议、学生审核和验收步骤见[模型接入与验收](docs/真实模型验收.md)。

## 本地运行

### 环境要求

- Node.js 22 LTS（至少 22.17.0）及 npm。
- 源码运行 Hermes Agent 或生成运行时归档需要 Python 3.12 与 `uv`。
- 当前 macOS Apple Silicon（arm64）桌面包已完成本地实机验收；Windows x64 已提供独立构建准备流程，尚需实机与签名验收。

### 从源码启动

在有权限访问本仓库的独立开发工作区执行：

```bash
git clone https://github.com/0537kk/kaka-maker.git
cd kaka-maker

npm --prefix cloud-api ci
npm --prefix admin-web ci
npm --prefix desktop ci

npm run build:admin
npm run build:desktop

# 本机开发服务，默认监听 127.0.0.1:8787
NODE_ENV=development npm start
```

管理后台：<http://127.0.0.1:8787/admin/>。

源码模式下的桌面运行环境与应用启动：

```bash
(cd engine && uv sync --locked --no-dev --python 3.12)
npm --prefix desktop start
```

也可使用 `npm --prefix desktop run dev` 启动桌面前端开发模式。开发启动器默认关闭正式短信、支付、退款渠道；全新开发数据库可初始化合成演示数据。若已有服务在运行，应先确认当前进程和数据目录，不重复启动或重置数据。已有数据库升级须先停写、备份并验证恢复副本，详见[备份与恢复指南](docs/云端备份恢复与升级验收.md)。

### Docker 单机部署（机构服务端）

服务端和管理后台支持 [Docker Compose 部署配置](docs/Docker部署指南.md)：私有 SQLite 持久卷、HTTPS 反向代理、独立首次管理员初始化、运行时镜像与离线备份。Docker 不替代学生/教师桌面 App 或本机 Hermes 运行环境。

### 使用打包版

在 [咔咔创客 1.3 发布页](https://github.com/0537kk/kaka-maker/releases/tag/v1.3.0) 下载适用于 Apple 芯片 Mac 的 `KakaMaker-1.3.0-mac-arm64.zip`。应用采用临时签名，未经 Apple 公证。

1. 服务端使用 `v1.3.0` 的源码。将同一发布页中的运行时归档（`.tar.gz`）、对应的 `.tar.gz.sha256` 和 `runtime-manifest.json` 按原文件名放入 `releases/runtime-mirror/`。不要解压运行时归档。
2. 按上方说明启动本机 API，默认地址为 `http://127.0.0.1:8787`。
3. 解压应用 ZIP，打开「咔咔创客」。应用会在首次启动时下载并校验运行环境，后续可复用缓存或在损坏时修复。

如需从源码构建 macOS App，准备匹配锁文件的 Electron、Python 3.12 运行环境及依赖后，在隔离构建目录中执行：

```bash
KAKA_RELEASE_OUTPUT=/private/tmp/kaka-institution-acceptance npm run pack:desktop
```

输出包括 `.app`、安装 ZIP、运行时归档与 SHA-256 校验清单。新构建的运行时归档文件名绑定完整 SHA-256 和平台架构；同一引擎版本重新打包也不会覆盖旧归档。交付前先将新归档和对应校验文件发布到镜像并验证，再分发配套 App，保留旧版本归档供已有 App 修复；切勿只用新归档覆盖旧同名文件。当前本地包采用 ad-hoc 签名，不是已公证的正式发行版。

## 机构交付准备（P0 / P1）

- 模型、短信、支付的真实外部验收不由模拟测试代替；默认关闭未配置渠道。供应商账单与平台积分、教务课时独立。
- 正式机构使用可信 HTTPS、单独的机构连接配置和私有数据目录；参考[生产部署与运行监控](docs/生产部署与运行监控.md)、[本地运维维护与备份轮换](docs/本地运维维护与备份轮换.md)。
- [教务排课与课时账本](docs/教务排课与课时账本接口.md)、[知识文件导入与语义检索](docs/知识文件导入与语义检索.md)、[商业通道核验](docs/商业通道核验.md)均已具备源码和隔离验证。
- Mac 测试构建为 ad-hoc 签名，正式发行仍需 Developer ID、公证及 Windows 真机/正式签名；勿使用旧版 release 去覆盖当前服务或生产数据库。

## 项目结构

```text
kaka-maker/
├── engine/          # Hermes Agent 上游源码及 kaka/ 教育场景适配
├── desktop/         # Electron 桌面端、React 创作工作台、Hermes 运行时管理
├── cloud-api/       # Fastify API、SQLite、AI 模型网关与业务模块
├── admin-web/       # 平台与机构 Web 管理端
├── white-label/     # 独立品牌构建配置
├── deploy/          # 服务部署和运行配置示例
├── scripts/         # 开发启动、备份与验收辅助脚本、品牌生成器
├── releases/        # 发布清单与本机生成的安装包、运行时镜像
└── docs/            # 技术、功能与运维文档
```

## 开发与验收

统一使用隔离环境、合成账号及模拟供应商验证，不使用真实学生数据或外部付费账号作为测试夹具。

```bash
npm --prefix cloud-api test
node --test admin-web/test/*.test.js
npm --prefix desktop test
node --test scripts/test/*.test.mjs
node scripts/classroom-release-rehearsal.mjs
```

当前版本的独立测试与真实 Mac 包验收结果见[功能与验收状态](docs/当前开发与验收状态.md)。真实 AI 服务、短信及商户支付/退款需要另行配置并验证；正式部署、Windows 实机及操作系统正式签名属于独立验收事项。

### 安全与隐私

- 服务端实行机构隔离与角色权限控制，桌面工作区按账号隔离。
- 未成年人外部 AI、媒体上传及公开分享采用独立授权；公开作品需审核。
- 受控教学工具及受限 Python 环境与完整系统执行权限相区别；文本风险拦截不等同于全面模型输出审核。
- 本地数据库、账号、备份、密钥、学生作品及私有运行文件不得提交 Git。
- 不在实际业务数据上运行演示初始化或清库操作；真实支付、退款和短信须经过专门配置与授权。

## 文档

| 领域 | 参考 |
| --- | --- |
| 功能与验收 | [当前开发与验收状态](docs/当前开发与验收状态.md)、[真实模型接入](docs/真实模型验收.md) |
| 教学与创作 | [教师工作台](docs/教师工作台.md)、[学生课堂](docs/学生课堂.md)、[作业与学习记录](docs/作业与学习记录.md)、[知识库](docs/知识库与引用问答.md)、[教学工具与 Skills](docs/受控教学工具与Skills.md) |
| 学生安全与隐私 | [学生保护与机构授权](docs/未成年人保护与授权.md)、[学生安全反馈](docs/学生内容风险防护与安全反馈.md) |
| 运维与发布 | [Docker 部署](docs/Docker部署指南.md)、[备份恢复](docs/云端备份恢复与升级验收.md)、[Windows 构建](docs/Windows构建与发布验收.md)、[代码签名与更新](docs/签名更新检查与代码签名.md)、[白标构建](docs/白标构建与品牌隔离.md) |

## 上游项目与许可

感谢 [Nous Research](https://github.com/NousResearch) 开发的 [Hermes Agent](https://github.com/NousResearch/hermes-agent)。咔咔创客以其智能体核心为基础，独立开发教育场景的桌面工作台、教学管理、机构业务及安全适配。当前 Hermes Agent 上游基线为 `73ebbb3ff1c1ec22ca1d8951a09d2d93c092b541`（0.18.21）。

`engine/` 中的 Hermes Agent 上游代码依其 [MIT License](engine/LICENSE) 许可使用，保留上游版权声明。其他第三方依赖遵循各自许可证。本仓库自有应用代码未声明统一的开源许可证，授权范围以项目维护者的许可为准。
