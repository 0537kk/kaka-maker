# 咔咔创客 Docker 单机部署指南（四角色机构版）

适用 schema 33 及本仓库 1.4.0 当前版本。服务端采用 Fastify + Node.js 22 内置 SQLite，React 管理端在构建阶段编译并由同一个 API 容器提供。无需额外的 MySQL、Redis 或 Python 服务容器。

Electron 学生/教师 App 和本机 Hermes/Python 创作引擎仍在客户端运行。Docker 服务只负责管理后台、业务 API、私有云端文件、模型网关和可下载的配套运行时镜像。2027-01-01 已在 Colima Linux arm64 的 Docker Engine 29.5.2 上复验 schema 33 空卷 bootstrap、TLS 登录改密、停写备份/独立卷恢复与离线维护；本轮使用 `demo` 模式和合成账号，不代表真实模型/支付或公网生产验收，详见[P0 收尾验收记录](P0收尾验收记录-2027-01-01.md)。

## 一、文件和拓扑

| 文件 | 用途 |
| --- | --- |
| `Dockerfile` | 多阶段 Node.js 22 构建，重新编译 Web、安装锁定运行时依赖，以普通 node 用户运行 |
| `docker-compose.yml` | API、唯一 HTTPS 入口 Nginx、显式一次性初始化、无网络运维任务；SQLite 与备份各自持久卷 |
| `.dockerignore` | 只允许所需源码进入构建上下文；排除本机数据、密钥、桌面引擎、发布物 |
| `.env.docker.example` | 宿主机监听、镜像、独立网络及本地配置路径 |
| `deploy/docker/server.env.example` | 服务认证及可选商业/模型通道配置；不含真实密码 |
| `deploy/docker/bootstrap.env.example` | 新空库的一次性总管理员初始化 |
| `deploy/docker/nginx.conf` | TLS、反代、上传、SSE 流式输出、不记录原始请求 URL 的日志 |
| `deploy/docker/entrypoint.sh`、`bootstrap.mjs` | 生产预检、独立新库初始化、离线备份与维护入口 |

```text
浏览器 / 教师学生 Mac 或 Windows App
             │ HTTPS
       Nginx :8443（容器） ← 宿主机只发布这个 TLS 端口
             │ 专用 Docker bridge（只信任 Nginx 精确 IP）
       Fastify :8787（不发布给宿主机）
             ├─ 管理端静态文件
             ├─ data 命名卷：kaka.sqlite、cloud/、本地加密密钥
             ├─ backups 命名卷：独立离线备份
             └─ /srv/kaka-runtime：只读归档镜像
```

镜像默认 `node:22-bookworm-slim`（必须包含 >=22.17 的 node:sqlite）及 `nginx:stable-alpine`，支持相应官方镜像所提供的 Linux arm64/amd64 架构；生产发布前由部署者核对并锁定镜像 digest。需要 Docker Engine 与支持 `env_file.required` 的 Compose v2.24 或更新版本。

## 二、准备（只在新独立部署目录中执行）

在权限受控的服务器上取得本仓库当前源码，确保工作区干净。下方命令**不应在正在运行原本地服务的目录上执行**。

```bash
umask 077
mkdir -p deploy/docker/local/tls deploy/docker/local/runtime-mirror
cp .env.docker.example .env.docker
cp deploy/docker/server.env.example deploy/docker/local/server.env
cp deploy/docker/bootstrap.env.example deploy/docker/local/bootstrap.env
chmod 600 .env.docker deploy/docker/local/server.env deploy/docker/local/bootstrap.env
openssl rand -hex 32
```

将随机值主动写入 `server.env` 的 `KAKA_JWT_SECRET`，保留独立副本以供恢复。若配置实际模型凭据，需要保留原 AI 加密密钥；启用管理员 MFA 时另生成独立 `KAKA_AUTH_MFA_KEY`。不要将真实密钥写进 Git、Dockerfile、镜像或聊天。Compose env_file 中包含美元符号的密码使用单引号，避免插值。不要将实际 `docker compose config` 的展开输出发布给其他人。

