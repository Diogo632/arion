"""API HTTP que o app do celular usa. Todas as rotas, menos /health, exigem o token do .env."""
from __future__ import annotations

import datetime as dt

import json
from dataclasses import asdict
import logging
import queue
import re
import secrets
import threading
from pathlib import Path
from urllib.parse import quote

from fastapi import BackgroundTasks, Depends, FastAPI, File, Form, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response, StreamingResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, Field

from . import __version__
from .agent import Agent, NewsUnavailable
from .routines import RoutineError
from .tasks import TaskError
from .study import StudyError
from .checkins import CheckinError
from .calendar_ics import AgendaError
from .files import UnknownAttachment, UploadTooLarge
from .llm import ContentBlocked, LLMError, LLMUnavailable, MediaNeedsGemini
from .sync import SyncService
from .reminders import ReminderError
from .voice import Voice, VoiceError
from .vault import slugify
from .webapp import mount_webapp
from .backup import Backup
from .health import Health

log = logging.getLogger("airon.server")

MAX_AUDIO_BYTES = 15 * 1024 * 1024  # o Whisper do Groq aceita até 25 MB; uma fala longa em WAV dá ~2 MB/min

ID_PATTERN = r"^[A-Za-z0-9_-]{1,64}$"
SAFE_INLINE = {"image/png", "image/jpeg", "image/webp", "image/gif", "image/bmp", "image/heic", "image/heif"}


class ChatIn(BaseModel):
    message: str = Field(default="", max_length=8000)
    conversation_id: str | None = Field(default=None, pattern=ID_PATTERN)
    attachment_ids: list[str] = Field(default_factory=list, max_length=10)
    retry_of: str | None = Field(default=None, pattern=ID_PATTERN, description="refaz esta resposta (a última)")
    via_voz: bool = False  # a mensagem foi falada no microfone e transcrita
    edit_of: str | None = Field(default=None, pattern=ID_PATTERN, description="troca esta mensagem sua pelo novo texto")
    projeto: str | None = Field(default=None, max_length=60, description="projeto de uma conversa nova")
    dispositivo: str | None = Field(default=None, pattern=r"^(celular|pc)$")  # entra no contexto do aprendizado
    pensar: bool = False  # botão 🧠 "Pensar mais": modelo forte e raciocínio alto nesta resposta
    claude: bool = False  # botão 🧠 → Claude: responde pelo Claude Code do PC (sem ferramentas)


class SignalIn(BaseModel):
    message_id: str = Field(pattern=ID_PATTERN)
    tipo: str = Field(pattern=r"^(copiou|ouviu)$")


class IrrelevantIn(BaseModel):
    message_id: str = Field(pattern=ID_PATTERN)
    memoria: str = Field(min_length=1, max_length=300)  # o "id" que veio em memorias_usadas


class Source(BaseModel):
    title: str
    url: str


class Options(BaseModel):
    pergunta: str
    opcoes: list[str]
    multipla: bool


class ChatOut(BaseModel):
    reply: str
    message_id: str
    conversation_id: str
    sources: list[Source]
    memories: list[str]
    saved: list[str]
    style: str
    model: str
    options: Options | None = None
    interrupted: bool = False
    seconds: float | None = None  # quanto a resposta levou
    pensou: bool = False  # respondeu no modo "Pensar mais"
    memorias_usadas: list[dict] = Field(default_factory=list)  # o que foi consultado: título, origem, trecho
    user_message_id: str = ""  # id da sua mensagem, para editar depois
    telas: list[str] = Field(default_factory=list)  # fotos de tela do navegador (miniaturas: /navegador/telas/{nome})


class RoutineIn(BaseModel):
    nome: str = Field(min_length=1, max_length=80)
    instrucoes: str = Field(min_length=1, max_length=4000)
    agenda: dict  # {"tipo": "dias"|"intervalo", "hora": "HH:MM", "dias": [0..6], "horas": N}
    projeto: str | None = Field(default=None, max_length=60)
    ativa: bool = True


class RenameIn(BaseModel):
    titulo: str | None = Field(default=None, min_length=1, max_length=120)
    fixada: bool | None = None
    projeto: str | None = Field(default=None, max_length=60)  # "" tira do projeto


class ProjectIn(BaseModel):
    instrucoes: str | None = Field(default=None, max_length=4000)
    novo_nome: str | None = Field(default=None, max_length=60)


class MemoryIn(BaseModel):
    title: str = Field(default="", max_length=120)
    text: str = Field(min_length=1, max_length=4000)
    kind: str = Field(default="fato", pattern=r"^(fato|preferencia|licao|pesquisa|nota)$")


class SyncMessage(BaseModel):
    id: str = Field(pattern=ID_PATTERN)
    conversation_id: str = Field(pattern=ID_PATTERN)
    role: str = Field(pattern=r"^(user|assistant)$")
    text: str = Field(max_length=60000)
    created_at: str = Field(max_length=40)
    meta: dict = Field(default_factory=dict)


class SyncMemory(BaseModel):
    id: str = Field(pattern=ID_PATTERN)
    title: str = Field(default="", max_length=200)
    text: str = Field(min_length=1, max_length=4000)
    kind: str = Field(default="nota", max_length=20)
    created_at: str = Field(default="", max_length=40)


