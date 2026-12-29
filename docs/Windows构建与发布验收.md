# Windows x64 构建准备与发布验收

## 1. 当前支持范围与发布红线

本轮增加 **Windows x64 开发构建入口及独立运行时格式**，并保留 macOS arm64 原有构建流程。Windows 只允许在真实 Windows x64、x64 Node 环境构建，不在 macOS 上拼装 Windows 包。输出是待验的**未签名便携应用目录**和独立运行时镜像文件，不是 MSI/NSIS 安装器、签名发布包或自动更新渠道。

- 此前的 macOS 包、旧 SHA-256 和打包验收记录不能当作 Windows 安装验收结果。当前没有完成实际 Windows 构建、安装、运行时下载、Hermes、课堂教学 Python、账号隔离、安装器、Authenticode 或正式分发验收。
- 历史 Electron 33.x 已于 **2025 年 4 月 28 日结束支持**（官方[发布日程](https://releases.electronjs.org/schedule)、[Electron 36 发布公告](https://releases.electronjs.org/release/v36.0.0)）。第31项将 `desktop/package-lock.json` 升级并精确锁定 Electron **45.8.2**，对应 Node.js ≥22.12。早期升级候选的完整官方 macOS arm64 ZIP 已核对摘要，并完成实际桌面 E2E；当前源码在真实 macOS Electron 45 上原生回归 14/14 通过；不代表实际 Windows 及正式发布已验收。[官方支持政策](https://www.electronjs.org/docs/latest/tutorial/electron-timelines)覆盖最近三个稳定大版本，正式发布时仍须核对当时支持周期、安全修订及目标架构官方 ZIP 并完成实际全量回归、签名与安装。
- 教学 Python 仍限定使用现有受限语言解释器；Windows 端 **本机完整 Python（非沙箱）禁用**，原因是原生 Python 进程及后代进程生命周期尚未在该平台完成安全验收。即使是老师或机构管理员也不得启用该模式作为规避。
- 构建命令不自动下载 Python/Electron、安装第三方 Python 包、取得签名证书、部署镜像、调用真实供应商或发版。构建输入由维护者明确准备并验证；没有真实材料应停止，不制作假 `.exe`、假运行时或伪造验收记录。

所有准备/验收应使用隔离源码签出、私有构建目录、合成账号与数据。不向源码库、构建日志或 CI 交付生产数据库、账号、作品、私有签名密钥、真实 AI/SMS/支付凭据。

## 2. 在真实 Windows x64 构建机准备输入

使用 Windows PowerShell，在普通用户权限下工作的独立目录；不要使用正式服务目录，或将未验证的压缩包解开到已有运行时。

| 输入 | 必须满足 |
|---|---|
| 构建机 | 真实 Windows x64，Node.js 22 LTS x64（≥22.12）、Git 与已验证的 uv；使用独立 Git 源码签出（非缺少 Git 元数据的随手打包目录），用 `node -p "process.platform + ' ' + process.arch"` 确认 `win32 x64`；Windows ARM64/32 位或 x64 仿真环境不在本轮验收范围，不能仅因进程架构显示 x64 就声称已支持 ARM。 |
| Electron 本地 ZIP | 精确匹配当前 `desktop/package-lock.json` 的 Electron 版本（当前官方 [v45.8.2 发布页](https://github.com/electron/electron/releases/tag/v45.8.2)），文件名 `electron-v45.8.2-win32-x64.zip`，与发行方的相应 SHA-256 校验条目逐字核对；升级后按新锁定版本更换。不要拿其他架构、Mac 版、来源不明镜像或自制 ZIP 代替。 |
| 独立 CPython | 已验证来源、真实 Windows x64 的 CPython 3.12 portable 完整运行环境，根目录有 `python.exe`、`python312.dll` 和完整标准库/所需扩展。不是 App Execution Alias、Microsoft Store 启动占位、Mac/Linux Python、带 `python312._pth` / `python._pth` 的嵌入式布局或含 `pyvenv.cfg` 的虚拟环境解释器根。 |
| Hermes 依赖目录 | 在 Windows x64 使用对应 CPython 3.12 和仓库 `engine/uv.lock` 安装锁定依赖，提供真实 `.venv/Lib/site-packages`。需要有全部运行入口所需模块及 Windows 原生 wheel/扩展。禁止直接把 macOS `.venv`、个人全局 site-packages、临时不锁定安装或自动重新解锁依赖传入打包。 |
| 镜像地址 | 维护者控制、证书和域名均可信的 HTTPS 静态运行时镜像根地址，不含凭据、查询参数或跳转至未知主机。仅未签名开发可使用明确的本机 `http://127.0.0.1:<port>`（或 IPv6 loopback `http://[::1]:<port>`）镜像做隔离测试，不用于正式分发。 |
| 输出目录 | 手工选择绝对、尚不存在的新目录，父目录须已存在且可信私有；建议置于源码树外，CLI 也允许唯一的新 `releases/win32-x64` 目录，但禁止进入共享镜像、Mac 旧包、源码其他位置或与输入包、已有发布目录和运行时缓存重叠。不得误提交该目录。 |

示例（维护者先将所有路径替换为**真实已核验**的 Windows 路径；脚本不会替你安装 `uv` 或准备 Python）：

```powershell
# 从本轮隔离源码仓库根目录执行。
if ((node -p "process.platform + ' ' + process.arch") -ne 'win32 x64') { throw '需要 Windows x64 构建机' }
if ((node -p "(()=>{const [major,minor]=process.versions.node.split('.').map(Number);return major===22&&minor>=12})()") -ne 'true') { throw '需要 Node.js 22 LTS（至少 22.12）' }
node --version

# 用实际 Windows portable CPython 路径生成依赖环境。
$PythonRoot = 'D:\kaka-private\python312-x64'
& "$PythonRoot\python.exe" --version
Push-Location engine
$env:UV_PYTHON_DOWNLOADS = 'never'
uv sync --locked --no-dev --python "$PythonRoot\python.exe"
$UvExit = $LASTEXITCODE
Pop-Location
if ($UvExit -ne 0) { throw '锁定的 Windows Python 依赖安装失败，停止构建' }
$SitePackages = (Resolve-Path 'engine\.venv\Lib\site-packages').Path

# 不需要 npm 自动下载 Electron 二进制；打包要求另备匹配官方 ZIP。
$env:ELECTRON_SKIP_BINARY_DOWNLOAD = '1'
npm --prefix desktop ci --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { throw 'npm 锁定依赖安装失败，停止构建' }
```

依赖锁不能解析、缺 Windows wheel、缺模块或解释器探针失败时，先解决锁定环境兼容性并重验，**不得**手工删除锁条目或跳过探针强行构建。构建前清理隔离源码树中的实际密钥/私有配置，检查输入程序、归档来源与哈希，确认没有学生资料。

## 3. 显式未签名开发构建

先人工从 Electron 官方发布页核实精确版/架构文件以及 SHA-256。Windows PowerShell 可用 `Get-FileHash` 计算已备文件摘要，但计算出的摘要必须再与**独立可信的官方校验条目**比较，而非直接把任意本地文件的自报摘要当作信任依据。

```powershell
$ElectronZipDir = 'D:\kaka-private\electron-official'
$ElectronVersion = (Get-Content 'desktop\node_modules\electron\package.json' -Raw | ConvertFrom-Json).version
$ElectronZip = Join-Path $ElectronZipDir "electron-v$ElectronVersion-win32-x64.zip"
$ActualSha = (Get-FileHash -LiteralPath $ElectronZip -Algorithm SHA256).Hash.ToLowerInvariant()
# 将下一行替换成从可信官方发布页独立确认的64位十六进制摘要。
$OfficialSha = '<VERIFIED-OFFICIAL-ELECTRON-ZIP-SHA256>'
if ($ActualSha -ne $OfficialSha.ToLowerInvariant()) { throw 'Electron ZIP 校验不一致，停止构建' }

$MirrorBase = 'https://runtime.example.invalid/kaka-win'
$Output = 'D:\kaka-private\build-win-x64-new'
# 地址为示例占位；必须替换为实际受控可信镜像，并选择不存在的新输出目录。
Push-Location desktop
npm run pack:win -- --development-unsigned `
  --python-root "$PythonRoot" `
  --site-packages "$SitePackages" `
  --electron-zip-dir "$ElectronZipDir" `
  --electron-sha256 "$OfficialSha" `
  --mirror-base "$MirrorBase" `
  --out "$Output"
$BuildExit = $LASTEXITCODE
Pop-Location
if ($BuildExit -ne 0) { throw '打包失败，停止验收' }
```

`--development-unsigned` 是明确的开发边界，不表示接受未签名软件正式分发。CLI 检查实际 Windows x64、锁定版本、输入文件/解释器与依赖，将 Git 索引内追踪的引擎/桌面源文件复制到私有构建目录，renderer 也在隔离 staging 中生成；不读本地 .env 或覆盖既有 desktop/dist。新输出目录不覆盖已有成果，`BUILD-UNSIGNED.json` 最后移入作为完成标记。若命令非零、标记缺失或任意校验不一致，即使留有部分文件也属于未完成，禁止启动/分发；先排查，人工确认残留再选择新的输出目录重试。不要改 manifest、取消校验、手造 exe 或将其他平台二进制改名重试。

预期输出结构（仅说明格式，不表示已生成）：

```text
<new-output>/
  KakaMaker-win32-x64/
    KakaMaker.exe
    resources/
      runtime-manifest.json
      app.asar
    ...其他 Electron 运行文件（保留整个目录）
  runtime-mirror/
    runtime-manifest-win32-x64.json
    kaka-hermes-runtime-<runtimeVersion>-win32-x64.tar.gz
    kaka-hermes-runtime-<runtimeVersion>-win32-x64.tar.gz.sha256
  BUILD-UNSIGNED.json
  SHA256SUMS.txt
```

不能只复制一个 `KakaMaker.exe` 当作安装包。App 内置对应 manifest（`resources/runtime-manifest.json`），Python/Hermes 仍由独立运行时镜像补全。保持发布目录私有；`BUILD-UNSIGNED.json` 是开发状态标记，记录版本、依赖版本和锁文件/运行时等摘要，不是数字签名证书；`SHA256SUMS.txt`（列出生成文件的摘要，不包含其自身）与 `.sha256` 证明字节一致性而非发布者身份。

## 4. Windows 运行时 manifest schema 2 与安全镜像

Windows x64 使用独立 schema 2；旧 Mac arm64 schema 1、文件路径和旧镜像目录照旧。不得把旧 Mac 镜像重新命名为 Windows 运行时，也不能随意编辑 schema、摘要或路径令损坏包通过。

| 字段 | Windows schema 2 合同 |
|---|---|
| `schema` / `platform` / `arch` | `2` / `win32` / `x64` |
| `pythonVersion` | 构建机实际验证的 CPython 3.12.x（不写猜测的版本） |
| `runtimeVersion` / `engineVersion` | 对应同一声明的运行时与 Hermes 上游版本 |
| `engineRoot` | `engine` |
| `python` | `runtime/python/python.exe` |
| `sitePackages` | `engine/.venv/Lib/site-packages` |
| `archive` | 精确 Windows 专用文件名 `...-win32-x64.tar.gz`、实际字节数、64 位小写 SHA-256；归档压缩上限 4 GiB |
| `checks` | 关键相对路径、各自的实际字节数与 SHA-256 |

Windows 运行时为 gzip 压缩的受限 USTAR 常规文件/目录归档；不接受链接、特殊文件、任意 PAX/扩展路径、路径穿越、设备保留名、隐藏数据流（ADS）或大小写冲突；限制归档成员数及路径条目为 100,000、解压普通文件载荷累计最多 8 GiB（归档头与填充另有有限预算）。不能通过解包后手工向运行时未知目录写入文件规避校验。

镜像部署是另行批准的运维动作：将**同一次相同版本构建**的 `runtime-mirror/` 内容按可信 HTTPS 镜像根路径完整托管，不混放不同平台/不同版本的同名资源。已打包客户端依据匹配平台和包内可信清单核对下载文件的字节数及 SHA-256，私有 staging 校验和自检后才激活至自己的 `userData/runtime-env`；缓存标记校验 schema、目标平台、架构、版本与归档哈希。打包版不接受以开发环境变量覆盖包内 manifest、引擎路径、Python 或 tar 可执行文件；仅允许受限镜像传输地址覆盖而非变更可信内容，Windows schema 2 拒绝非回环明文 HTTP 及带凭据、查询参数或片段的地址，不跟随镜像重定向。不把任意服务端可变清单或普通 HTTP 当作生产信任根。Windows 开发补全模式也必须选择 `runtime-manifest-win32-x64.json`，禁止误用 Mac 版。镜像中断、哈希不符、平台/架构不符、解包不安全或 Python 自检失败应明确不可用，不回退到未知程序或破坏用户作品。**哈希不是签名**，正式分发还必须完成发布者身份、镜像信任/更新版本策略和签名验证。

## 5. 只读手动 CI 与本机回归

仓库 `.github/workflows/release-readiness.yml` 只定义手动 `workflow_dispatch`，不被 push、PR、定时任务或 release 自动触发。只读源码权限 `contents: read`，不持久化 checkout 凭据，不读取仓库 secrets，不调用真实模型、支付、短信、部署或发版，不上传产物；依赖安装使用现有 lockfile，Electron 安装后置下载禁用。

| 检查 | 计划覆盖 |
|---|---|
| `windows-2022` / Node 22 x64 | 校验 runner 为真实 win32 x64，执行 `desktop/test/pack-win.test.mjs`、`desktop/test/runtime-platform.test.mjs` 和 `desktop/test/runtime-bootstrap.test.mjs` 的合成跨平台合同测试；不下载或运行真实 Electron/Python/安装器，不打包。 |
| `macos-15` / Node 22 | 同样合同测试；用 `npm ci` 安装三个子项目锁定依赖，构建 admin-web 和 desktop renderer，仅运行合成的云服务就绪/预检和管理权限/监控 policy 测试。构建只发生在临时 runner，不产生正式安装包。 |

**本轮只增加 CI 定义并作本地静态/合成测试检查，未实际触发 GitHub workflow，Windows runner 实际通过与否待验。** Mac runner 的 npm 镜像可达性、Chrome/Playwright、二维码解码的 Python/OpenCV、实际 Electron 与 Hermes 运行时均尚未在该 runner 另行验证；本流程有意不把这些依赖不齐时的 skip 当作完整回归。普通 npm 依赖安装可能需要网络，仅用于锁定依赖，不测试真实业务供应商。保留锁定来源与 integrity；如不可达，应独立审核依赖来源后修复，不静默换源。

在已准备好合成测试依赖、与正式数据/服务隔离的 Mac 环境，仍可执行既有全套代码测试与 renderer 构建：

```bash
node --test desktop/test/pack-win.test.mjs desktop/test/runtime-platform.test.mjs desktop/test/runtime-bootstrap.test.mjs
npm --prefix cloud-api test
(cd admin-web && node --test test/*.test.js)
npm --prefix desktop test
npm run build:admin
npm run build:desktop
```

完整浏览器测试需要实际 Google Chrome 路径（默认 `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`，也可设置 `KAKA_CHROME`）、项目兼容的 Playwright Core，以及二维码解码测试需要的 Python3 与 OpenCV/NumPy；Python 运行测试需要可用测试解释器（部分测试支持 `KAKA_TEST_PYTHON`）。检查通过总数、跳过数与错误，而非仅看命令退出码。不要借 CI 运行任何依赖正式 API/实际账号/外部供应商的脚本，也不要运行 `seed --force`。

Mac 现有 `npm run pack:desktop` 不被 Windows 构建替换。它仍是原 macOS arm64 管线（源代码、真实 Mac Python/依赖、Mac Electron、`codesign` ad-hoc、`ditto`）；只在另行授权的隔离 checkout 中运行。原有 ad-hoc 签名不等同 Developer ID 正式签名/公证。

## 6. Windows 正式分发前尚待逐条验收

以下每一项都需要真实机器/虚拟机上的行为证据与责任人签字，未通过不得宣称已经发布：

- [ ] 核对当前 Electron 45.8.2 或发布时仍受支持的最新安全修订，审核 Chromium/Node、Hermes/Python 和 npm/uv 依赖安全补丁及第三方许可；取得已核实的官方 Windows 对应架构 ZIP。针对最终源码及实构建重新进行 RBAC、未成年人保护、支付等合成回归。
- [ ] 在干净 Windows x64 环境（普通用户、实际目标系统版本、无其他 Python/Node 安装依赖）生成真实便携目录；检查 exe 和所有实际二进制架构、运行时字节数/摘要、App 内 manifest 与镜像一致。测试含空格/中文的用户名和文件路径。
- [ ] 在真实、可信的 HTTPS 测试镜像完成首次启动、下载校验、Python 自检、Hermes 网关就绪和缓存复用；实际断网、错误哈希/字节数、错误架构、不安全归档、缺关键文件和中断恢复应失败关闭并可安全重试；不丢旧账号作品或误用 Mac 运行时。
- [ ] 以合成教师/学生/机构账号确认实际 Windows 桌面登录、权限、账户根及作品隔离、换号/退出/撤销、课堂交接、旧运行进程和异步结果不会进入新会话；测试 symlink/junction、大小写和异常路径的阻断。无私有工作区、聊天、凭据跨账号泄漏。
- [ ] 在 Windows 实际调用受限教学 Python 的基础语法、输入/输出、超时/输出限制、停止、不支持语法提示、切换项目/账号；确认没有文件、网络、进程权限，未开放非沙箱完整 Python。验证 Hermes 的隔离写入、取消/退出和后代进程清理（目前不得以未验证的 Windows 进程树控制作安全保证）。
- [ ] 验证从真实服务的合成/自有测试通道获取功能权限及独立模型、课堂、作品版本、作业、素材、知识库等。供应商实测、真实计费/短信/微信支付等仍需单独配置、账号授权和受控测试，未在本轮自动调用。
- [ ] 设计并审核正式安装/卸载、升级/降级与数据保留方案（本轮没有 MSI/NSIS 安装器或自动更新发布链路），测试非管理员安装流程、必要的系统兼容和 SmartScreen/Windows Defender 行为。无未经允许的全局目录改动、提权、后台常驻或自动装包。
- [ ] 经独立批准取得可信的 Windows Authenticode 发布证书和受控签名/时间戳服务，按正式方案对 exe、相关可执行组件及实际安装器签名；在干净目标机核对发布者身份、证书链、SHA-256、可信时间戳、签名实际有效性（例如 `Get-AuthenticodeSignature` 或微软 SignTool 验证）。任何假签名、自签名或仅开发哈希均不表示完成正式签名。
- [ ] 对最终签名发布文件重新生成并独立核验摘要、版本与镜像配置；确认真实安全安装/更新路径、私有数据备份/恢复、失败回滚方案及人工批准的发布渠道。不用本轮开发标记包替代签名正式产物。

正式验收应保留去敏的构建版本/平台、测试日期、预期/实际结果和失败处理。密钥、签名证书私钥、真实用户数据不得进入证据日志或 Git。

> Windows 依赖复制额外以已锁定 wheel 的合法 `dist-info/RECORD` 文件清单为边界；仅复制声明的常规文件并核对声明哈希/大小，未列入的偶然私有文件不进入运行时。RECORD 自身缺失、非法路径、冲突或篡改会阻断构建；锁定版本与 RECORD 校验不等同供应链来源认证。

## 实际机构试装、回滚与卸载操作（仅可信验收包）

构建完成后，维护者通过独立可信渠道交付 `SHA256SUMS.txt` 的 SHA-256（不能直接信任同一个可疑下载站的声明）。先运行：
```powershell
node desktop/scripts/verify-release.mjs --root D:\kaka-private\windows-release --manifest-sha256 <独立核验的64位SHA256> --platform win32-x64
```
工具核对全部普通文件、拒绝额外文件、链接、大小写冲突和篡改；只校验，不运行或安装应用，不等于 Authenticode 证书验证。正式机构分发必须先验证真实签名，不能放宽 Windows 安全策略以绕过。

1. 在隔离 Windows x64 机器上退出程序，核对任务管理器中该应用及其子运行时均已退出；保留当前可用版本文件、机构连接配置、账户数据及经过核验的服务端备份。不要移动或删除账号数据。
2. 将完整便携应用文件夹放置到新的版本目录（例如受当前用户控制的 `KakaMaker\versions\验收版本号`）；不要覆盖原来的程序目录。保持 runtime-mirror 与服务端正式发布的同一版本/校验值。首次双击真实 exe，在独立验收账号完成登录、课堂、运行时、媒体权限和作品恢复；通过后才替换维护者手动创建的快捷方式。
3. 升级失败先退出新版，不覆盖旧版目录；确认服务端数据版本是否仍兼容，回到保留的旧程序路径。服务端回滚另按已验证备份与迁移流程，不通过直接降低 SQLite user_version 来回滚。禁止绕开签名或自动恢复学生私有数据。
4. 卸载退出后删除所选、确认过的应用版本与其快捷方式；保留用户数据、作品及机构服务连接配置。只有明确单独授权并备份后才能清理个人数据。未完成实际 Windows 安装器、Windows 真机运行和签名验收，当前是便携式试装流程，不是正式 MSI。