- 正式域名已配置且 HTTPS 证书由运营方提供后，把证书链与私钥放到 `deploy/docker/local/tls/fullchain.pem` 和 `privkey.pem`。私钥保持私有（0600）。
- 默认只绑定宿主机 `127.0.0.1:8443`，适合本机隔离验收。如要在批准的机构服务器开放 HTTPS，在 `.env.docker` 设置 `KAKA_HTTPS_BIND=0.0.0.0`、`KAKA_HTTPS_PORT=443` 或指定私网地址，并配置防火墙。没有 HTTP 公开端口，也不将 8787 发布给宿主机。
- Docker 专用网段默认 172.30.235.0/24，API 172.30.235.10、代理 172.30.235.20。若存在网络冲突，同时修改 `KAKA_DOCKER_SUBNET`、`KAKA_DOCKER_API_IP`、`KAKA_DOCKER_PROXY_IP`，不要设置通配 HOST 或信任全部转发头。
- 把**与客户端内置 runtime-manifest.json 完全匹配**的运行时归档、校验文件及镜像清单拷贝到 `deploy/docker/local/runtime-mirror/`。保留旧版本哈希文件，不用新压缩包覆盖旧文件。服务器只提供文件下载；Docker 自身不会重新生成 Mac/Windows 的运行时。
- 外部 AI、短信、微信支付/退款仍须单独配置和验收，默认禁用短信及支付。真实支付私钥不包含在镜像中；确认权限后使用提供的可选 `deploy/docker/compose.keys.example.yml`，将独立密钥目录以只读方式挂载到 API 与离线初始化（不挂载到运维容器）；文件路径配置为容器内 `/run/kaka-keys/...`，并让 UID 1000 运行账号可读。启用时每次 Compose 命令都附加 `-f docker-compose.yml -f deploy/docker/compose.keys.example.yml`。精确核验真实回调域名及独立退款开关。

## 三、新空库首次部署

仅在明确确认一个新项目、全新持久卷之后，编辑私有 `bootstrap.env` 填写运营者自己的总管理员手机、符合项目策略的强初始密码、名称。此处**禁止使用生产数据、旧服务目录或旧备份**。

```bash
docker compose --env-file .env.docker -p kaka-maker config --quiet
docker compose --env-file .env.docker -p kaka-maker build api
docker compose --env-file .env.docker -p kaka-maker --profile init run --rm --no-deps bootstrap
docker compose --env-file .env.docker -p kaka-maker run --rm --no-deps api preflight
docker compose --env-file .env.docker -p kaka-maker up -d api proxy
docker compose --env-file .env.docker -p kaka-maker ps
```

bootstrap 是一次性无网络容器，不开启服务端口；会拒绝已存在 DB、非空历史数据目录、缺少明确确认标记及不合格管理员密码。正常 API 入口每次运行执行已有的只读生产预检，未初始化时拒绝启动，不自动建演示库。Compose 命名卷通过镜像内预置的私有目录初始化；如预检提示 Unix UID/权限不符，先人工核对卷归属，不要启动 root 后端或盲目对已有数据递归 chown。

使用有效 TLS 证书打开 `https://你的域名/admin/`（本机证书受信测试为 `https://localhost:8443/admin/`），使用设定的初始账号登录并按提示修改密码。安全删除或离线保管一次性 `bootstrap.env` 中的初始密码；常驻 API 不读该文件。若初始化中途失败且已存在 DB 或锁文件，不要手动清库、重新开初始化或修改锁，应先核查独立卷和失败原因。

可用性检查（真实公共域名/证书替换示例；不关闭证书校验）：

```bash
curl -fsS https://你的域名/api/ready
docker compose --env-file .env.docker -p kaka-maker logs --tail 80 api proxy
```

仅本机自签证书测试可由你生成专用测试 CA/证书并使用 `curl --cacert`，不要把自签证书当正式机构证书，或者对客户端禁用 TLS 校验。

## 四、客户端连接

在已经准备好本机运行时、可以进入登录页的原客户端内打开「机构服务连接」，导入或填写已人工确认的 HTTPS 地址、做匿名健康检查并确认重启。新机构首次安装建议使用打包时配置了正式品牌 API 基址及 `KAKA_RUNTIME_MIRROR_PUBLIC=https://正式域名/runtime` 的配套 App；仅修改镜像地址不能代替配置 API 基址。

验证 App 清单所要求的精确归档可以通过该 HTTPS 镜像下载，并与独立验收 SHA-256 一致。不要把挂载的任何凭据、数据目录、用户文件放进公开镜像目录。Mac、Windows 的实际客户端构建、签名及兼容性仍须分别完成。

## 五、备份、恢复与更新

`data` 和 `backups` 是项目命名卷，容器删除不等于删除命名卷。SQLite 采用单服务实例读写，**不要横向扩容多个 API 写同一 SQLite 卷，不要使用 `docker compose down -v`**。

