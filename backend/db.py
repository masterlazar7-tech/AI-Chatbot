"""SQLite storage for conversations and messages."""
from __future__ import annotations

import json
import sqlite3
import time
import uuid
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator

import os

# Electron passes NOVA_DATA_DIR (the app's user-data folder); running by hand uses backend/data.
DATA_DIR = Path(os.environ.get("NOVA_DATA_DIR") or Path(__file__).resolve().parent / "data")
DB_PATH = DATA_DIR / "chat.db"

SCHEMA = """
CREATE TABLE IF NOT EXISTS conversations (
    id          TEXT PRIMARY KEY,
    title       TEXT NOT NULL,
    created_at  REAL NOT NULL,
    updated_at  REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    role            TEXT NOT NULL,          -- 'user' | 'assistant'
    text            TEXT NOT NULL,          -- what the UI shows
    thinking        TEXT NOT NULL DEFAULT '',
    content_json    TEXT NOT NULL,          -- exact content blocks replayed to the API
    model           TEXT NOT NULL DEFAULT '',
    stop_reason     TEXT NOT NULL DEFAULT '',
    created_at      REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, id);
"""


@contextmanager
def connect() -> Iterator[sqlite3.Connection]:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


def init() -> None:
    with connect() as c:
        c.executescript(SCHEMA)


# ---------- conversations ----------

def list_conversations() -> list[dict[str, Any]]:
    with connect() as c:
        rows = c.execute(
            "SELECT id, title, created_at, updated_at FROM conversations ORDER BY updated_at DESC"
        ).fetchall()
    return [dict(r) for r in rows]


def get_conversation(conv_id: str) -> dict[str, Any] | None:
    with connect() as c:
        r = c.execute("SELECT * FROM conversations WHERE id = ?", (conv_id,)).fetchone()
    return dict(r) if r else None


def create_conversation(title: str = "new-chat") -> dict[str, Any]:
    now = time.time()
    conv = {"id": uuid.uuid4().hex, "title": title, "created_at": now, "updated_at": now}
    with connect() as c:
        c.execute(
            "INSERT INTO conversations (id, title, created_at, updated_at) VALUES (:id, :title, :created_at, :updated_at)",
            conv,
        )
    return conv


def rename_conversation(conv_id: str, title: str) -> None:
    with connect() as c:
        c.execute("UPDATE conversations SET title = ? WHERE id = ?", (title, conv_id))


def touch_conversation(conv_id: str) -> None:
    with connect() as c:
        c.execute("UPDATE conversations SET updated_at = ? WHERE id = ?", (time.time(), conv_id))


def delete_conversation(conv_id: str) -> None:
    with connect() as c:
        c.execute("DELETE FROM conversations WHERE id = ?", (conv_id,))


# ---------- messages ----------

def _row_to_message(r: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": r["id"],
        "role": r["role"],
        "text": r["text"],
        "thinking": r["thinking"],
        "model": r["model"],
        "stop_reason": r["stop_reason"],
        "created_at": r["created_at"],
    }


def list_messages(conv_id: str) -> list[dict[str, Any]]:
    with connect() as c:
        rows = c.execute(
            "SELECT * FROM messages WHERE conversation_id = ? ORDER BY id", (conv_id,)
        ).fetchall()
    return [_row_to_message(r) for r in rows]


def api_history(conv_id: str) -> list[dict[str, Any]]:
    """Conversation history in Messages API shape, content blocks replayed unchanged."""
    with connect() as c:
        rows = c.execute(
            "SELECT role, content_json FROM messages WHERE conversation_id = ? ORDER BY id", (conv_id,)
        ).fetchall()
    return [{"role": r["role"], "content": json.loads(r["content_json"])} for r in rows]


def add_message(
    conv_id: str,
    role: str,
    text: str,
    content: list[dict[str, Any]],
    thinking: str = "",
    model: str = "",
    stop_reason: str = "",
) -> dict[str, Any]:
    now = time.time()
    with connect() as c:
        cur = c.execute(
            "INSERT INTO messages (conversation_id, role, text, thinking, content_json, model, stop_reason, created_at)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (conv_id, role, text, thinking, json.dumps(content), model, stop_reason, now),
        )
        c.execute("UPDATE conversations SET updated_at = ? WHERE id = ?", (now, conv_id))
        row = c.execute("SELECT * FROM messages WHERE id = ?", (cur.lastrowid,)).fetchone()
    return _row_to_message(row)


def get_message(msg_id: int) -> dict[str, Any] | None:
    with connect() as c:
        r = c.execute("SELECT * FROM messages WHERE id = ?", (msg_id,)).fetchone()
    if not r:
        return None
    m = _row_to_message(r)
    m["conversation_id"] = r["conversation_id"]
    return m


def delete_messages_from(conv_id: str, msg_id: int) -> None:
    """Delete a message and everything after it (used for regenerate / edit)."""
    with connect() as c:
        c.execute("DELETE FROM messages WHERE conversation_id = ? AND id >= ?", (conv_id, msg_id))
