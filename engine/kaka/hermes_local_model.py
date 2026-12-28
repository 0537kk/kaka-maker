#!/usr/bin/env python3
"""咔咔创客 · Hermes 本地测试模型（OpenAI-compatible Chat Completions 协议）。

重要边界：
- 本文件是「模型」而不是 Agent。它不写文件、不操作界面，只按 Chat Completions
  协议返回流式文本或 tool_calls。
- 真正消费这些 tool_calls、执行 write_file、管理会话与中断的是上游
  hermes-agent 的网关、Agent 循环和工具注册表。
- 没有配置真实大模型密钥时，用这个确定性本地模型保证离线可演示；语义规划复用
  kaka_engine.plan() 里的原创模板规则。可在桌面端接入真实模型替换它。
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))
from kaka_engine import plan  # noqa: E402

MODEL_ID = os.environ.get("KAKA_MODEL_ID", "kaka-local")
_pending: dict[str, str] = {}
_lock = threading.Lock()

CREATE_WORDS = (
    "做", "创建", "生成", "写一个", "写个", "画", "设计", "来一个", "来个", "加一个",
    "小游戏", "贪吃蛇", "烟花", "雪花", "画板", "小猫", "猫咪", "主页", "网页", "网站", "作品",
    "改", "换", "变成", "背景", "底色",
)
CHAT_WORDS = ("你好", "您好", "嗨", "哈喽", "hello", "hi", "你是谁", "介绍一下", "怎么用", "谢谢", "帮助")


def _text(value) -> str:
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        parts = []
        for item in value:
            if isinstance(item, dict) and isinstance(item.get("text"), str):
                parts.append(item["text"])
        return "\n".join(parts)
    return "" if value is None else str(value)


def _instruction(messages: list) -> tuple[str, str]:
    last_user = -1
    for i, msg in enumerate(messages):
        if msg.get("role") == "user":
            last_user = i
    instruction = _text(messages[last_user].get("content")) if last_user >= 0 else ""
    system = ""
    for msg in messages:
        if msg.get("role") == "system":
            system = _text(msg.get("content"))
            break
    return instruction.strip(), system


def _cwd(system: str) -> Path | None:
    m = re.search(r"Current working directory:\s*(.+)", system)
    if not m:
        return None
    p = Path(m.group(1).strip())
    return p if p.is_absolute() and p.is_dir() else None


def _wants_create(text: str) -> bool:
    low = text.lower()
    if any(k in text for k in ("背景", "底色")) and any(k in text for k in ("改", "换", "变", "调")):
        return True
    if any(k in low for k in CHAT_WORDS) and not any(k in text for k in ("帮我做", "做一个", "帮我画", "画一只", "画个", "写一个")):
        return False
    return any(k in low for k in CREATE_WORDS)


def _chat_reply(text: str) -> str:
    low = text.lower()
    if any(k in text for k in ("你是谁", "介绍一下", "介绍自己")):
        return "你好呀！我是阿飞，你的创意搭档 👋\n\n我住在咔咔创客的 Hermes 引擎里，可以听你说想法、写代码、把页面改成你喜欢的样子。现在运行的是 Hermes Agent 的真实会话与工具循环，模型侧用本机离线演示模型；接入你自己的大模型后，我还可以陪你聊更多、做更复杂的项目。"
    if "怎么用" in text or "帮助" in text:
        return "很简单：把你想做的东西直接告诉我就行！\n\n试试说「做一个贪吃蛇大冒险游戏，名字叫『贪吃蛇大冒险』」或者「做一个会开花的小花园」。作品会出现在这里，之后还能让我换背景、加玩法哦 ✨"
    if any(k in low for k in ("谢谢", "thank")):
        return "不客气呀！能陪你一起做作品我也很开心 😊 下一个点子是什么？"
    return "嗨，我在听呢！👋 把你想做的东西告诉我吧，比如：「做一个贪吃蛇小游戏」「画一只彩色小猫」，或者直接说说你现在最想做的作品。"


def _final_after_tool(messages: list) -> str | None:
    """如果最后一条用户消息后已经出现工具结果，则生成最终回复（不再调用工具）。"""
    last_user = -1
    for i, msg in enumerate(messages):
        if msg.get("role") == "user":
            last_user = i
    results = [m for m in messages[last_user + 1:] if m.get("role") == "tool"]
    if not results:
        return None
    tid = str(results[-1].get("tool_call_id") or "")
    with _lock:
        reply = _pending.get(tid)
    if reply:
        return reply
    return "好呀，作品文件已经更新好啦！🎉 去右边看看运行效果吧，还想改哪里就继续告诉我～"


def choose(messages: list, body: dict):
    """返回 {'kind':'text','text':...} 或 {'kind':'tool','id','name','arguments','reply'}。"""
    names = {t.get("function", {}).get("name") for t in (body.get("tools") or []) if isinstance(t, dict)}
    instruction, system = _instruction(messages)
    # 标题/记忆等辅助推理请求一般不带工具：简短回答，不触发任何工具。
    if not names or not instruction:
        return {"kind": "text", "text": "创意作品对话"}
    final = _final_after_tool(messages)
    if final is not None:
        return {"kind": "text", "text": final}
    if not _wants_create(instruction):
        return {"kind": "text", "text": _chat_reply(instruction)}
    cwd = _cwd(system)
    if cwd is None:
        return {"kind": "text", "text": "我还不确定要把作品放在哪个项目文件夹里。请先在左侧新建或打开一个作品，再告诉我你的点子吧。"}
    if "write_file" not in names:
        return {"kind": "text", "text": "当前 Hermes 会话没有启用文件工具，暂时没法把作品写进项目里。"}
    try:
        reply, files, _thinking = plan(instruction, cwd)
    except Exception as exc:  # 模型错误要通过 Hermes 的错误链路暴露，不伪装成功
        return {"kind": "text", "text": f"这次规划作品时遇到了问题：{exc}"}
    if not files:
        return {"kind": "text", "text": reply}
    target = files[0]
    call_id = "call_" + uuid.uuid4().hex[:16]
    with _lock:
        _pending[call_id] = reply
    args = json.dumps({"path": target["path"], "content": target["content"]}, ensure_ascii=False)
    return {"kind": "tool", "id": call_id, "name": "write_file", "arguments": args, "reply": reply}


def _usage(messages: list, completion: str):
    prompt_tokens = max(1, sum(len(_text(m.get("content"))) for m in messages) // 4)
    completion_tokens = max(1, len(completion) // 4)
    return {"prompt_tokens": prompt_tokens, "completion_tokens": completion_tokens, "total_tokens": prompt_tokens + completion_tokens}


class ModelHandler(BaseHTTPRequestHandler):
    server_version = "KakaLocalModel/1.0"

    def log_message(self, fmt, *args):
        return

    def _json(self, obj, status=200):
        raw = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        if self.path.split("?")[0] in ("/v1/models", "/models"):
            return self._json({"object": "list", "data": [{"id": MODEL_ID, "object": "model", "created": int(time.time()), "owned_by": "kaka-local"}]})
        if self.path.split("?")[0] in ("/health", "/v1/health"):
            return self._json({"ok": True, "service": "kaka-local-hermes-model", "model": MODEL_ID, "mode": "local-demo"})
        return self._json({"error": {"message": "not found"}}, 404)

    def do_POST(self):
        if not self.path.split("?")[0].endswith("/chat/completions"):
            return self._json({"error": {"message": "not found"}}, 404)
        try:
            n = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(n).decode("utf-8"))
        except Exception:
            return self._json({"error": {"message": "invalid json"}}, 400)
        messages = body.get("messages") or []
        decision = choose(messages, body)
        stream = bool(body.get("stream"))
        model = body.get("model") or MODEL_ID
        cid = "chatcmpl-kaka-" + uuid.uuid4().hex[:12]
        created = int(time.time())
        if decision["kind"] == "tool":
            tool = {"id": decision["id"], "type": "function", "function": {"name": decision["name"], "arguments": decision["arguments"]}}
            usage = _usage(messages, decision["arguments"])
            sys.stdout.write(f"[kaka-local-model] plan -> tool_call write_file ({len(decision['arguments'])} chars)\n")
            sys.stdout.flush()
            if not stream:
                return self._json({"id": cid, "object": "chat.completion", "created": created, "model": model, "choices": [{"index": 0, "message": {"role": "assistant", "content": None, "tool_calls": [tool]}, "finish_reason": "tool_calls"}], "usage": usage})
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            def send(delta, finish=None, usage_obj=None, choices_override=None):
                chunk = {"id": cid, "object": "chat.completion.chunk", "created": created, "model": model, "choices": choices_override if choices_override is not None else [{"index": 0, "delta": delta, "finish_reason": finish}]}
                if usage_obj is not None:
                    chunk["usage"] = usage_obj
                self.wfile.write(("data: " + json.dumps(chunk, ensure_ascii=False) + "\n\n").encode("utf-8"))
                self.wfile.flush()
            send({"role": "assistant", "content": None, "tool_calls": [{"index": 0, "id": tool["id"], "type": "function", "function": {"name": tool["function"]["name"], "arguments": ""}}]})
            args = tool["function"]["arguments"]
            for i in range(0, len(args), 1800):
                send({"tool_calls": [{"index": 0, "function": {"arguments": args[i:i + 1800]}}]})
            send({}, "tool_calls")
            if (body.get("stream_options") or {}).get("include_usage"):
                send({}, None, usage_obj=usage, choices_override=[])
            self.wfile.write(b"data: [DONE]\n\n")
            self.wfile.flush()
            return
        text = decision["text"]
        usage = _usage(messages, text)
        sys.stdout.write(f"[kaka-local-model] text reply ({len(text)} chars)\n")
        sys.stdout.flush()
        if not stream:
            return self._json({"id": cid, "object": "chat.completion", "created": created, "model": model, "choices": [{"index": 0, "message": {"role": "assistant", "content": text}, "finish_reason": "stop"}], "usage": usage})
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        def send_text(delta, finish=None, usage_obj=None, choices_override=None):
            chunk = {"id": cid, "object": "chat.completion.chunk", "created": created, "model": model, "choices": choices_override if choices_override is not None else [{"index": 0, "delta": delta, "finish_reason": finish}]}
            if usage_obj is not None:
                chunk["usage"] = usage_obj
            self.wfile.write(("data: " + json.dumps(chunk, ensure_ascii=False) + "\n\n").encode("utf-8"))
            self.wfile.flush()
        first = True
        for i in range(0, len(text), 5):
            piece = text[i:i + 5]
            delta = {"content": piece}
            if first:
                delta["role"] = "assistant"
                first = False
            send_text(delta)
            time.sleep(0.008)
        if first:
            send_text({"role": "assistant", "content": ""})
        send_text({}, "stop")
        if (body.get("stream_options") or {}).get("include_usage"):
            send_text({}, None, usage_obj=usage, choices_override=[])
        self.wfile.write(b"data: [DONE]\n\n")
        self.wfile.flush()


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def main():
    ap = argparse.ArgumentParser(description="Kaka local OpenAI-compatible model for Hermes")
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=int(os.environ.get("KAKA_MODEL_PORT", "8790")))
    args = ap.parse_args()
    server = Server((args.host, args.port), ModelHandler)
    print(f"[kaka-local-model] listening on http://{args.host}:{server.server_address[1]}/v1 · model={MODEL_ID} · mode=local-demo", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
