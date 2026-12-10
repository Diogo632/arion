"""Sincronização com o app do celular (que tem o próprio cérebro e guarda tudo no aparelho).

Versão 2 (exchange, rota /sync/v2), nos dois sentidos:
- o celular manda as alterações dele (o que criou, mudou ou apagou), cada uma com o ID do item e o momento exato;
- o PC aplica cada uma valendo a MAIS RECENTE (se o PC mudou o mesmo item depois, a do celular é ignorada),
  anota com a origem "celular" (para não devolvê-la) e grava no banco e no Obsidian (conversas no registro do dia,
  marcadas com 📱; memórias em Memorias/, com o mesmo ID);
- e devolve as alterações do PC desde a última vez (o "cursor" que o celular guarda), em páginas.
Itens: conversas, mensagens, memórias, projetos, lembretes, personalidade, avaliações, sinais, anexos, rotinas
e tarefas (com as respostas "feito"/"não deu" de cada dia).
Os arquivos dos anexos vão antes, um por vez (/sync/attachments). Tudo é idempotente: reenviar não duplica.

A versão 1 (import_batch, rota /sync) continua para o app antigo: manda conversas e memórias e recebe as memórias.
"""
from __future__ import annotations

import datetime as dt
import json
import logging
from typing import BinaryIO

from .agent import SIGNALS, Agent, memory_body, memory_fingerprint
from .vault import parse_note

log = logging.getLogger("airon.sync")

KINDS = {"fato", "preferencia", "licao", "pesquisa", "nota"}
PAGE = 300  # alterações por resposta (o celular pede de novo até "mais" ser falso)


def parse_stamp(value: str | None) -> dt.datetime | None:
    try:
        parsed = dt.datetime.fromisoformat((value or "").replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=dt.datetime.now().astimezone().tzinfo)


def is_newer(a: str | None, b: str | None) -> bool:
    """a é mais recente que b? (formatos do PC e do celular; sem data conta como antigo)"""
    pa, pb = parse_stamp(a), parse_stamp(b)
    if pa is None:
        return False
    return pb is None or pa > pb


def local_time(value: str) -> dt.datetime:
    """Horário do celular (ISO, com ou sem fuso) na hora local do PC."""
    try:
        parsed = dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
    except (ValueError, AttributeError):
        return dt.datetime.now()
    return parsed.astimezone().replace(tzinfo=None) if parsed.tzinfo else parsed