先停写、等待任务并记录维护时间，然后通过已有备份 CLI 创建及验证新的备份目录：

```bash
docker compose --env-file .env.docker -p kaka-maker stop proxy api
docker compose --env-file .env.docker -p kaka-maker --profile ops run --rm --no-deps ops \
  backup create --data-dir /var/lib/kaka-cloud --out /var/lib/kaka-backups/backup-20261230-01 --confirm-service-stopped
docker compose --env-file .env.docker -p kaka-maker --profile ops run --rm --no-deps ops \
  backup verify --backup /var/lib/kaka-backups/backup-20261230-01
```

备份作用域是 SQLite 和私有云端文件，不包含外置环境密钥、TLS 或镜像。需包含默认数据根目录的本地 AI 加密密钥时，只有在核准敏感备份存储计划后，通过备份命令显式添加 `--include-local-key`；否则必须另行保全密钥。备份验证成功后才恢复服务：

```bash
docker compose --env-file .env.docker -p kaka-maker up -d api proxy
```

建议离线导出已验证的备份（只读导出；在停写维护窗口执行，确保维护窗口数据一致）：

```bash
umask 077
docker compose --env-file .env.docker -p kaka-maker stop proxy api
docker compose --env-file .env.docker -p kaka-maker --profile ops run --rm -T --no-deps --entrypoint tar ops \
  -C /var/lib/kaka-backups -czf - backup-20261230-01 > backup-20261230-01.tar.gz
docker compose --env-file .env.docker -p kaka-maker up -d api proxy
```

既有项目迁移或版本升级先明确核对真实数据库/云文件、独立密钥、Docker 卷归属。依据[云端备份恢复与升级验收](云端备份恢复与升级验收.md)，恢复到**全新私有目录/全新独立卷**，先进行隔离的备份验证与升级试验，完整核对撤销、学籍、作品、支付对账。验证后再决定原服务停写或切换。不在旧卷上用 bootstrap 新建账号；不以 reset 或清空数据库修复迁移。实际切换需要运营方授权，不由本配置自动进行。

可选维护任务由已有维护 CLI 处理，不自动启用或安装定时任务。以下独立无网络容器可与正常 API 并存，不读取 server.env 和真实服务凭据：

```bash
docker compose --env-file .env.docker -p kaka-maker --profile ops run --rm --no-deps ops \
  maintenance tick --db /var/lib/kaka-cloud/kaka.sqlite --confirm-maintenance
```

自动备份轮换、删除旧备份等仍需明确建立独立管理目录及有权人员确认，见[本地维护与备份轮换](本地运维维护与备份轮换.md)。

停写备份之后，更新镜像应改用已经验收的源码，同一部署项目的命名卷保持不变。只有确认备份和迁移回退方案的情况下执行 `docker compose build api`、`docker compose up -d api proxy`。不能直接用旧镜像读取新版数据库；回滚应使用经验证的旧版完整数据副本。

## 六、验证边界

根目录 Docker 配置测试：`node --test scripts/test/docker-deployment.test.mjs`，涵盖真实 Compose 配置解析、首次初始化的真实合成 SQLite 数据库、重初始化拒绝、私有卷、内部代理信任和构建上下文。构建镜像需要拉取基础镜像及 npm 锁定依赖。Docker Engine 未运行时，静态测试无需启动或清理已有 Docker 项目。

2026-12-30 已在独立 Linux arm64 Docker Engine 29.5.2（临时 Colima 环境）实测：真实 Node 22.24.0 多阶段构建、Node 普通用户运行与私有命名卷、一次性平台管理员初始化、生产预检、独立 Nginx 容器 TLS、首次改密和登录、管理端访问、镜像精确字节下载、未发布 API 8787、无网络维护、停服备份验证、独立目录恢复（schema 32）、重启后账号持久化全部通过。使用合成账号和短期本机测试证书，未连接真实模型、短信、支付；未操作已有默认 Docker、正在运行的服务或学生数据。正式 Linux amd64、服务器域名/证书、真实业务通道与实际旧数据迁移仍需现场验收。

如果部署 Docker 的宿主机无法访问公开镜像或 npm 仓库，应由部署者配置其 Docker daemon 的可信网络代理或已核验镜像源，并在构建时按需提供临时标准构建代理参数；项目配置不内置代理、私有镜像凭据或任何真实密钥。