class SyncIn(BaseModel):
    device: str = Field(default="celular", pattern=r"^[A-Za-z0-9 _-]{1,30}$")
    messages: list[SyncMessage] = Field(default_factory=list, max_length=5000)
    memories: list[SyncMemory] = Field(default_factory=list, max_length=2000)


class ChangeIn(BaseModel):
    entity: str = Field(pattern=r"^(conversation|message|memory|project|reminder|profile|feedback|signal|attachment|routine|routine_run|task|task_check|study_card|study_log|checkin|agenda)$")
    id: str = Field(min_length=1, max_length=300)
    op: str = Field(default="upsert", pattern=r"^(upsert|delete)$")
    at: str = Field(min_length=10, max_length=40)
    parent: str | None = Field(default=None, max_length=300)
    data: dict | None = None


class SyncV2In(BaseModel):
    device: str = Field(default="celular", pattern=r"^[A-Za-z0-9 _-]{1,30}$")
    since: int = Field(default=0, ge=0)
    changes: list[ChangeIn] = Field(default_factory=list, max_length=2000)


class UploadOut(BaseModel):
    id: str
    name: str
    mime: str
    size: int
    tipo: str
    resumo: str


class FeedbackIn(BaseModel):
    message_id: str = Field(pattern=ID_PATTERN)
    rating: int = Field(description="1 = gostei, -1 = não gostei")
    comment: str | None = Field(default=None, max_length=2000)


class SpeakIn(BaseModel):
    text: str = Field(min_length=1, max_length=4000)
    voz: str | None = Field(default=None, max_length=120)  # para ouvir uma voz antes de escolher


class ProfileIn(BaseModel):
    como_chamar: str | None = Field(default=None, max_length=60)
    tom: str | None = Field(default=None, max_length=20)
    tamanho: str | None = Field(default=None, max_length=20)
    cidade: str | None = Field(default=None, max_length=80)
    instrucoes: str | None = Field(default=None, max_length=2000)


class ReminderIn(BaseModel):
    texto: str = Field(min_length=1, max_length=300)
    quando: str = Field(min_length=8, max_length=30)  # AAAA-MM-DDTHH:MM
    repetir: list[int] | None = Field(default=None, max_length=7)  # dias da semana, 0 = domingo


class ReminderEditIn(BaseModel):
    texto: str | None = Field(default=None, max_length=300)
    quando: str | None = Field(default=None, max_length=30)
    repetir: list[int] | None = Field(default=None, max_length=7)  # [] = deixa de repetir


class IdsIn(BaseModel):
    ids: list[str] = Field(min_length=1, max_length=100)


class TaskIn(BaseModel):
    titulo: str = Field(min_length=1, max_length=120)
    notas: str = Field(default="", max_length=1000)
    hora: str | None = Field(default=None, max_length=5)  # HH:MM ou vazio (qualquer hora do dia)
    dias: list[int] | None = Field(default=None, max_length=7)  # repete nesses dias (0 = domingo)
    data: str | None = Field(default=None, max_length=10)  # ou uma data só (AAAA-MM-DD)
    cobrar: bool = True
    ativa: bool = True


class AgendaConfigIn(BaseModel):
    url: str = Field(min_length=10, max_length=600)


class CheckinIn(BaseModel):
    humor: int = Field(ge=1, le=5)
    nota: str = Field(default="", max_length=500)
    dia: str | None = Field(default=None, pattern=r"^\d{4}-\d{2}-\d{2}$")


class StudyAnswerIn(BaseModel):
    id: str = Field(min_length=1, max_length=64)
    acertou: bool


class StudyCardIn(BaseModel):
    frente: str = Field(min_length=1, max_length=200)
    verso: str = Field(min_length=1, max_length=200)
    dica: str = Field(default="", max_length=300)


class StudyAddIn(BaseModel):
    cartoes: list[StudyCardIn] = Field(min_length=1, max_length=50)


class TaskCheckIn(BaseModel):
    status: str = Field(pattern=r"^(feito|nao_deu)$")
    motivo: str = Field(default="", max_length=300)
    dia: str | None = Field(default=None, pattern=r"^\d{4}-\d{2}-\d{2}$")


class VoiceChoiceIn(BaseModel):
    voz: str = Field(min_length=1, max_length=120)


