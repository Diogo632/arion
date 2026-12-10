"""Banco SQLite local (server/data/airon.db): mensagens, feedback, estatísticas e cache de embeddings.

O cofre do Obsidian guarda o que é legível (memórias e conversas); este banco guarda o que é
operacional (ids de mensagem, vetores, contadores) e pode ser apagado sem perder memórias.
"""
from __future__ import annotations

import datetime as dt
import json
import sqlite3
import threading
import unicodedata
from pathlib import Path

import numpy as np

SCHEMA = """
CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL,
    role TEXT NOT NULL,
    text TEXT NOT NULL,
    created_at TEXT NOT NULL,
    meta TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, created_at);
CREATE TABLE IF NOT EXISTS feedback (
    message_id TEXT PRIMARY KEY,
    rating INTEGER NOT NULL,
    comment TEXT,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS memory_stats (
    path TEXT PRIMARY KEY,
    used INTEGER NOT NULL DEFAULT 0,
    helpful INTEGER NOT NULL DEFAULT 0,
    unhelpful INTEGER NOT NULL DEFAULT 0,
    last_used TEXT
);
CREATE TABLE IF NOT EXISTS embeddings (
    hash TEXT PRIMARY KEY,
    vec BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS state (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS attachments (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    path TEXT NOT NULL,
    kind TEXT NOT NULL,
    text TEXT,
    gemini_uri TEXT,
    gemini_mime TEXT,
    gemini_name TEXT,
    expires_at TEXT,
    created_at TEXT NOT NULL
);
"""

SCHEMA_EXTRA = """
CREATE TABLE IF NOT EXISTS conversation_meta (
    conversation_id TEXT PRIMARY KEY,
    title TEXT
);
CREATE TABLE IF NOT EXISTS projects (
    name TEXT PRIMARY KEY,
    instructions TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS changes (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    entity TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    op TEXT NOT NULL,
    at TEXT NOT NULL,
    origin TEXT NOT NULL DEFAULT 'pc'
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_changes_entity ON changes(entity, entity_id);
CREATE TABLE IF NOT EXISTS memory_state (
    id TEXT PRIMARY KEY,
    path TEXT NOT NULL,
    fingerprint TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS search_hidden (
    message_id TEXT PRIMARY KEY,
    reason TEXT NOT NULL,
    kept TEXT,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS conversation_summaries (
    conversation_id TEXT PRIMARY KEY,
    summary TEXT NOT NULL,
    last_rowid INTEGER NOT NULL,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS signals (
    message_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    value REAL NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (message_id, kind)
);
CREATE TABLE IF NOT EXISTS doc_text (
    path TEXT PRIMARY KEY,
    mtime REAL NOT NULL,
    size INTEGER NOT NULL,
    text TEXT NOT NULL
);
"""


def _norm(text: str | None) -> str:
    """Minúsculas e sem acentos: a busca acha "cafe" em "Café"."""
    return unicodedata.normalize("NFKD", text or "").encode("ascii", "ignore").decode("ascii").lower()


ATTACHMENT_FIELDS = (
    "id", "name", "mime", "size", "path", "kind", "text", "gemini_uri", "gemini_mime", "gemini_name", "expires_at", "created_at"
)


def now_iso() -> str:
    return dt.datetime.now().isoformat(timespec="seconds")


def utc_stamp() -> str:
    """Momento exato em UTC (para decidir qual alteração é a mais recente entre PC e celular)."""
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="milliseconds")