class SyncService:
    def __init__(self, agent: Agent):
        self.agent = agent
        self.db = agent.db
        self.vault = agent.vault

    # ---------- anexos ----------
    def receive_attachment(
        self, attachment_id: str, stream: BinaryIO, filename: str, mime: str | None, origin: str = "celular"
    ) -> dict:
        existing = self.db.get_attachment(attachment_id)
        if existing:
            return {"id": attachment_id, "novo": False}
        self.agent.files.save(stream, filename, mime, attachment_id=attachment_id, upload=False, origin=origin)
        return {"id": attachment_id, "novo": True}

    # ---------- versão 2: alterações nos dois sentidos ----------
    def exchange(self, device: str, since: int, changes: list[dict], limit: int = PAGE) -> dict:
        """Aplica as alterações do celular e devolve as do PC depois do cursor `since`."""
        self.agent.reconcile_memories()  # edições feitas direto no Obsidian entram como alterações do PC
        applied, skipped, errors = 0, 0, []
        new_replies: list[str] = []
        for change in changes:
            local = self.db.last_change(change["entity"], change["id"])
            if local is not None and not is_newer(change.get("at"), local["at"]):
                skipped += 1  # o PC mudou o mesmo item depois: vale a do PC
                continue
            try:
                if self._apply(device, change, new_replies):
                    applied += 1
                else:
                    skipped += 1
            except Exception as exc:  # um item com problema não pode travar a sincronização inteira
                log.exception("Sincronização: não apliquei %s %s", change.get("entity"), change.get("id"))
                errors.append({"entity": change.get("entity"), "id": change.get("id"), "erro": str(exc)[:200]})
        self._log_replies(device, new_replies)
        outgoing, cursor, more = self._outgoing(device, since, limit)
        if applied or outgoing:
            log.info("Sincronização (%s): %d recebidas, %d ignoradas, %d enviadas", device, applied, skipped, len(outgoing))
        return {"cursor": cursor, "mais": more, "alteracoes": outgoing, "aplicadas": applied, "ignoradas": skipped, "erros": errors}

    def _apply(self, device: str, ch: dict, new_replies: list[str]) -> bool:
        entity, item_id, op, at = ch["entity"], ch["id"], ch.get("op", "upsert"), ch.get("at")
        data = ch.get("data") or {}
        db = self.db
        if op == "delete":
            if entity == "message":
                db.delete_messages([item_id], origin=device)
            elif entity == "conversation":
                db.delete_conversation(item_id, origin=device)
            elif entity == "memory":
                path = self.vault.memory_by_id(item_id)
                if path is not None:
                    self.vault.trash_memory(path)  # vai para a lixeira do Obsidian: dá para recuperar
                db.set_memory_state(item_id, None, None)
                db.record_change("memory", item_id, "delete", device, at)
            elif entity == "project":
                db.delete_project(item_id, origin=device)
            elif entity == "reminder":
                db.execute("DELETE FROM reminders WHERE id = ?", (item_id,))
                db.record_change("reminder", item_id, "delete", device, at)
                self.agent.reminders.export()
            elif entity == "routine":
                try:
                    self.agent.routines.delete(item_id, origin=device, at=at)
                except KeyError:
                    db.record_change("routine", item_id, "delete", device, at)
            elif entity == "task":
                try:
                    self.agent.tasks.delete(item_id, origin=device, at=at)
                except KeyError:
                    db.record_change("task", item_id, "delete", device, at)
            elif entity == "task_check":
                task_id, _, day = item_id.partition("|")
                self.agent.tasks.uncheck(task_id, day, origin=device, at=at)
            elif entity == "study_card":
                try:
                    self.agent.study.delete(item_id, origin=device, at=at)
                except KeyError:
                    db.record_change("study_card", item_id, "delete", device, at)
            else:
                return False  # avaliação, sinal, anexo, personalidade e execução de rotina não se apagam
            return True

        if entity == "message":
            if data.get("role") not in ("user", "assistant") or not data.get("conversation_id"):
                return False
            meta = data.get("meta") if isinstance(data.get("meta"), dict) else {}
            if db.get_message(item_id) is not None:
                db.execute("UPDATE messages SET text = ?, meta = ? WHERE id = ?", (data.get("text", ""), json.dumps(meta, ensure_ascii=False), item_id))
                db.record_change("message", item_id, origin=device, at=at)
            else:
                created = local_time(data.get("created_at", "")).isoformat(timespec="seconds")
                db.add_message(item_id, data["conversation_id"], data["role"], data.get("text", ""), dict(meta, origem=device), created, origin=device)
                db.record_change("message", item_id, origin=device, at=at)
                if data["role"] == "assistant":
                    new_replies.append(item_id)
            return True
        if entity == "conversation":
            if data.get("title"):
                db.set_conversation_title(item_id, str(data["title"])[:120], origin=device)
            if "pinned" in data:
                db.set_pinned(item_id, bool(data["pinned"]), origin=device)
            if "project" in data:
                db.set_project(item_id, (data.get("project") or None), origin=device)
            db.record_change("conversation", item_id, origin=device, at=at)
            return True
        if entity == "memory":
            text = str(data.get("text") or "").strip()
            if not text:
                return False
            kind = data.get("kind") if data.get("kind") in KINDS else "nota"
            title = str(data.get("title") or text[:60])
            path = self.vault.memory_by_id(item_id)
            if path is not None:
                self.vault.update_memory(path, title, text, kind)
            else:
                when = local_time(data.get("date") or data.get("created_at") or "")
                path = self.vault.write_memory(
                    title, text, kind, source=data.get("fonte") or device, memory_id=item_id, when=when,
                    related=[self.vault.conversation_file(when.date())],
                )
            note = parse_note(path)
            db.set_memory_state(item_id, self.vault.rel(path), memory_fingerprint(note))
            db.record_change("memory", item_id, origin=device, at=at)
            return True
        if entity == "project":
            db.save_project(item_id, str(data.get("instrucoes") or ""), origin=device)
            db.record_change("project", item_id, origin=device, at=at)
            return True
        if entity == "reminder":
            if not data.get("texto") or not data.get("quando"):
                return False
            repeat = data.get("repetir") if isinstance(data.get("repetir"), list) and data.get("repetir") else None
            db.execute(
                "INSERT OR REPLACE INTO reminders (id, text, due_at, created_at, notified_at, done_at, repeat) VALUES (?, ?, ?, ?, ?, ?, ?)",
                (item_id, data["texto"], data["quando"], data.get("criado_em") or dt.datetime.now().isoformat(timespec="seconds"),
                 data.get("avisado_em"), data.get("concluido_em"), json.dumps(repeat) if repeat else None),
            )
            db.record_change("reminder", item_id, origin=device, at=at)
            self.agent.reminders.export()
            return True
        if entity == "profile":
            fields = {k: v for k, v in data.items() if k != "id"}
            self.agent.profile.update(fields, notify=False)
            db.record_change("profile", "perfil", origin=device, at=at)
            return True
        if entity == "feedback":
            if db.get_message(item_id) is None or data.get("rating") not in (1, -1):
                return False
            db.set_feedback(item_id, int(data["rating"]), data.get("comment"), origin=device)
            self.agent.apply_signal(item_id, "gostei" if data["rating"] > 0 else "nao_gostei", origin=device)
            db.record_change("feedback", item_id, origin=device, at=at)
            return True
        if entity == "signal":
            message_id, _, kind = item_id.partition("|")
            if not kind or db.get_message(message_id) is None:
                return False
            if kind in SIGNALS:
                self.agent.apply_signal(message_id, kind, origin=device)  # o PC também aprende com o celular
            else:
                db.add_signal(message_id, kind, float(data.get("value") or 0), origin=device)
            return True
        if entity == "attachment":
            return db.get_attachment(item_id) is not None  # o arquivo vem antes, por /sync/attachments
        if entity == "routine":
            self.agent.routines.save({**data, "id": item_id}, origin=device, at=at)
            return True
        if entity == "routine_run":
            if not data.get("rotina_id"):
                return False
            # rodou no celular (o PC estava desligado): entra no histórico e na nota do Obsidian
            self.agent.routines.add_run({**data, "id": item_id}, origin=device, at=at)
            return True
        if entity == "task":
            self.agent.tasks.save({**data, "id": item_id}, origin=device, at=at)
            return True
        if entity == "task_check":
            return self.agent.tasks.store_check({**data, "id": item_id}, origin=device, at=at)
        if entity == "checkin":
            return self.agent.checkins.store({**data, "id": item_id}, origin=device, at=at)
        if entity == "study_card":
            return self.agent.study.store({**data, "id": item_id}, origin=device, at=at)
        if entity == "study_log":
            return self.agent.study.store_log({**data, "id": item_id}, origin=device, at=at)
        return False

    def _log_replies(self, device: str, replies: list[str]) -> None:
        """Registro no Obsidian: cada resposta nova do celular, com a pergunta que veio antes."""
        for reply_id in replies:
            reply = self.db.get_message(reply_id)
            question = self.db.previous_user_message(reply_id)
            if reply is None or question is None:
                continue
            qmeta = json.loads(question["meta"] or "{}")
            attachments = []
            for attachment_id in qmeta.get("attachments", []):
                att = self.db.get_attachment(attachment_id)
                if att:
                    attachments.append((att["name"], self.vault.root / att["path"]))
            rmeta = json.loads(reply["meta"] or "{}")
            sources = []
            for s in rmeta.get("sources", []):
                title, url = (s.get("title", ""), s.get("url", "")) if isinstance(s, dict) else (s[0], s[1])
                if url:
                    sources.append((title or url, url))
            self.vault.append_conversation(
                question["text"], reply["text"], dt.datetime.fromisoformat(question["created_at"]), sources, attachments, origin=device
            )

    def _outgoing(self, device: str, since: int, limit: int) -> tuple[list[dict], int, bool]:
        rows = self.db.query("SELECT * FROM changes WHERE seq > ? ORDER BY seq LIMIT ?", (since, limit))
        out = []
        for r in rows:
            if r["origin"] == device:
                continue  # veio desse celular: não devolve
            data, parent, op = self._payload(r["entity"], r["entity_id"]) if r["op"] != "delete" else (None, None, "delete")
            out.append({"entity": r["entity"], "id": r["entity_id"], "op": op, "at": r["at"], "parent": parent, "data": data})
        cursor = rows[-1]["seq"] if rows else since
        return out, cursor, len(rows) == limit

    def _payload(self, entity: str, item_id: str) -> tuple[dict | None, str | None, str]:
        """O estado atual de um item para o celular: (dados, pai, op). Item que sumiu vira exclusão."""
        db = self.db
        if entity == "message":
            r = db.get_message(item_id)
            if r is None:
                return None, None, "delete"
            data = {"id": r["id"], "conversation_id": r["conversation_id"], "role": r["role"], "text": r["text"],
                    "created_at": r["created_at"], "meta": json.loads(r["meta"] or "{}")}
            return data, r["conversation_id"], "upsert"
        if entity == "conversation":
            rows = db.query("SELECT * FROM conversation_meta WHERE conversation_id = ?", (item_id,))
            has_messages = bool(db.query("SELECT 1 FROM messages WHERE conversation_id = ? LIMIT 1", (item_id,)))
            if not rows and not has_messages:
                return None, None, "delete"
            meta = dict(rows[0]) if rows else {}
            return {"id": item_id, "title": meta.get("title"), "pinned": bool(meta.get("pinned")), "project": meta.get("project")}, None, "upsert"
        if entity == "memory":
            path = self.vault.memory_by_id(item_id)
            if path is None:
                return None, None, "delete"
            note = parse_note(path)
            return {"id": item_id, "title": note.title, "text": memory_body(note), "kind": note.kind,
                    "date": note.date.isoformat(), "fonte": str(note.meta.get("fonte", ""))}, None, "upsert"
        if entity == "project":
            rows = db.query("SELECT * FROM projects WHERE name = ?", (item_id,))
            if not rows:
                return None, None, "delete"
            return {"id": item_id, "nome": item_id, "instrucoes": rows[0]["instructions"]}, None, "upsert"
        if entity == "reminder":
            rows = db.query("SELECT * FROM reminders WHERE id = ?", (item_id,))
            if not rows:
                return None, None, "delete"
            r = rows[0]
            return {"id": item_id, "texto": r["text"], "quando": r["due_at"], "criado_em": r["created_at"],
                    "avisado_em": r["notified_at"], "concluido_em": r["done_at"],
                    "repetir": json.loads(r["repeat"]) if r["repeat"] else None}, None, "upsert"
        if entity == "profile":
            from dataclasses import asdict

            return {"id": "perfil", **asdict(self.agent.profile.get())}, None, "upsert"
        if entity == "feedback":
            r = db.get_feedback(item_id)
            if r is None:
                return None, None, "delete"
            return {"id": item_id, "rating": r["rating"], "comment": r["comment"]}, item_id, "upsert"
        if entity == "signal":
            message_id, _, kind = item_id.partition("|")
            rows = db.query("SELECT * FROM signals WHERE message_id = ? AND kind = ?", (message_id, kind))
            if not rows:
                return None, None, "delete"
            return {"id": item_id, "message_id": message_id, "kind": kind, "value": rows[0]["value"]}, message_id, "upsert"
        if entity == "routine":
            try:
                return self.agent.routines.get(item_id), None, "upsert"
            except KeyError:
                return None, None, "delete"
        if entity == "routine_run":
            rows = db.query("SELECT data FROM routine_runs WHERE id = ?", (item_id,))
            if not rows:
                return None, None, "delete"
            return json.loads(rows[0]["data"]), None, "upsert"
        if entity == "task":
            try:
                return self.agent.tasks.get(item_id), None, "upsert"
            except KeyError:
                return None, None, "delete"
        if entity == "task_check":
            item = self.agent.tasks.get_check(item_id)
            return (item, item["dia"], "upsert") if item else (None, None, "delete")  # pai = o dia (o celular busca por dia)
        if entity == "agenda":
            return self.agent.agenda.payload(), None, "upsert"
        if entity == "checkin":
            item = self.agent.checkins.get(item_id)
            return (item, None, "upsert") if item else (None, None, "delete")
        if entity == "study_card":
            try:
                return self.agent.study.get(item_id), None, "upsert"
            except KeyError:
                return None, None, "delete"
        if entity == "study_log":
            item = self.agent.study.get_log(item_id)
            return (item, None, "upsert") if item else (None, None, "delete")
        if entity == "attachment":
            att = db.get_attachment(item_id)
            if att is None:
                return None, None, "delete"
            # o arquivo em si o celular baixa por /attachments/{id}; o texto já lido vai junto (para a busca)
            return {k: att[k] for k in ("id", "name", "mime", "size", "kind", "text", "created_at")}, None, "upsert"
        return None, None, "delete"

    # ---------- conversas e memórias ----------
    def import_batch(self, device: str, messages: list[dict], memories: list[dict]) -> dict:
        new_messages = self._import_messages(device, messages)
        new_memories = self._import_memories(device, memories)
        if new_messages or new_memories:
            self.vault.rebuild_indexes()
            log.info("Sincronização do %s: %d mensagens, %d memórias novas", device, new_messages, new_memories)
        return {
            "mensagens_novas": new_messages,
            "memorias_novas": new_memories,
            "memorias_pc": self.pc_memories(),
        }

    def _import_messages(self, device: str, messages: list[dict]) -> int:
        fresh = [m for m in messages if self.db.get_message(m["id"]) is None]
        fresh.sort(key=lambda m: (m["created_at"], 0 if m["role"] == "user" else 1))
        for m in fresh:
            meta = dict(m.get("meta") or {}, origem=device)
            self.db.add_message(m["id"], m["conversation_id"], m["role"], m["text"], meta, m["created_at"][:19])
        # registro no Obsidian: cada pergunta nova com a resposta que veio logo depois
        by_conversation: dict[str, list[dict]] = {}
        for m in fresh:
            by_conversation.setdefault(m["conversation_id"], []).append(m)
        for items in by_conversation.values():
            for i, m in enumerate(items):
                if m["role"] != "user":
                    continue
                reply = next((r for r in items[i + 1 :] if r["role"] == "assistant"), None)
                if reply is None:
                    continue
                attachments = []
                for attachment_id in (m.get("meta") or {}).get("attachments", []):
                    att = self.db.get_attachment(attachment_id)
                    if att:
                        attachments.append((att["name"], self.vault.root / att["path"]))
                sources = [(s.get("title") or s.get("url", ""), s.get("url", "")) for s in (reply.get("meta") or {}).get("sources", [])]
                self.vault.append_conversation(
                    m["text"], reply["text"], local_time(m["created_at"]), [s for s in sources if s[1]], attachments, origin=device
                )
        return len(fresh)

    def _import_memories(self, device: str, memories: list[dict]) -> int:
        count = 0
        for mem in memories:
            key = f"sync-memoria:{mem['id']}"
            if self.db.get_state(key):
                continue
            kind = mem.get("kind") if mem.get("kind") in KINDS else "nota"
            day = local_time(mem.get("created_at", "")).date()
            path = self.agent.memory.add(
                mem["text"],
                kind,
                mem.get("title") or mem["text"][:60],
                source=device,
                related=[self.vault.conversation_file(day)],
            )
            self.db.set_state(key, self.vault.rel(path) if path else "duplicada")
            count += 1 if path else 0
        return count

    def pc_memories(self) -> list[dict]:
        """Memórias do PC para o celular (sem as que vieram do próprio celular)."""
        out = []
        for note in self.vault.memory_notes():
            if str(note.meta.get("fonte", "")) == "celular":
                continue
            text = "\n".join(l for l in note.body.splitlines() if not l.strip().startswith(("Related:", "Up:"))).strip()
            out.append(
                {"id": self.vault.rel(note.path), "title": note.title, "text": text, "kind": note.kind, "date": note.date.isoformat()}
            )
        return out
