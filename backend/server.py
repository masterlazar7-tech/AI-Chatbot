"""Nova Chat backend: a local FastAPI server that streams Claude replies to the Electron app.

Run directly:  python server.py --port 8765
(The Electron app starts this for you.)
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import re
from pathlib import Path
from typing import Any, AsyncIterator, Literal, Optional

import anthropic
from dotenv import load_dotenv
from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

import db

load_dotenv(Path(__file__).resolve().parent / ".env")
# An empty ANTHROPIC_API_KEY= line would shadow an `ant auth login` profile, so drop it.
if os.environ.get("ANTHROPIC_API_KEY", None) == "":
    del os.environ["ANTHROPIC_API_KEY"]

# Models offered in the UI. The first one is the default.
MODELS: dict[str, dict[str, Any]] = {
    "claude-opus-5-5": {"label": "Claude Opus 5.5", "fallbacks": True},
    "claude-sonnet-5-5": {"label": "Claude Sonnet 5.5", "fallbacks": True},
    "claude-haiku-5-5": {"label": "Claude Haiku 5.5", "fallbacks": False},  # no server-side fallback on Haiku
}
DEFAULT_MODEL = "claude-opus-5-5"
EFFORTS = ("low", "medium", "high", "xhigh", "max")
DEFAULT_SYSTEM = (
    "You are Nova, a helpful, knowledgeable and friendly AI assistant running in a desktop chat app. "
    "Answer clearly. Use Markdown (headings, lists, tables, fenced code blocks with a language tag) "
    "when it makes the answer easier to read."
)
FALLBACK_BETA = "server-side-fallback-2026-07-01"
MAX_TOKENS = 64000

# Shared secret set by Electron so other local programs / web pages cannot use this server.
APP_TOKEN = os.environ.get("NOVA_TOKEN", "")

app = FastAPI(title="Nova Chat backend")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],  # the renderer is loaded from file:// (origin "null"); the token guards access
    allow_methods=["*"],
    allow_headers=["*"],
)

db.init()

_client: anthropic.AsyncAnthropic | None = None


def get_client() -> anthropic.AsyncAnthropic:
    """Created lazily: credentials come from ANTHROPIC_API_KEY (env or backend/.env) or `ant auth login`."""
    global _client
    if _client is None:
        _client = anthropic.AsyncAnthropic()
    return _client


def check_token(x_nova_token: Optional[str] = Header(default=None)) -> None:
    if APP_TOKEN and x_nova_token != APP_TOKEN:
        raise HTTPException(status_code=401, detail="Bad app token")


# ---------- request bodies ----------

class NewConversation(BaseModel):
    title: str = "new-chat"


class RenameConversation(BaseModel):
    title: str = Field(min_length=1, max_length=100)


class ChatRequest(BaseModel):
    text: str = ""
    model: str = DEFAULT_MODEL
    effort: Literal["low", "medium", "high", "xhigh", "max"] = "medium"
    system_prompt: str = ""
    show_thinking: bool = True
    # Delete this message and everything after it first (regenerate / edit).
    replace_from: Optional[int] = None


# ---------- helpers ----------

def channel_name(text: str) -> str:
    """Turn the first user message into a short channel-style title, e.g. 'explain-quantum-computing'."""
    words = re.findall(r"[A-Za-z0-9]+", text.lower())[:5]
    name = "-".join(words)[:40].strip("-")
    return name or "chat"


def sse(event: dict[str, Any]) -> str:
    return f"data: {json.dumps(event)}\n\n"


def friendly_error(e: Exception) -> str:
    if isinstance(e, anthropic.AuthenticationError) or "authentication method" in str(e):
        return ("Not signed in to the Claude API. Run `ant auth login`, or put ANTHROPIC_API_KEY=... "
                "in backend/.env, then restart the app.")
    if isinstance(e, anthropic.PermissionDeniedError):
        return "Your API credentials do not have access to this model."
    if isinstance(e, anthropic.NotFoundError):
        return "Model not found. Pick another model in Settings."
    if isinstance(e, anthropic.RateLimitError):
        return "Rate limited by the API. Wait a moment and try again."
    if isinstance(e, anthropic.BadRequestError):
        return f"The API rejected the request: {e.message}"
    if isinstance(e, anthropic.APIStatusError):
        return f"API error ({e.status_code}): {e.message}"
    if isinstance(e, anthropic.APIConnectionError):
        return "Could not reach the Claude API. Check your internet connection."
    if isinstance(e, anthropic.AnthropicError):
        return f"{e}. Run `ant auth login` or set ANTHROPIC_API_KEY in backend/.env."
    return f"Unexpected error: {e}"


# ---------- routes ----------

@app.get("/api/health")
async def health() -> dict[str, Any]:
    return {
        "ok": True,
        "models": [{"id": k, "label": v["label"]} for k, v in MODELS.items()],
        "default_model": DEFAULT_MODEL,
        "efforts": EFFORTS,
        "default_system": DEFAULT_SYSTEM,
    }


@app.get("/api/conversations", dependencies=[Depends(check_token)])
async def conversations() -> list[dict[str, Any]]:
    return db.list_conversations()


@app.post("/api/conversations", dependencies=[Depends(check_token)])
async def create_conversation(body: NewConversation) -> dict[str, Any]:
    return db.create_conversation(body.title)


@app.patch("/api/conversations/{conv_id}", dependencies=[Depends(check_token)])
async def rename_conversation(conv_id: str, body: RenameConversation) -> dict[str, Any]:
    if not db.get_conversation(conv_id):
        raise HTTPException(404, "Conversation not found")
    db.rename_conversation(conv_id, body.title.strip())
    return db.get_conversation(conv_id)  # type: ignore[return-value]


@app.delete("/api/conversations/{conv_id}", dependencies=[Depends(check_token)])
async def delete_conversation(conv_id: str) -> dict[str, bool]:
    db.delete_conversation(conv_id)
    return {"ok": True}


@app.get("/api/conversations/{conv_id}/messages", dependencies=[Depends(check_token)])
async def messages(conv_id: str) -> list[dict[str, Any]]:
    if not db.get_conversation(conv_id):
        raise HTTPException(404, "Conversation not found")
    return db.list_messages(conv_id)


@app.post("/api/conversations/{conv_id}/chat", dependencies=[Depends(check_token)])
async def chat(conv_id: str, body: ChatRequest) -> StreamingResponse:
    conv = db.get_conversation(conv_id)
    if not conv:
        raise HTTPException(404, "Conversation not found")
    if body.model not in MODELS:
        raise HTTPException(400, f"Unknown model {body.model}")

    if body.replace_from is not None:
        msg = db.get_message(body.replace_from)
        if not msg or msg["conversation_id"] != conv_id:
            raise HTTPException(404, "Message not found")
        db.delete_messages_from(conv_id, body.replace_from)

    text = body.text.strip()
    user_msg = None
    if text:
        user_msg = db.add_message(conv_id, "user", text, [{"type": "text", "text": text}])

    history = db.api_history(conv_id)
    if not history or history[-1]["role"] != "user":
        raise HTTPException(400, "Nothing to reply to")

    new_title = None
    if conv["title"] == "new-chat" and user_msg is not None:
        new_title = channel_name(text)
        db.rename_conversation(conv_id, new_title)

    return StreamingResponse(
        stream_reply(conv_id, body, history, user_msg, new_title),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


async def stream_reply(
    conv_id: str,
    body: ChatRequest,
    history: list[dict[str, Any]],
    user_msg: dict[str, Any] | None,
    new_title: str | None,
) -> AsyncIterator[str]:
    if user_msg:
        yield sse({"type": "user_message", "message": user_msg})
    if new_title:
        yield sse({"type": "title", "title": new_title})

    params: dict[str, Any] = {
        "model": body.model,
        "max_tokens": MAX_TOKENS,
        "system": body.system_prompt.strip() or DEFAULT_SYSTEM,
        "messages": history,
        "thinking": {"type": "adaptive", "display": "summarized" if body.show_thinking else "omitted"},
        "output_config": {"effort": body.effort},
        "cache_control": {"type": "ephemeral"},  # caches the growing conversation prefix
    }
    if MODELS[body.model]["fallbacks"]:
        # If a safety classifier declines, the API retries on a suitable fallback model in the same call.
        params["betas"] = [FALLBACK_BETA]
        params["fallbacks"] = "default"

    text_parts: list[str] = []
    thinking_parts: list[str] = []
    try:
        async with get_client().beta.messages.stream(**params) as stream:
            async for event in stream:
                if event.type == "content_block_start":
                    block_type = event.content_block.type
                    if block_type == "thinking":
                        yield sse({"type": "thinking_start"})
                    elif block_type == "fallback":
                        yield sse({"type": "notice", "text": "Switched to a fallback model for this reply."})
                elif event.type == "content_block_delta":
                    if event.delta.type == "thinking_delta":
                        thinking_parts.append(event.delta.thinking)
                        yield sse({"type": "thinking", "text": event.delta.thinking})
                    elif event.delta.type == "text_delta":
                        text_parts.append(event.delta.text)
                        yield sse({"type": "text", "text": event.delta.text})
            final = await stream.get_final_message()
    except asyncio.CancelledError:
        # User pressed Stop (client disconnected). Keep what was written, as plain text.
        partial = "".join(text_parts).strip()
        if partial:
            db.add_message(conv_id, "assistant", partial + "\n\n*(stopped)*",
                           [{"type": "text", "text": partial}], "".join(thinking_parts),
                           body.model, "stopped")
        raise
    except Exception as e:  # noqa: BLE001 - report every failure to the UI
        yield sse({"type": "error", "error": friendly_error(e)})
        return

    # Replay the content blocks unchanged on the next turn (thinking signatures included).
    content = [block.to_dict() for block in final.content]
    text = "".join(b.text for b in final.content if b.type == "text").strip()
    thinking = "".join(b.thinking for b in final.content if b.type == "thinking" and b.thinking)

    if final.stop_reason == "refusal":
        reason = ""
        details = getattr(final, "stop_details", None)
        if details and getattr(details, "explanation", None):
            reason = f" ({details.explanation})"
        text = (text + "\n\n" if text else "") + f"*The model declined to answer this request{reason}.*"
    elif final.stop_reason == "max_tokens":
        text += "\n\n*(reply cut off: maximum length reached)*"

    if not any(b.get("type") == "text" and b.get("text") for b in content):
        # An assistant turn must not be empty when replayed.
        content.append({"type": "text", "text": text or "(no reply)"})

    saved = db.add_message(conv_id, "assistant", text, content, thinking,
                           final.model, final.stop_reason or "")
    yield sse({"type": "done", "message": saved})


def main() -> None:
    import uvicorn

    parser = argparse.ArgumentParser()
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    args = parser.parse_args()
    uvicorn.run(app, host=args.host, port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