def create_app(
    agent: Agent,
    token: str,
    voice: Voice | None = None,
    web_dir: Path | None = None,
    backup: Backup | None = None,
) -> FastAPI:
    # sem as páginas automáticas de documentação (/docs, /redoc, /openapi.json): elas abriam sem senha
    app = FastAPI(title="A.RION", version=__version__, docs_url=None, redoc_url=None, openapi_url=None)

    @app.middleware("http")
    async def security_headers(request, call_next):
        """Cabeçalhos de proteção em todas as respostas: o app não pode ser aberto dentro de outro site
        (contra cliques enganados), o navegador não "adivinha" tipos de arquivo e não manda o endereço adiante."""
        response = await call_next(request)
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Content-Security-Policy", "frame-ancestors 'none'")
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("Referrer-Policy", "no-referrer")
        return response
    # O app no navegador do PC (npx expo start --web) roda em outra porta e precisa de CORS.
    # Aceita páginas do próprio PC e da rede de casa: o Expo também mostra o app como http://192.168.x.x:8081,
    # e aberto por esse endereço ele não conseguia falar com o servidor. Sites da internet continuam barrados;
    # o app do celular não usa CORS. O token continua obrigatório.
    app.add_middleware(
        CORSMiddleware,
        allow_origin_regex=(
            r"^https?://(localhost|127\.0\.0\.1|192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}"
            r"|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})(:\d+)?$"
        ),
        allow_methods=["GET", "POST", "PATCH", "PUT", "DELETE"],
        allow_headers=["Authorization", "Content-Type"],
    )
    bearer = HTTPBearer(auto_error=False)

    def require_token(creds: HTTPAuthorizationCredentials | None = Depends(bearer)) -> None:
        if creds is None or not secrets.compare_digest(creds.credentials.encode(), token.encode()):
            raise HTTPException(status_code=401, detail="Token inválido. Confira o token nas configurações do app.")

    auth = [Depends(require_token)]

    @app.get("/health")
    def health() -> dict:
        return {"status": "ok", "nome": "A.RION", "versao": __version__}

    monitor = Health(agent, getattr(agent, "llm", None), voice, backup, web_dir)

    @app.get("/claude", dependencies=auth)
    def claude_status() -> dict:
        """Se o modo "Pensar mais com o Claude" está disponível (Claude Code achado neste PC) e o último erro."""
        cli = getattr(agent, "claude", None)
        return cli.status() if cli else {"disponivel": False, "erro": None}

    @app.get("/saude", dependencies=auth)
    def saude() -> dict:
        """Painel de saúde: modelos (prontos/sem cota), uso de hoje, tempo médio, backup, voz e app web."""
        return monitor.snapshot()

    @app.post("/backup", dependencies=auth)
    def backup_now() -> dict:
        if backup is None:
            raise HTTPException(status_code=503, detail="O backup não está configurado no servidor.")
        try:
            backup.run()
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"O backup falhou: {exc}") from exc
        return backup.last() or {}

    @app.post("/upload", response_model=UploadOut, dependencies=auth)
    def upload(file: UploadFile = File(...), filename: str | None = Form(default=None)) -> UploadOut:
        try:
            att = agent.files.save(file.file, filename or file.filename, file.content_type)
        except UploadTooLarge as exc:
            raise HTTPException(status_code=413, detail=f"Arquivo grande demais. {exc}") from exc
        return UploadOut(
            id=att["id"], name=att["name"], mime=att["mime"], size=att["size"], tipo=att["kind"],
            resumo=agent.files.summary(att),
        )

    # ---------------- voz ----------------
    @app.get("/voice", dependencies=auth)
    def voice_info() -> dict:
        return voice.info() if voice else {"ouvir": False, "falar": False, "voz": None, "vozes": []}

    @app.put("/voice", dependencies=auth)
    def choose_voice(body: VoiceChoiceIn) -> dict:
        if voice is None:
            raise HTTPException(status_code=503, detail="A voz não está configurada no servidor.")
        try:
            voice.set_voice(body.voz)
        except VoiceError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        return voice.info()

    @app.post("/transcribe", dependencies=auth)
    def transcribe(file: UploadFile = File(...), contexto: str = Form(default="", max_length=4000)) -> dict:
        if voice is None or voice.transcriber is None or not voice.transcriber.available:
            raise HTTPException(status_code=503, detail="A transcrição de voz não está configurada no servidor.")
        data = file.file.read(MAX_AUDIO_BYTES + 1)
        if len(data) > MAX_AUDIO_BYTES:
            raise HTTPException(status_code=413, detail="Áudio longo demais. Fale em trechos mais curtos.")
        if not data:
            raise HTTPException(status_code=422, detail="Áudio vazio.")
        try:
            result = voice.transcriber.transcribe(
                data, file.filename or "fala.wav", file.content_type or "audio/wav", context=contexto
            )
        except VoiceError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc
        voice.save_debug(data, file.filename or "fala.wav", result, contexto)
        return {"text": result.text, "engine": result.engine, "duvidosa": result.uncertain}

    @app.post("/speak", dependencies=auth)
    def speak(body: SpeakIn) -> Response:
        if voice is None or not voice.can_speak:
            raise HTTPException(status_code=503, detail="A leitura em voz alta não está configurada no servidor.")
        try:
            audio, mime = voice.speak(body.text, body.voz)
        except VoiceError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc
        return Response(content=audio, media_type=mime, headers={"Cache-Control": "no-store"})

    def check_chat(body: ChatIn) -> None:
        if not body.message.strip() and not body.attachment_ids and not body.retry_of:
            raise HTTPException(status_code=422, detail="Escreva uma mensagem ou anexe um arquivo.")
        if any(not re.fullmatch(ID_PATTERN, i) for i in body.attachment_ids):
            raise HTTPException(status_code=422, detail="Anexo inválido.")

    def chat_error(exc: Exception) -> HTTPException:
        if isinstance(exc, UnknownAttachment):
            return HTTPException(status_code=404, detail="Anexo não encontrado. Envie o arquivo de novo.")
        if isinstance(exc, KeyError):
            return HTTPException(status_code=404, detail="Mensagem não encontrada.")
        if isinstance(exc, ValueError):
            return HTTPException(status_code=409, detail=str(exc))
        if isinstance(exc, ContentBlocked):
            log.warning("%s", exc)
            return HTTPException(
                status_code=422,
                detail="O filtro de segurança do Gemini bloqueou esta mensagem (às vezes acontece por engano). "
                "Tente escrever de outro jeito.",
            )
        if isinstance(exc, MediaNeedsGemini):
            log.warning("%s", exc)
            return HTTPException(
                status_code=503,
                detail="O Gemini não respondeu agora e o modelo reserva (Groq) não lê imagens, áudio, vídeo nem PDF. "
                "Tente de novo em alguns minutos.",
            )
        if isinstance(exc, LLMUnavailable):
            log.warning("%s", exc)
            return HTTPException(
                status_code=503,
                detail="Nenhum modelo de IA respondeu: a cota gratuita pode ter acabado. Tente de novo em alguns minutos.",
            )
        if isinstance(exc, LLMError):
            return HTTPException(status_code=502, detail=f"A IA recusou o pedido: {exc}")
        log.exception("Erro inesperado na conversa", exc_info=exc)
        return HTTPException(status_code=500, detail="Erro inesperado no servidor. Veja a janela do A.RION no PC.")

    def to_out(result) -> ChatOut:
        return ChatOut(
            reply=result.reply,
            message_id=result.message_id,
            conversation_id=result.conversation_id,
            sources=[Source(title=t, url=u) for t, u in result.sources],
            memories=result.memories,
            saved=result.saved,
            style=result.style,
            model=result.model,
            options=Options(**result.options) if result.options else None,
            interrupted=result.interrupted,
            seconds=result.seconds,
            pensou=result.thought,
            memorias_usadas=result.memory_info,
            user_message_id=result.user_message_id,
            telas=result.screens,
        )

    @app.post("/chat", response_model=ChatOut, dependencies=auth)
    def chat(body: ChatIn, background: BackgroundTasks) -> ChatOut:
        check_chat(body)
        try:
            result = agent.chat(
                body.message, body.conversation_id, body.attachment_ids, body.retry_of, via_voz=body.via_voz,
                edit_of=body.edit_of, project=body.projeto, device=body.dispositivo, think=body.pensar,
                claude=body.claude,
            )
        except (KeyError, ValueError, LLMError) as exc:
            raise chat_error(exc) from exc
        background.add_task(agent.safe_reflect, result.conversation_id)
        return to_out(result)

    @app.post("/chat/stream", dependencies=auth)
    def chat_stream(body: ChatIn) -> StreamingResponse:
        """Resposta em tempo real, uma linha JSON por evento: start (ids), status (o que o A.RION está
        fazendo), delta (pedaço do texto), done (resposta completa) ou error. Se o app desconectar
        (botão Parar), a geração é interrompida e o que já foi escrito fica salvo."""
        check_chat(body)
        events: queue.Queue = queue.Queue()
        cancel = threading.Event()

        def worker() -> None:
            try:
                result = agent.chat(
                    body.message,
                    body.conversation_id,
                    body.attachment_ids,
                    body.retry_of,
                    on_event=events.put,
                    cancel=cancel,
                    via_voz=body.via_voz,
                    edit_of=body.edit_of,
                    project=body.projeto,
                    device=body.dispositivo,
                    think=body.pensar,
                    claude=body.claude,
                )
                events.put({"type": "done", **to_out(result).model_dump()})
                events.put(None)
                agent.safe_reflect(result.conversation_id)
            except Exception as exc:
                err = chat_error(exc)
                events.put({"type": "error", "status": err.status_code, "detail": err.detail})
            finally:
                events.put(None)

        threading.Thread(target=worker, name="arion-chat-stream", daemon=True).start()

        def stream():
            try:
                while (item := events.get()) is not None:
                    yield json.dumps(item, ensure_ascii=False) + "\n"
            finally:
                cancel.set()  # o app parou de ler (botão Parar ou página fechada)

        return StreamingResponse(
            stream(), media_type="application/x-ndjson", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"}
        )

    @app.post("/feedback", dependencies=auth)
    def feedback(body: FeedbackIn) -> dict:
        if body.rating not in (1, -1):
            raise HTTPException(status_code=422, detail="rating deve ser 1 ou -1")
        try:
            return agent.feedback(body.message_id, body.rating, body.comment)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="Mensagem não encontrada") from exc
        except LLMError as exc:  # a lição usa embeddings para checar duplicatas
            raise HTTPException(status_code=503, detail=str(exc)) from exc

    @app.post("/sinais", dependencies=auth)
    def learning_signal(body: SignalIn) -> dict:
        """Sinais automáticos vindos do app: copiou a resposta, mandou ler em voz alta."""
        try:
            return agent.signal(body.message_id, body.tipo)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="Mensagem não encontrada") from exc

    @app.post("/memorias/irrelevante", dependencies=auth)
    def irrelevant_memory(body: IrrelevantIn) -> dict:
        """Botão "não tem a ver" numa memória consultada."""
        try:
            return agent.mark_irrelevant(body.message_id, body.memoria)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="Mensagem ou memória não encontrada") from exc

    sync = SyncService(agent)

    @app.post("/sync/attachments", dependencies=auth)
    def sync_attachment(
        file: UploadFile = File(...), id: str = Form(..., pattern=ID_PATTERN), filename: str | None = Form(default=None)
    ) -> dict:
        try:
            return sync.receive_attachment(id, file.file, filename or file.filename or "arquivo", file.content_type)
        except UploadTooLarge as exc:
            raise HTTPException(status_code=413, detail=f"Arquivo grande demais. {exc}") from exc

    @app.post("/sync/v2", dependencies=auth)
    def sync_v2(body: SyncV2In) -> dict:
        """Sincronização nos dois sentidos: aplica as alterações do celular (vale a mais recente) e devolve as do
        PC depois do cursor `since`, em páginas (repita enquanto "mais" for verdadeiro)."""
        return sync.exchange(body.device, body.since, [c.model_dump() for c in body.changes])

    @app.get("/sync/chaves", dependencies=auth)
    def sync_keys() -> dict:
        """As chaves do Gemini e do Groq para o cérebro do celular (que fala direto com as IAs). Só sai daqui com o
        token, pelo Tailscale (criptografado); o celular guarda no cofre seguro dele. Nunca vai para os logs."""
        log.info("Chaves das IAs copiadas para o celular")
        cfg = agent.cfg
        return {"gemini": cfg.gemini_api_key, "groq": cfg.groq_api_key}

    @app.post("/sync", dependencies=auth)
    def sync_batch(body: SyncIn) -> dict:
        return sync.import_batch(
            body.device, [m.model_dump() for m in body.messages], [m.model_dump() for m in body.memories]
        )

    def check_id(value: str, what: str) -> None:
        if not re.fullmatch(ID_PATTERN, value):
            raise HTTPException(status_code=422, detail=f"{what} inválido(a).")

    @app.get("/conversations", dependencies=auth)
    def conversations(
        limit: int = Query(default=50, ge=1, le=200), q: str | None = Query(default=None, max_length=200)
    ) -> list[dict]:
        return agent.conversations(limit, q)

    @app.patch("/conversations/{conversation_id}", dependencies=auth)
    def rename_conversation(conversation_id: str, body: RenameIn) -> dict:
        """Renomeia, fixa/desafixa ou muda o projeto de uma conversa (só o que vier no corpo)."""
        check_id(conversation_id, "Conversa")
        try:
            if body.titulo is not None:
                agent.rename_conversation(conversation_id, body.titulo)
            if body.fixada is not None or body.projeto is not None:
                agent.organize_conversation(conversation_id, pinned=body.fixada, project=body.projeto)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="Conversa não encontrada.") from exc
        return {"ok": True}

    @app.get("/conversations/{conversation_id}/export", dependencies=auth)
    def export_conversation(conversation_id: str) -> Response:
        """A conversa em Markdown, para baixar."""
        check_id(conversation_id, "Conversa")
        try:
            title, text = agent.export_markdown(conversation_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="Conversa não encontrada.") from exc
        name = f"{slugify(title, 50)}.md"
        return Response(
            content=text,
            media_type="text/markdown; charset=utf-8",
            headers={"Content-Disposition": f"attachment; filename=\"{name}\"; filename*=UTF-8''{quote(name)}"},
        )

    # ---------------- projetos ----------------
    @app.get("/projetos", dependencies=auth)
    def list_projects() -> list[dict]:
        return agent.projects()

    @app.put("/projetos/{nome}", dependencies=auth)
    def save_project(nome: str, body: ProjectIn) -> dict:
        """Cria o projeto (se não existir), muda as instruções e/ou renomeia."""
        try:
            return agent.save_project(nome, body.instrucoes, body.novo_nome)
        except ValueError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    @app.delete("/projetos/{nome}", dependencies=auth)
    def delete_project(nome: str) -> dict:
        try:
            agent.delete_project(nome)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="Projeto não encontrado.") from exc
        return {"ok": True}

    @app.delete("/conversations/{conversation_id}", dependencies=auth)
    def delete_conversation(conversation_id: str) -> dict:
        check_id(conversation_id, "Conversa")
        try:
            agent.delete_conversation(conversation_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="Conversa não encontrada.") from exc
        return {"ok": True}

    @app.get("/attachments/{attachment_id}", dependencies=auth)
    def attachment_file(attachment_id: str) -> FileResponse:
        check_id(attachment_id, "Anexo")
        att = agent.db.get_attachment(attachment_id)
        path = agent.vault.root / att["path"] if att else None
        if not att or not path or not path.is_file():
            raise HTTPException(status_code=404, detail="Anexo não encontrado.")
        # imagens comuns abrem na tela (prévia); o resto (HTML, SVG, PDF...) só como download e sem rodar nada,
        # para um arquivo enviado nunca executar código com o acesso do app
        inline = att["mime"] in SAFE_INLINE
        return FileResponse(
            path,
            media_type=att["mime"] if inline else "application/octet-stream",
            filename=att["name"],
            content_disposition_type="inline" if inline else "attachment",
            headers={"Content-Security-Policy": "default-src 'none'; sandbox"},
        )

    # ---------------- personalidade ----------------
    @app.get("/perfil", dependencies=auth)
    def get_profile() -> dict:
        return asdict(agent.profile.get())

    @app.put("/perfil", dependencies=auth)
    def put_profile(body: ProfileIn) -> dict:
        return asdict(agent.profile.update(body.model_dump(exclude_none=True)))

    # ---------------- lembretes ----------------
    @app.get("/lembretes", dependencies=auth)
    def list_reminders(todos: bool = False) -> list[dict]:
        return agent.reminders.list(include_done=todos)

    @app.post("/lembretes", dependencies=auth)
    def add_reminder(body: ReminderIn) -> dict:
        try:
            return agent.reminders.add(body.texto, body.quando, body.repetir)
        except ReminderError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    @app.put("/lembretes/{rid}", dependencies=auth)
    def edit_reminder(rid: str, body: ReminderEditIn) -> dict:
        try:
            return agent.reminders.update(rid, body.texto, body.quando, body.repetir)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="Lembrete não encontrado.") from exc
        except ReminderError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    @app.post("/lembretes/apagar", dependencies=auth)
    def delete_reminders(body: IdsIn) -> dict:
        done, missing = agent.reminders.delete_many(body.ids)
        return {"apagados": [r["id"] for r in done], "nao_encontrados": missing}

    @app.get("/lembretes/avisar", dependencies=auth)
    def due_reminders() -> list[dict]:
        """Os que chegaram na hora: o app avisa e eles ficam marcados como avisados."""
        return agent.reminders.claim_due()

    @app.post("/lembretes/{rid}/concluir", dependencies=auth)
    def complete_reminder(rid: str) -> dict:
        try:
            return agent.reminders.complete(rid)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="Lembrete não encontrado.") from exc

    @app.delete("/lembretes/{rid}", dependencies=auth)
    def delete_reminder(rid: str) -> dict:
        try:
            agent.reminders.delete(rid)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="Lembrete não encontrado.") from exc
        return {"status": "ok"}

    # ---------------- resumo do dia ----------------
    @app.get("/resumo-do-dia", dependencies=auth)
    def daily_briefing(atualizar: bool = False) -> dict:
        try:
            return agent.briefing(refresh=atualizar)
        except LLMError as exc:
            raise chat_error(exc) from exc

    # ---------------- agenda do Google (só leitura) ----------------
    @app.get("/agenda/config", dependencies=auth)
    def agenda_config() -> dict:
        """Se está ligada, quando atualizou e o último erro (o endereço secreto nunca volta para o app)."""
        return agent.agenda.status()

    @app.put("/agenda/config", dependencies=auth)
    def agenda_set(body: AgendaConfigIn) -> dict:
        try:
            return agent.agenda.set_url(body.url)
        except AgendaError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    @app.delete("/agenda/config", dependencies=auth)
    def agenda_clear() -> dict:
        agent.agenda.clear()
        return agent.agenda.status()

    @app.get("/agenda", dependencies=auth)
    def agenda_events(dias: int = Query(default=7, ge=1, le=14)) -> list[dict]:
        agent.agenda.refresh()
        return agent.agenda.events(dias)

    @app.get("/agenda/avisar", dependencies=auth)
    def agenda_alerts() -> list[dict]:
        """Compromissos que começam nos próximos 15 min (cada um avisa uma vez neste PC)."""
        return agent.agenda.due_alerts()

    # ---------------- check-in da noite ----------------
    @app.get("/checkin/hoje", dependencies=auth)
    def checkin_today() -> dict:
        """O check-in de hoje (ou null) e a hora da pergunta."""
        from .checkins import HOUR

        return {"checkin": agent.checkins.get(), "hora": HOUR}

    @app.post("/checkin", dependencies=auth)
    def checkin_save(body: CheckinIn) -> dict:
        try:
            return agent.checkins.save(body.humor, body.nota, body.dia)
        except CheckinError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    @app.get("/checkin", dependencies=auth)
    def checkin_recent(dias: int = Query(default=14, ge=1, le=120)) -> list[dict]:
        today = dt.date.today()
        return agent.checkins.between(today - dt.timedelta(days=dias), today)

    # ---------------- estudo de idiomas ----------------
    def study_lang(idioma: str) -> str:
        if idioma not in ("de", "en"):
            raise HTTPException(status_code=422, detail='Idioma inválido: use "de" ou "en".')
        return idioma

    @app.get("/estudo/{idioma}", dependencies=auth)
    def study_session(idioma: str) -> dict:
        """A sessão de hoje (revisões + até 5 novos) e os números; cria cartões novos com a IA quando faltam."""
        agent.study.ensure_new(study_lang(idioma))
        return agent.study.session(idioma)

    @app.post("/estudo/{idioma}/responder", dependencies=auth)
    def study_answer(idioma: str, body: StudyAnswerIn) -> dict:
        study_lang(idioma)
        try:
            return agent.study.answer(body.id, body.acertou)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="Cartão não encontrado.") from exc

    @app.post("/estudo/{idioma}/gerar", dependencies=auth)
    def study_generate(idioma: str, tema: str = Query(default="", max_length=120)) -> dict:
        try:
            return {"novos": agent.study.generate(study_lang(idioma), 10, tema)}
        except StudyError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    @app.post("/estudo/{idioma}/cartoes", dependencies=auth)
    def study_add(idioma: str, body: StudyAddIn) -> dict:
        return {"novos": agent.study.add(study_lang(idioma), [c.model_dump() for c in body.cartoes])}

    @app.get("/estudo/{idioma}/cartoes", dependencies=auth)
    def study_cards(idioma: str) -> list[dict]:
        return agent.study.cards(study_lang(idioma))

    @app.delete("/estudo/cartoes/{cid}", dependencies=auth)
    def study_delete(cid: str) -> dict:
        check_id(cid, "Cartão")
        try:
            agent.study.delete(cid)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="Cartão não encontrado.") from exc
        return {"ok": True}

    # ---------------- tarefas ----------------
    def task_error(exc: Exception) -> HTTPException:
        if isinstance(exc, KeyError):
            return HTTPException(status_code=404, detail="Tarefa não encontrada.")
        return HTTPException(status_code=422, detail=str(exc))

    @app.get("/tarefas", dependencies=auth)
    def tasks_list() -> list[dict]:
        return agent.tasks.list()

    @app.post("/tarefas", dependencies=auth)
    def task_create(body: TaskIn) -> dict:
        try:
            return agent.tasks.save(body.model_dump())
        except TaskError as exc:
            raise task_error(exc) from exc

    @app.put("/tarefas/{tid}", dependencies=auth)
    def task_update(tid: str, body: TaskIn) -> dict:
        check_id(tid, "Tarefa")
        try:
            agent.tasks.get(tid)
            data = body.model_dump()
            if not body.dias:
                data["dias"] = []  # o app manda a tarefa inteira: sem dias = data única
            return agent.tasks.save({**data, "id": tid})
        except (KeyError, TaskError) as exc:
            raise task_error(exc) from exc

    @app.delete("/tarefas/{tid}", dependencies=auth)
    def task_delete(tid: str) -> dict:
        check_id(tid, "Tarefa")
        try:
            agent.tasks.delete(tid)
        except KeyError as exc:
            raise task_error(exc) from exc
        return {"ok": True}

    @app.get("/tarefas/dia", dependencies=auth)
    def tasks_day(dia: str | None = Query(default=None, pattern=r"^\d{4}-\d{2}-\d{2}$")) -> list[dict]:
        """As tarefas do dia (hoje, se não disser), com feito / não deu / pendente."""
        return agent.tasks.day(dt.date.fromisoformat(dia) if dia else None)

    @app.get("/tarefas/atrasadas", dependencies=auth)
    def tasks_overdue() -> list[dict]:
        """Sem resposta: as de hoje que passaram da hora e as de ontem."""
        return agent.tasks.overdue()

    @app.get("/tarefas/avisar", dependencies=auth)
    def tasks_alerts() -> list[dict]:
        """Avisos de tarefas que chegaram na hora (e cobranças); cada um aparece uma vez neste PC."""
        return agent.tasks.due_alerts()

    @app.get("/tarefas/semana", dependencies=auth)
    def tasks_week(inicio: str | None = Query(default=None, pattern=r"^\d{4}-\d{2}-\d{2}$")) -> dict:
        """Como está a semana (segunda a domingo; a atual, se não disser)."""
        return agent.tasks.week(dt.date.fromisoformat(inicio) if inicio else None)

    @app.post("/tarefas/semana/fechar", dependencies=auth)
    def tasks_week_close(inicio: str = Query(pattern=r"^\d{4}-\d{2}-\d{2}$")) -> dict:
        """Gera de novo o resumo da semana (comentário da IA + nota no Obsidian)."""
        return agent.weekly_summary(dt.date.fromisoformat(inicio), force=True) or {"vezes": 0}

    @app.post("/tarefas/{tid}/adiar", dependencies=auth)
    def task_snooze(tid: str, dia: str | None = Query(default=None, pattern=r"^\d{4}-\d{2}-\d{2}$"), minutos: int = Query(default=30, ge=5, le=240)) -> dict:
        check_id(tid, "Tarefa")
        try:
            return {"volta_em": agent.tasks.snooze(tid, dia, minutos)}
        except KeyError as exc:
            raise task_error(exc) from exc

    @app.get("/tarefas/historico", dependencies=auth)
    def tasks_history(dias: int = Query(default=14, ge=1, le=120)) -> list[dict]:
        return agent.tasks.checks(since=dt.date.today() - dt.timedelta(days=dias))

    @app.post("/tarefas/{tid}/marcar", dependencies=auth)
    def task_check(tid: str, body: TaskCheckIn) -> dict:
        check_id(tid, "Tarefa")
        try:
            return agent.tasks.check(tid, body.dia, body.status, body.motivo)
        except (KeyError, TaskError) as exc:
            raise task_error(exc) from exc

    @app.delete("/tarefas/{tid}/marcar", dependencies=auth)
    def task_uncheck(tid: str, dia: str | None = Query(default=None, pattern=r"^\d{4}-\d{2}-\d{2}$")) -> dict:
        check_id(tid, "Tarefa")
        agent.tasks.uncheck(tid, dia)
        return {"ok": True}

    # ---------------- rotinas ----------------
    def routine_error(exc: Exception) -> HTTPException:
        if isinstance(exc, KeyError):
            return HTTPException(status_code=404, detail="Rotina não encontrada.")
        return HTTPException(status_code=422, detail=str(exc))

    @app.get("/rotinas", dependencies=auth)
    def routines_list() -> list[dict]:
        return agent.routines.list()

    @app.post("/rotinas", dependencies=auth)
    def routine_create(body: RoutineIn) -> dict:
        try:
            return agent.routines.view(agent.routines.save(body.model_dump()))
        except RoutineError as exc:
            raise routine_error(exc) from exc

    @app.put("/rotinas/{rid}", dependencies=auth)
    def routine_update(rid: str, body: RoutineIn) -> dict:
        check_id(rid, "Rotina")
        try:
            agent.routines.get(rid)
            return agent.routines.view(agent.routines.save({**body.model_dump(), "id": rid}))
        except (KeyError, RoutineError) as exc:
            raise routine_error(exc) from exc

    @app.delete("/rotinas/{rid}", dependencies=auth)
    def routine_delete(rid: str) -> dict:
        check_id(rid, "Rotina")
        try:
            agent.routines.delete(rid)
        except KeyError as exc:
            raise routine_error(exc) from exc
        return {"ok": True}

    @app.get("/rotinas/execucoes", dependencies=auth)
    def routine_runs_since(desde: str | None = Query(default=None, max_length=40), limite: int = Query(default=20, ge=1, le=100)) -> list[dict]:
        """Execuções que terminaram depois de `desde` (o app avisa quando uma rotina termina)."""
        return agent.routines.runs(since=desde, limit=limite)

    @app.get("/rotinas/hoje", dependencies=auth)
    def routine_runs_today() -> list[dict]:
        """O que as rotinas fizeram hoje (aparece no resumo do dia)."""
        return agent.routines.runs_today()

    @app.get("/rotinas/{rid}/execucoes", dependencies=auth)
    def routine_runs(rid: str, limite: int = Query(default=30, ge=1, le=100)) -> list[dict]:
        check_id(rid, "Rotina")
        return agent.routines.runs(rid, limit=limite)

    @app.post("/rotinas/{rid}/rodar", dependencies=auth)
    def routine_run_now(rid: str, slot: str | None = Query(default=None, max_length=20)) -> dict:
        """Roda em segundo plano (botão "Rodar agora", ou um horário que passou sem ninguém rodar, a pedido do
        celular); o resultado aparece no histórico e no aviso."""
        check_id(rid, "Rotina")
        try:
            return {"slot": agent.routine_runner.run_now(rid, slot)}
        except (KeyError, RoutineError) as exc:
            raise routine_error(exc) from exc

    @app.get("/navegador/telas/{nome}", dependencies=auth)
    def browser_screenshot(nome: str) -> FileResponse:
        """Foto de tela que o navegador do A.RION tirou (miniatura na conversa)."""
        path = agent.browser.shot_path(nome)
        if path is None:
            raise HTTPException(status_code=404, detail="Imagem não encontrada.")
        return FileResponse(path, media_type="image/jpeg")

    @app.get("/noticias-de-hoje", dependencies=auth)
    def todays_news(atualizar: bool = False) -> dict:
        """As notícias de hoje, só quando você toca no botão (o resumo do dia não traz mais as manchetes)."""
        try:
            return agent.news(refresh=atualizar)
        except NewsUnavailable as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc
        except LLMError as exc:
            raise chat_error(exc) from exc

    # ---------------- índice da memória e arrumação ----------------
    @app.get("/memorias/indice", dependencies=auth)
    def memory_index() -> dict:
        """Quantos trechos de cada fonte (memórias, notas, PDFs, arquivos, conversas) já estão na busca."""
        return {**agent.memory.index_status(), "arrumacao": agent.housekeeper.last()}

    @app.post("/memorias/arrumar", dependencies=auth)
    def tidy_memories() -> dict:
        """Junta memórias repetidas e refaz a nota Sobre mim agora (normalmente roda de madrugada)."""
        return agent.housekeeper.run()

    @app.get("/memories/all", dependencies=auth)
    def memories_all() -> list[dict]:
        return agent.memories_list()

    @app.post("/memories", dependencies=auth)
    def memory_create(body: MemoryIn) -> dict:
        item = agent.memory_create(body.title, body.text, body.kind)
        if item is None:
            raise HTTPException(status_code=409, detail="Já existe uma memória com esse conteúdo.")
        return item

    @app.put("/memories/{name}", dependencies=auth)
    def memory_update(name: str, body: MemoryIn) -> dict:
        try:
            return agent.memory_update(name, body.title, body.text, body.kind)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="Memória não encontrada.") from exc

    @app.delete("/memories/{name}", dependencies=auth)
    def memory_delete(name: str) -> dict:
        try:
            agent.memory_delete(name)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="Memória não encontrada.") from exc
        return {"ok": True}

    @app.get("/conversations/{conversation_id}/messages", dependencies=auth)
    def conversation_messages(conversation_id: str) -> list[dict]:
        if not re.fullmatch(ID_PATTERN, conversation_id):
            raise HTTPException(status_code=422, detail="Conversa inválida.")
        try:
            return agent.conversation(conversation_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="Conversa não encontrada.") from exc

    @app.post("/conversations/{conversation_id}/reflect", dependencies=auth)
    def reflect(conversation_id: str, background: BackgroundTasks) -> dict:
        background.add_task(agent.safe_reflect, conversation_id, True)
        return {"status": "agendado"}

    @app.get("/memories", dependencies=auth)
    def memories(q: str = Query(min_length=1, max_length=500), k: int = Query(default=5, ge=1, le=20)) -> list[dict]:
        return [
            {
                "path": h.rel,
                "title": h.chunk.title,
                "tipo": h.chunk.kind,
                "origem": h.chunk.source,
                "ref": h.chunk.ref,
                "texto": h.snippet(300),
                "score": round(h.score, 3),
            }
            for h in agent.memory.search(q, k=k)
        ]

    @app.get("/stats", dependencies=auth)
    def stats() -> dict:
        return agent.stats()

    # por último: o app web na raiz (as rotas da API acima continuam com prioridade)
    mount_webapp(app, web_dir)
    return app