class Database:
    def __init__(self, path: Path):
        path.parent.mkdir(parents=True, exist_ok=True)
        self.conn = sqlite3.connect(path, check_same_thread=False)
        self.conn.row_factory = sqlite3.Row
        self.lock = threading.RLock()
        self.conn.create_function("norm", 1, _norm, deterministic=True)
        with self.lock:
            self.conn.executescript(SCHEMA + SCHEMA_EXTRA)
            # colunas novas em bancos antigos: conversa fixada e projeto
            cols = {r["name"] for r in self.conn.execute("PRAGMA table_info(conversation_meta)")}
            if "pinned" not in cols:
                self.conn.execute("ALTER TABLE conversation_meta ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0")
            if "project" not in cols:
                self.conn.execute("ALTER TABLE conversation_meta ADD COLUMN project TEXT")
            self.conn.commit()

    def execute(self, sql: str, params: tuple = ()) -> None:
        with self.lock:
            self.conn.execute(sql, params)
            self.conn.commit()

    def query(self, sql: str, params: tuple = ()) -> list[sqlite3.Row]:
        with self.lock:
            return self.conn.execute(sql, params).fetchall()

    # ---------- mensagens ----------
    def add_message(
        self,
        message_id: str,
        conversation_id: str,
        role: str,
        text: str,
        meta: dict | None = None,
        created_at: str | None = None,
        origin: str = "pc",
    ) -> None:
        self.execute(
            "INSERT INTO messages (id, conversation_id, role, text, created_at, meta) VALUES (?, ?, ?, ?, ?, ?)",
            (message_id, conversation_id, role, text, created_at or now_iso(), json.dumps(meta or {}, ensure_ascii=False)),
        )
        self.record_change("message", message_id, origin=origin)

    def history(self, conversation_id: str, limit: int, exclude: list[str] | None = None) -> list[tuple[str, str, str, dict]]:
        skip = set(exclude or [])
        rows = self.query(
            "SELECT id, role, text, meta FROM messages WHERE conversation_id = ? ORDER BY rowid DESC LIMIT ?",
            (conversation_id, limit + len(skip)),
        )
        kept = [r for r in rows if r["id"] not in skip][:limit]
        return [(r["id"], r["role"], r["text"], json.loads(r["meta"] or "{}")) for r in reversed(kept)]

    # ---------- anexos ----------
    def add_attachment(self, att: dict, origin: str = "pc") -> None:
        self.execute(
            f"INSERT INTO attachments ({', '.join(ATTACHMENT_FIELDS)}) VALUES ({', '.join('?' * len(ATTACHMENT_FIELDS))})",
            tuple(att.get(f) for f in ATTACHMENT_FIELDS),
        )
        self.record_change("attachment", att["id"], origin=origin)

    def get_attachment(self, attachment_id: str) -> dict | None:
        rows = self.query("SELECT * FROM attachments WHERE id = ?", (attachment_id,))
        return dict(rows[0]) if rows else None

    def update_attachment(self, attachment_id: str, **fields) -> None:
        cols = [f for f in fields if f in ATTACHMENT_FIELDS and f != "id"]
        if cols:
            self.execute(
                f"UPDATE attachments SET {', '.join(f'{c} = ?' for c in cols)} WHERE id = ?",
                (*[fields[c] for c in cols], attachment_id),
            )

    def messages(self, conversation_id: str) -> list[sqlite3.Row]:
        return self.query(
            "SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at, rowid", (conversation_id,)
        )

    def get_message(self, message_id: str) -> sqlite3.Row | None:
        rows = self.query("SELECT * FROM messages WHERE id = ?", (message_id,))
        return rows[0] if rows else None

    def conversations(self, limit: int = 50, query: str | None = None) -> list[sqlite3.Row]:
        where = ""
        params: list = []
        if query and query.strip():
            like = f"%{_norm(query.strip())}%"
            where = (
                "WHERE m.conversation_id IN (SELECT conversation_id FROM messages WHERE norm(text) LIKE ? "
                "UNION SELECT conversation_id FROM conversation_meta WHERE norm(title) LIKE ?) "
            )
            params = [like, like]
        # fixadas primeiro (sempre aparecem, mesmo antigas), depois as mais recentes
        return self.query(
            "SELECT m.conversation_id AS id, MAX(m.created_at) AS updated_at, COUNT(*) AS n, "
            "(SELECT text FROM messages u WHERE u.conversation_id = m.conversation_id AND u.role = 'user' "
            " ORDER BY u.rowid LIMIT 1) AS first_user, "
            "c.title AS title, COALESCE(c.pinned, 0) AS pinned, c.project AS project "
            f"FROM messages m LEFT JOIN conversation_meta c ON c.conversation_id = m.conversation_id {where}"
            "GROUP BY m.conversation_id ORDER BY COALESCE(c.pinned, 0) DESC, updated_at DESC, MAX(m.rowid) DESC LIMIT ?",
            (*params, limit),
        )

    def _meta_upsert(self, conversation_id: str, column: str, value, origin: str = "pc") -> None:
        self.execute(
            f"INSERT INTO conversation_meta (conversation_id, {column}) VALUES (?, ?) "
            f"ON CONFLICT(conversation_id) DO UPDATE SET {column} = excluded.{column}",
            (conversation_id, value),
        )
        self.record_change("conversation", conversation_id, origin=origin)

    def set_pinned(self, conversation_id: str, pinned: bool, origin: str = "pc") -> None:
        self._meta_upsert(conversation_id, "pinned", 1 if pinned else 0, origin)

    def set_project(self, conversation_id: str, project: str | None, origin: str = "pc") -> None:
        if project:
            with self.lock:
                cur = self.conn.execute(
                    "INSERT OR IGNORE INTO projects (name, instructions, created_at) VALUES (?, '', ?)", (project, now_iso())
                )
                self.conn.commit()
            if cur.rowcount:
                self.record_change("project", project, origin=origin)
        self._meta_upsert(conversation_id, "project", project or None, origin)

    def conversation_project(self, conversation_id: str) -> dict | None:
        rows = self.query(
            "SELECT p.name, p.instructions FROM conversation_meta c JOIN projects p ON p.name = c.project "
            "WHERE c.conversation_id = ?",
            (conversation_id,),
        )
        return {"nome": rows[0]["name"], "instrucoes": rows[0]["instructions"]} if rows else None

    # ---------- projetos ----------
    def projects(self) -> list[dict]:
        rows = self.query(
            "SELECT p.name, p.instructions, (SELECT COUNT(*) FROM conversation_meta c WHERE c.project = p.name "
            " AND c.conversation_id IN (SELECT conversation_id FROM messages)) AS n FROM projects p ORDER BY p.name"
        )
        return [{"nome": r["name"], "instrucoes": r["instructions"], "conversas": r["n"]} for r in rows]

    def save_project(self, name: str, instructions: str | None = None, new_name: str | None = None, origin: str = "pc") -> None:
        moved: list[str] = []
        with self.lock:
            self.conn.execute(
                "INSERT OR IGNORE INTO projects (name, instructions, created_at) VALUES (?, '', ?)", (name, now_iso())
            )
            if instructions is not None:
                self.conn.execute("UPDATE projects SET instructions = ? WHERE name = ?", (instructions, name))
            if new_name and new_name != name:
                if self.conn.execute("SELECT 1 FROM projects WHERE name = ?", (new_name,)).fetchone():
                    raise ValueError("Já existe um projeto com esse nome.")
                moved = [r[0] for r in self.conn.execute("SELECT conversation_id FROM conversation_meta WHERE project = ?", (name,))]
                self.conn.execute("UPDATE projects SET name = ? WHERE name = ?", (new_name, name))
                self.conn.execute("UPDATE conversation_meta SET project = ? WHERE project = ?", (new_name, name))
            self.conn.commit()
        # renomear = o nome antigo some e o novo aparece (o projeto é identificado pelo nome)
        if new_name and new_name != name:
            self.record_change("project", name, "delete", origin)
            self.record_change("project", new_name, origin=origin)
            for cid in moved:
                self.record_change("conversation", cid, origin=origin)
        else:
            self.record_change("project", name, origin=origin)

    def delete_project(self, name: str, origin: str = "pc") -> bool:
        """Apaga o projeto; as conversas dele continuam, só saem do projeto."""
        with self.lock:
            moved = [r[0] for r in self.conn.execute("SELECT conversation_id FROM conversation_meta WHERE project = ?", (name,))]
            cur = self.conn.execute("DELETE FROM projects WHERE name = ?", (name,))
            self.conn.execute("UPDATE conversation_meta SET project = NULL WHERE project = ?", (name,))
            self.conn.commit()
            existed = cur.rowcount > 0
        if existed:
            self.record_change("project", name, "delete", origin)
            for cid in moved:
                self.record_change("conversation", cid, origin=origin)
        return existed

    def set_conversation_title(self, conversation_id: str, title: str, origin: str = "pc") -> None:
        self.execute(
            "INSERT INTO conversation_meta (conversation_id, title) VALUES (?, ?) "
            "ON CONFLICT(conversation_id) DO UPDATE SET title = excluded.title",
            (conversation_id, title),
        )
        self.record_change("conversation", conversation_id, origin=origin)

    def delete_conversation(self, conversation_id: str, origin: str = "pc") -> None:
        self.record_change("conversation", conversation_id, "delete", origin)  # o celular apaga ela inteira também
        with self.lock:
            self.conn.execute(
                "DELETE FROM feedback WHERE message_id IN (SELECT id FROM messages WHERE conversation_id = ?)",
                (conversation_id,),
            )
            self.conn.execute("DELETE FROM messages WHERE conversation_id = ?", (conversation_id,))
            self.conn.execute("DELETE FROM conversation_meta WHERE conversation_id = ?", (conversation_id,))
            self.conn.execute("DELETE FROM conversation_summaries WHERE conversation_id = ?", (conversation_id,))
            self.conn.execute("DELETE FROM state WHERE key = ?", (f"reflected:{conversation_id}",))
            self.conn.commit()

    def last_message(self, conversation_id: str) -> sqlite3.Row | None:
        rows = self.query(
            "SELECT * FROM messages WHERE conversation_id = ? ORDER BY rowid DESC LIMIT 1", (conversation_id,)
        )
        return rows[0] if rows else None

    def previous_user_message(self, message_id: str) -> sqlite3.Row | None:
        rows = self.query(
            "SELECT * FROM messages WHERE role = 'user' AND conversation_id = "
            "(SELECT conversation_id FROM messages WHERE id = ?) "
            "AND rowid < (SELECT rowid FROM messages WHERE id = ?) ORDER BY rowid DESC LIMIT 1",
            (message_id, message_id),
        )
        return rows[0] if rows else None

    def delete_messages(self, ids: list[str], origin: str = "pc") -> None:
        with self.lock:
            for message_id in ids:
                self.conn.execute("DELETE FROM messages WHERE id = ?", (message_id,))
                self.conn.execute("DELETE FROM feedback WHERE message_id = ?", (message_id,))
            self.conn.commit()
        for message_id in ids:
            self.record_change("message", message_id, "delete", origin)

    # ---------- feedback ----------
    def get_feedback(self, message_id: str) -> sqlite3.Row | None:
        rows = self.query("SELECT * FROM feedback WHERE message_id = ?", (message_id,))
        return rows[0] if rows else None

    def set_feedback(self, message_id: str, rating: int, comment: str | None, origin: str = "pc") -> None:
        self.execute(
            "INSERT INTO feedback (message_id, rating, comment, created_at) VALUES (?, ?, ?, ?) "
            "ON CONFLICT(message_id) DO UPDATE SET rating = excluded.rating, comment = excluded.comment, "
            "created_at = excluded.created_at",
            (message_id, rating, comment, now_iso()),
        )
        self.record_change("feedback", message_id, origin=origin)

    def feedback_counts(self) -> tuple[int, int]:
        row = self.query("SELECT COUNT(*) AS n, COALESCE(SUM(rating > 0), 0) AS pos FROM feedback")[0]
        return int(row["n"]), int(row["pos"])

    # ---------- estatísticas das memórias ----------
    def bump_memory(self, path: str, used: int = 0, helpful: int = 0, unhelpful: int = 0) -> None:
        self.execute(
            "INSERT INTO memory_stats (path, used, helpful, unhelpful, last_used) VALUES (?, ?, ?, ?, ?) "
            "ON CONFLICT(path) DO UPDATE SET used = used + excluded.used, helpful = helpful + excluded.helpful, "
            "unhelpful = unhelpful + excluded.unhelpful, "
            "last_used = CASE WHEN excluded.used > 0 THEN excluded.last_used ELSE last_used END",
            (path, used, helpful, unhelpful, now_iso()),
        )

    def memory_stats(self, path: str) -> tuple[int, int, int]:
        rows = self.query("SELECT used, helpful, unhelpful FROM memory_stats WHERE path = ?", (path,))
        return (rows[0]["used"], rows[0]["helpful"], rows[0]["unhelpful"]) if rows else (0, 0, 0)

    # ---------- cache de embeddings ----------
    def get_embedding(self, key: str) -> np.ndarray | None:
        rows = self.query("SELECT vec FROM embeddings WHERE hash = ?", (key,))
        return np.frombuffer(rows[0]["vec"], dtype=np.float32) if rows else None

    def put_embedding(self, key: str, vec: np.ndarray) -> None:
        self.execute(
            "INSERT OR REPLACE INTO embeddings (hash, vec) VALUES (?, ?)",
            (key, np.asarray(vec, dtype=np.float32).tobytes()),
        )

    # ---------- registro de alterações (base da sincronização com o celular) ----------
    # Cada coisa criada, alterada ou apagada (conversa, mensagem, memória, projeto, lembrete, personalidade,
    # avaliação, sinal) fica anotada aqui com o momento exato e de onde veio. Só a última alteração de cada item
    # é guardada: a sincronização manda ao celular o estado atual de tudo o que mudou desde a última vez.
    def record_change(self, entity: str, entity_id: str, op: str = "upsert", origin: str = "pc", at: str | None = None) -> None:
        with self.lock:
            # apaga a anotação antiga e grava de novo: o número (seq) novo é sempre maior, então quem já
            # sincronizou antes recebe esta alteração na próxima vez
            self.conn.execute("DELETE FROM changes WHERE entity = ? AND entity_id = ?", (entity, entity_id))
            self.conn.execute(
                "INSERT INTO changes (entity, entity_id, op, at, origin) VALUES (?, ?, ?, ?, ?)",
                (entity, entity_id, op, at or utc_stamp(), origin),
            )
            self.conn.commit()

    def changes_since(self, seq: int, exclude_origin: str | None = None) -> list[dict]:
        rows = self.query(
            "SELECT * FROM changes WHERE seq > ? AND (? IS NULL OR origin <> ?) ORDER BY seq",
            (seq, exclude_origin, exclude_origin),
        )
        return [dict(r) for r in rows]

    def last_change(self, entity: str, entity_id: str) -> dict | None:
        rows = self.query("SELECT * FROM changes WHERE entity = ? AND entity_id = ?", (entity, entity_id))
        return dict(rows[0]) if rows else None

    def memory_states(self) -> dict[str, tuple[str, str]]:
        return {r["id"]: (r["path"], r["fingerprint"]) for r in self.query("SELECT * FROM memory_state")}

    def set_memory_state(self, memory_id: str, path: str | None, fingerprint: str | None) -> None:
        if path is None:
            self.execute("DELETE FROM memory_state WHERE id = ?", (memory_id,))
        else:
            self.execute(
                "INSERT OR REPLACE INTO memory_state (id, path, fingerprint) VALUES (?, ?, ?)", (memory_id, path, fingerprint)
            )

    # ---------- faxina: trocas fora da busca, resumos de conversas antigas, vetores que sobraram ----------
    def hidden_messages(self) -> set[str]:
        return {r["message_id"] for r in self.query("SELECT message_id FROM search_hidden")}

    def hide_from_search(self, message_id: str, reason: str, kept: str | None) -> None:
        """Tira uma troca (pergunta + resposta) da busca. A conversa continua inteira no histórico."""
        self.execute(
            "INSERT OR REPLACE INTO search_hidden (message_id, reason, kept, created_at) VALUES (?, ?, ?, ?)",
            (message_id, reason, kept, now_iso()),
        )

    def summaries(self) -> dict[str, tuple[str, int]]:
        return {r["conversation_id"]: (r["summary"], r["last_rowid"]) for r in self.query("SELECT * FROM conversation_summaries")}

    def put_summary(self, conversation_id: str, summary: str, last_rowid: int) -> None:
        self.execute(
            "INSERT OR REPLACE INTO conversation_summaries (conversation_id, summary, last_rowid, created_at) VALUES (?, ?, ?, ?)",
            (conversation_id, summary, last_rowid, now_iso()),
        )

    def embedding_keys(self) -> set[str]:
        return {r["hash"] for r in self.query("SELECT hash FROM embeddings")}

    def delete_embeddings(self, keys: set[str]) -> int:
        if not keys:
            return 0
        with self.lock:
            before = self.conn.total_changes
            self.conn.executemany("DELETE FROM embeddings WHERE hash = ?", [(k,) for k in keys])
            self.conn.commit()
            return self.conn.total_changes - before

    def file_size(self) -> int:
        page = self.query("PRAGMA page_size")[0][0]
        return (self.query("PRAGMA page_count")[0][0] - self.query("PRAGMA freelist_count")[0][0]) * page

    def vacuum(self) -> int:
        """Compacta o banco (devolve ao disco o espaço do que foi apagado). Devolve quantos bytes liberou."""
        with self.lock:
            page = self.conn.execute("PRAGMA page_size").fetchone()[0]
            before = self.conn.execute("PRAGMA page_count").fetchone()[0] * page
            self.conn.commit()
            self.conn.execute("VACUUM")
            after = self.conn.execute("PRAGMA page_count").fetchone()[0] * page
            return max(0, before - after)

    # ---------- sinais de aprendizado (copiou, refez, agradeceu...) ----------
    def add_signal(self, message_id: str, kind: str, value: float, origin: str = "pc") -> bool:
        """Registra um sinal uma vez só por mensagem e tipo. False se ele já tinha sido contado."""
        with self.lock:
            cur = self.conn.execute(
                "INSERT OR IGNORE INTO signals (message_id, kind, value, created_at) VALUES (?, ?, ?, ?)",
                (message_id, kind, value, now_iso()),
            )
            self.conn.commit()
            added = cur.rowcount > 0
        if added:
            self.record_change("signal", f"{message_id}|{kind}", origin=origin)
        return added

    def signal_counts(self) -> dict[str, int]:
        return {r["kind"].split(":")[0]: r["n"] for r in self.query("SELECT kind, COUNT(*) AS n FROM signals GROUP BY kind")}

    def update_message_meta(self, message_id: str, meta: dict) -> None:
        self.execute("UPDATE messages SET meta = ? WHERE id = ?", (json.dumps(meta, ensure_ascii=False), message_id))

    # ---------- texto extraído de PDFs do cofre ----------
    def doc_texts(self) -> dict[str, tuple[float, int, str]]:
        return {r["path"]: (r["mtime"], r["size"], r["text"]) for r in self.query("SELECT * FROM doc_text")}

    def put_doc_text(self, path: str, mtime: float, size: int, text: str) -> None:
        self.execute("INSERT OR REPLACE INTO doc_text (path, mtime, size, text) VALUES (?, ?, ?, ?)", (path, mtime, size, text))

    def corpus_signature(self) -> tuple:
        """Muda quando entra/sai mensagem, anexo, título, troca escondida ou resumo (para refazer o índice de busca)."""
        m = self.query("SELECT COUNT(*) AS n, COALESCE(MAX(rowid), 0) AS last FROM messages")[0]
        t = self.query("SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(title)), 0) AS size FROM conversation_meta")[0]
        a = self.query("SELECT COUNT(*) AS n FROM attachments")[0]
        h = self.query("SELECT COUNT(*) AS n FROM search_hidden")[0]
        s = self.query("SELECT COUNT(*) AS n, COALESCE(SUM(last_rowid), 0) AS r FROM conversation_summaries")[0]
        return (m["n"], m["last"], t["n"], t["size"], a["n"], h["n"], s["n"], s["r"])

    # ---------- estado ----------
    def get_state(self, key: str, default: str = "") -> str:
        rows = self.query("SELECT value FROM state WHERE key = ?", (key,))
        return rows[0]["value"] if rows else default

    def set_state(self, key: str, value: str) -> None:
        self.execute("INSERT OR REPLACE INTO state (key, value) VALUES (?, ?)", (key, value))
