#!/usr/bin/env python3
"""咔咔创客 · 本机创意引擎的轻量本地桥。

这是 vibe-agent 引擎的咔咔创客 fork overlay：保留独立进程与 JSONL stdin/stdout
事件协议，内置离线演示模型，不联网、不需要任何密钥。即使没有配置大模型，
也能通过本机助手把孩子的点子写成可以离线运行的 HTML 作品；接入真实模型时只需
在本文件 `plan()` 的分支外接推理，桌面端的进程边界与事件协议保持不变。
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))
from templates import CATCH, FIREWORKS, HOME, PAINT, SNAKE, render  # noqa: E402
from extra_templates import CAT, SNOW  # noqa: E402

VERSION = "0.18.21-kaka.2"
PERSONA = json.loads((HERE / "brand.json").read_text(encoding="utf-8"))["persona"]
INTRODUCTION = (
    f"你好呀！我是{PERSONA}，你的创意搭档 👋 我陪青少年做有意思的项目。"
    "我们可以一起做个小游戏、画一只小猫，或者把你的点子变成网页。"
)
NAME_QUESTIONS = ("你是谁", "你叫什么", "你叫什么名字", "你的名字", "你的名字是什么", "介绍一下你自己", "介绍自己", "自我介绍")

BG_COLORS = {
    "红": ("#3a0f1e", "浪漫的深红"),
    "蓝": ("#0f2350", "清爽的深蓝"),
    "绿": ("#0c2f25", "森林一样的墨绿"),
    "紫": ("#24124a", "神秘的星空紫"),
    "粉": ("#3b1438", "甜甜的莓果粉"),
    "黑": ("#0a0c16", "酷酷的夜空黑"),
    "橙": ("#3a1c0c", "暖洋洋的落日橙"),
    "黄": ("#3a2f0a", "明亮的暖黄"),
    "青": ("#0b2e38", "透亮的湖水青"),
    "白": ("#dfe4ff", "干净的云雾白"),
}
TEMPLATES = {
    "snake": (SNAKE, "#0f172a", "贪吃蛇大冒险"),
    "catch": (CATCH, "#101a3f", "接住小星星"),
    "paint": (PAINT, "#f5f3ff", "我的像素画板"),
    "fireworks": (FIREWORKS, "#070a1c", "烟花许愿夜"),
    "home": (HOME, "#3b1f7a", "我的创意主页"),
    "snow": (SNOW, "#142347", "冬日雪花秀"),
    "cat": (CAT, "#fff0f5", "彩色小猫"),
}


def read_soul() -> str:
    try:
        return (HERE / "home" / "SOUL.md").read_text(encoding="utf-8")
    except OSError:
        return f"你叫{PERSONA}，是一个会写代码的创作伙伴，陪青少年做有意思的项目。"


def pick_kind(text: str) -> str:
    if any(k in text for k in ("雪花", "下雪", "飘雪", "雪人", "snow")):
        return "snow"
    if any(k in text for k in ("小猫", "猫咪", "喵咪", "cat")):
        return "cat"
    if any(k in text for k in ("贪吃蛇", "小蛇", "snake")):
        return "snake"
    if any(k in text for k in ("烟花", "焰火", "firework")):
        return "fireworks"
    if any(k in text for k in ("画板", "画画", "画图", "涂鸦", "像素画", "小画家", "绘画")):
        return "paint"
    if any(k in text for k in ("星星", "接住", "接东西", "接苹果", "接球", "收集")):
        return "catch"
    return "home"


def pick_title(text: str, kind: str) -> str:
    m = re.search(r"[「“\"《]([^」”\"》]{1,24})[」”\"》]", text)
    if m:
        title = m.group(1).strip()
        if title and not any(title.startswith(p) for p in ("一", "个")):
            return title
    return TEMPLATES[kind][2]


def detect_color(text: str):
    m = re.search(r"(?:背景|底色|背景色|颜色).{0,8}?(红|蓝|绿|紫|粉|黑|橙|黄|青|白)", text)
    if not m:
        m = re.search(r"(红|蓝|绿|紫|粉|黑|橙|黄|青|白).{0,4}?(?:背景|底色)", text)
    return m.group(1) if m else None


def emit(evt: dict) -> None:
    sys.stdout.write(json.dumps(evt, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def send_reply(task_id: str, reply: str, delay: float = 0.012) -> None:
    for i in range(0, len(reply), 6):
        emit({"type": "chunk", "task": task_id, "text": reply[i:i + 6]})
        if delay:
            time.sleep(delay)


def write_project_file(project_dir: Path, rel: str, content: str) -> None:
    project_dir = project_dir.resolve()
    project_dir.mkdir(parents=True, exist_ok=True)
    target = (project_dir / rel).resolve()
    if not str(target).startswith(str(project_dir) + os.sep):
        raise ValueError("路径越出了当前项目目录")
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_suffix(target.suffix + ".kaka-tmp")
    tmp.write_text(content, encoding="utf-8")
    os.replace(tmp, target)


def plan(instruction: str, project_dir: Path) -> tuple[str, list[dict], str]:
    """Returns (reply, [{path, content, action}], thinking text)."""
    text = instruction.strip()
    if text.rstrip("？?。！! ") in NAME_QUESTIONS:
        return INTRODUCTION, [], "正在打招呼…"
    existing_path = project_dir / "index.html"
    existing = existing_path.read_text(encoding="utf-8", errors="replace") if existing_path.exists() else ""
    color_name = detect_color(text)
    modify_words = any(k in text for k in ("改", "换", "变", "调", "背景", "底色", "颜色"))
    kind_in_text = pick_kind(text)

    # 修改已有作品：换背景色（不改结构，孩子刷新就能看到）
    if existing and color_name and modify_words and not any(k in text for k in ("重新做", "再做一个", "新建")):
        color_hex, color_desc = BG_COLORS[color_name]
        if re.search(r"--bg\s*:\s*[^;]+;", existing):
            updated = re.sub(r"--bg\s*:\s*[^;]+;", f"--bg: {color_hex};", existing)
            updated = re.sub(r"<title>[^<]*</title>", lambda m: m.group(0), updated, count=1)
            reply = f"好呀～我把背景换成{color_desc}啦 🎨\n\n右边刷新一下看看，是不是整个气氛都不一样了？还想调哪里，再告诉我，我们慢慢来 😊"
            return reply, [{"path": "index.html", "content": updated, "action": "update"}], "正在调配颜色…"
        # 旧文件不是咔咔的模板也能改：在 head 里加一个覆盖样式
        override = f'<style id="kaka-theme">body{{background:{color_hex} !important}}</style>\n'
        updated = existing.replace("</head>", override + "</head>", 1) if "</head>" in existing else existing
        reply = f"好呀～我把背景换成{color_desc}啦 🎨\n\n右边刷新一下看看效果吧！还想改什么就继续告诉我 😊"
        return reply, [{"path": "index.html", "content": updated, "action": "update"}], "正在调配颜色…"

    # 新建 / 重做：按关键词挑一个原创模板
    kind = kind_in_text
    template, bg, default_title = TEMPLATES[kind]
    title = pick_title(text, kind)
    html = render(template, title, bg)
    chats = {
        "snake": "太棒啦，我们做一条会吃苹果的小蛇！🐍\n\n打好基础啦，右边已经能看到小蛇在等你。先用方向键（或下面的小按钮）让它动起来，吃到红苹果就会变长哦～\n\n试试看：能不能吃到 3 颗苹果？吃完告诉我，我们再加点新花样 ✨",
        "catch": f"好呀，我们做一个接星星的小游戏！🌟\n\n基础版已经放到右边啦：移动鼠标或按 ← → 移动小篮子，接住掉下来的星星。金色星星加 1 分，偶尔出现的绿色星星还能加一颗爱心 ❤\n\n先去玩一局，看看能拿多少分，回来告诉{PERSONA} 😊",
        "paint": "耶，小画家上线！🎨\n\n我给你准备了一个像素画板：选颜色、调笔刷，按住拖动就能画。右边刷新一下就能开始涂鸦，画完还能点「保存图片」收藏起来～\n\n先随便画几笔试试手感，好不好玩？😄",
        "fireworks": f"哇，我们放一场只属于你的烟花！🎆\n\n右边已经在放烟花啦，点一下天空，会在你点的地方炸开一朵新的，颜色每次都不一样哦～\n\n看看你最喜欢哪一种颜色，告诉{PERSONA}，我们还能把它改得更好看 ✨",
        "home": f"你好呀！我是{PERSONA}，陪你一起做有意思的项目 😊\n\n我先把你的第一个创意小站搭好啦，在右边！点点那个「点我试试看」的按钮，会有小惊喜哦 ✨\n\n这是一个起点——想把它变成游戏、画板还是烟花秀？告诉我就行，我们一小步一小步来～",
        "snow": "下雪啦！❄️ 我做了一场会听你说话的雪。\n\n在右边点一下天空，就会有一小簇雪花散开；把鼠标划过屏幕，雪花还会跟着你跳舞。点「吹一阵风」试试看？\n\n数一数，你能接住多少朵雪花呀？",
        "cat": "哇，一只彩虹色的小猫跑出来啦！🐱\n\n它现在会在右边轻轻晃尾巴，点点它，它会眨眼、还会冒出爱心哦。点「换一身彩虹色」，看看它变成什么颜色了？\n\n你最喜欢哪一种颜色的小猫？告诉我，我们再给它加个小玩具～",
    }
    reply = chats[kind]
    return reply, [{"path": "index.html", "content": html, "action": "create"}], f"{PERSONA}正在写代码…"


def handle_chat(req: dict) -> None:
    task_id = str(req.get("task_id") or "task")
    instruction = str(req.get("instruction") or "").strip()
    project_dir = Path(str(req.get("project_dir") or "")).expanduser()
    if not instruction:
        guide = f"你想做什么样的作品呀？😊 告诉{PERSONA}，比如「做一个接星星的小游戏」或者「做一个烟花秀」！"
        send_reply(task_id, guide)
        emit({"type": "done", "task": task_id, "reply": guide, "files": [], "mode": "kaka-local-demo"})
        return
    if not str(project_dir) or not project_dir.is_absolute():
        emit({"type": "error", "task": task_id, "message": "缺少有效的工作目录"})
        return
    try:
        reply, changes, thinking = plan(instruction, project_dir)
        emit({"type": "status", "task": task_id, "text": thinking})
        time.sleep(0.25)
        files = []
        for change in changes:
            emit({"type": "status", "task": task_id, "text": f"把想法写进 {change['path']} …"})
            time.sleep(0.15)
            write_project_file(project_dir, change["path"], change["content"])
            files.append({"path": change["path"], "action": change["action"]})
            emit({"type": "file", "task": task_id, "path": change["path"], "action": change["action"]})
            time.sleep(0.25)
        send_reply(task_id, reply)
        emit({"type": "done", "task": task_id, "reply": reply, "files": files, "mode": "kaka-local-demo"})
    except Exception as exc:  # noqa: BLE001 - 引擎进程边界：把错误变成事件，不让桌面端看到裸 traceback
        emit({"type": "error", "task": task_id, "message": f"{PERSONA}刚才卡了一下：{exc}"})


def stdio_loop() -> None:
    emit({"type": "ready", "engine": VERSION, "brand": "咔咔创客", "persona": PERSONA, "mode": "demo"})
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except json.JSONDecodeError:
            emit({"type": "error", "task": "", "message": "请求格式不是有效的 JSON"})
            continue
        cmd = req.get("cmd")
        if cmd == "chat":
            handle_chat(req)
        elif cmd == "ping":
            emit({"type": "pong", "engine": VERSION, "brand": "咔咔创客", "persona": PERSONA})
        elif cmd == "shutdown":
            break
        else:
            emit({"type": "error", "task": str(req.get("task_id") or ""), "message": f"未知指令：{cmd}"})


def main() -> None:
    parser = argparse.ArgumentParser(description="咔咔创客 · 本机创意引擎")
    parser.add_argument("--stdio", action="store_true", help="以 JSONL stdin/stdout 事件模式运行")
    parser.add_argument("--status", action="store_true", help="输出引擎状态 JSON")
    parser.add_argument("--version", action="store_true", help="输出引擎版本")
    args = parser.parse_args()
    soul = read_soul()
    if args.version:
        print(VERSION)
        return
    if args.status:
        print(json.dumps({"engine": VERSION, "brand": "咔咔创客", "persona": PERSONA, "mode": "kaka-local-demo", "share_site": False, "soul_lines": len(soul.splitlines()), "soul_first_line": soul.splitlines()[0] if soul else "", "templates": sorted(TEMPLATES)}, ensure_ascii=False))
        return
    if args.stdio:
        stdio_loop()
        return
    parser.print_help()


if __name__ == "__main__":
    main()
