# 分支与发版规范（vibe-agent）

AI魔法学院引擎仓库采用 **自有分支命名**，用户端更新 **不跟踪** NousResearch/hermes-agent 的 `main`。

## 分支

| 分支 | 用途 | 谁在用 |
|------|------|--------|
| `vibe/dev` | 日常开发、合并功能、合 upstream | 开发者 |
| `vibe/stable` | 正式发布 | **终端用户**（桌面端、`hermes update`） |

上游 Hermes 仍使用 `main`；我们仅在 **维护者** 合并 upstream 时接触它，不暴露给用户更新通道。

## 发版流程（引擎）

```
功能开发 → merge 到 vibe/dev → 测试通过 → merge 到 vibe/stable → 用户收到更新
```

可选：在 `vibe/stable` 上打 tag `engine-YYYY.MM.DD`。

## 用户更新行为

- 桌面端 Electron：检测 `origin/vibe/stable` 落后 commit 数
- `hermes update`（无 `--branch`）：对 Gitee vibe-agent 安装默认拉 `vibe/stable`
- `banner.check_for_updates()` / 后端 `/api/hermes/update/check`：同上
- `origin` 若仍指向 NousResearch：桌面安装器会迁移到 Gitee vibe-agent

## 环境变量（高级）

| 变量 | 默认 | 含义 |
|------|------|------|
| `VIBE_ENGINE_REPO_URL` | `https://gitee.com/shi-nan/vibe-agent.git` | 引擎远程 |
| `VIBE_ENGINE_BRANCH` | `vibe/stable` | 用户发版分支 |
| `VIBE_ENGINE_DEV_BRANCH` | `vibe/dev` | 开发集成分支 |

代码单一真相源：`hermes_cli/vibe_branches.py`。

## 用户可读发行说明

面向学员与家长的版本说明见 **[RELEASE_NOTES.md](./RELEASE_NOTES.md)**。

**发版前必做：** 编辑该文件中 `<!-- user-release-notes -->` 与 `<!-- /user-release-notes -->` 之间的内容（或「这次有什么新本领？」一节）。合并到 `vibe/stable` 后，桌面端「AI 引擎更新 → 查看新增内容」会显示这段文字；`publish:runtime` 也会把它写入 OSS 上的 `engine/manifest.json`。

在 Gitee 创建发行版时，可复制该用户向段落；桌面端「发行说明」链接亦指向此文档。

## 维护者：合 upstream

在 `vibe/dev` 上合 upstream/main，验证后推进 `vibe/stable`。不要在用户路径上直接跟踪 upstream `main`。
