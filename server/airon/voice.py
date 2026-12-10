"""Voz do A.RION: transcreve o que você fala e lê as respostas em voz alta.

- Ouvir: Whisper (whisper-large-v3, com o turbo de reserva) na camada gratuita do Groq, ótimo em português.
  O grau de certeza que ele devolve separa fala boa, fala duvidosa (o app confere ou pede para repetir) e
  ruído/silêncio (descartado). Se o Groq falhar ou não houver chave, o Gemini transcreve.
- Falar: vozes neurais do Microsoft Edge (Antonio, Francisca, Thalita), as mais naturais de graça, pela
  biblioteca edge-tts (online, uso não oficial). Se elas falharem, o Piper lê no próprio PC (sem internet e
  sem cota), com uma voz pt-BR do repositório oficial de vozes do Piper, baixada sozinha para server/data/voices.
"""
from __future__ import annotations

import asyncio
import io
import json
import logging
import re
import threading
import time
import wave
from dataclasses import dataclass
from pathlib import Path

import httpx

log = logging.getLogger("airon.voice")

GROQ_TRANSCRIBE_URL = "https://api.groq.com/openai/v1/audio/transcriptions"
# o Gemini não lê WebM; o app manda WAV (detecção de fala) e só cai em WebM se ela não carregar
GEMINI_AUDIO = {"audio/wav", "audio/x-wav", "audio/wave", "audio/mpeg", "audio/mp3", "audio/ogg", "audio/flac", "audio/aac"}
# frases que o Whisper "inventa" em trechos sem fala (vêm de legendas de vídeos usadas no treino)
HALLUCINATIONS = re.compile(
    r"amara\.org|legendas pela comunidade|legendado por|^\W*legenda|obrigad[oa] por assistir|inscreva-se no canal|"
    r"deixe seu like|até o próximo vídeo",
    re.I,
)
EMOJI = re.compile("[\U0001F000-\U0001FAFF☀-➿️‍]")
NAME_ONLY = re.compile(r"^(?:\W*(?:a\.?\s?rion|arion|ariom|árion)\W*)+$", re.I)  # "A.RION." / "A.RION. A.RION."

# Grau de certeza do Whisper (verbose_json), calibrado em 20/11/2026 com fala, ruído e silêncio:
# - frases boas ficam em -0,05 a -0,35 de log-probabilidade; texto inventado no silêncio, abaixo de -1;
# - palavras curtas de verdade ("Sim", "Tchau") têm nota baixa (-0,3 a -0,7), mas "não havia fala" ~0,00;
#   já o "E aí" que o Whisper inventa no barulho vem com "não havia fala" de 0,07 a 0,10.
NO_SPEECH_DROP = 0.6  # acima disso: não havia fala, descarta
LOGPROB_DROP = -1.0  # abaixo disso: texto inventado, descarta
SHORT_WORDS = 3  # frases curtas: o critério é se havia fala, não a nota
SHORT_NO_SPEECH_DROP = 0.05
LOGPROB_DOUBT = -0.6  # frases longas abaixo disso: duvidosas (o app pede para repetir ou para você conferir)
NO_SPEECH_DOUBT = 0.35


class VoiceError(RuntimeError):
    """A voz não está disponível agora (mensagem pronta para mostrar no app)."""


@dataclass(frozen=True)
class Transcript:
    text: str  # vazio = não havia fala (ou era só barulho)
    engine: str
    uncertain: bool = False  # o Whisper não teve certeza: melhor conferir ou pedir para repetir
    raw: str = ""  # o que o Whisper devolveu, antes dos filtros (para o diagnóstico)
    logprob: float | None = None
    no_speech: float | None = None


def scores(segments: list[dict]) -> tuple[float, float]:
    """(log-probabilidade média, probabilidade de não haver fala), ponderadas pela duração de cada trecho."""
    durations = [max(0.01, float(s.get("end", 0)) - float(s.get("start", 0))) for s in segments]
    total = sum(durations)
    logprob = sum(float(s.get("avg_logprob", 0)) * d for s, d in zip(segments, durations)) / total
    no_speech = sum(float(s.get("no_speech_prob", 0)) * d for s, d in zip(segments, durations)) / total
    return logprob, no_speech


def clean_transcript(text: str) -> str:
    text = " ".join((text or "").split())
    if HALLUCINATIONS.search(text) or NAME_ONLY.match(text):
        return ""  # legenda inventada, ou só o nome do assistente (o Whisper repete a dica em trechos de ruído)
    sentences = [s.strip() for s in re.split(r"(?<=[.!?])\s+", text) if s.strip()]
    if len(sentences) >= 3 and len({s.lower() for s in sentences}) == 1:
        return sentences[0]  # "Obrigado. Obrigado. Obrigado." (repetição inventada)
    return text


def clean_for_speech(text: str) -> str:
    """Tira do texto o que não faz sentido ler em voz alta: markdown, código, links e emojis."""
    text = re.sub(r"\bA\.RION\b", "Arion", text, flags=re.I)  # senão a voz lê "A ponto Rion"
    text = re.sub(r"```.*?(```|$)", " (trecho de código) ", text, flags=re.S)
    text = re.sub(r"`([^`]*)`", r"\1", text)
    text = re.sub(r"!\[[^\]]*\]\([^)]*\)", " ", text)  # imagens
    text = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", text)  # [texto](link) -> texto
    text = re.sub(r"https?://\S+", " ", text)
    text = re.sub(r"^\s{0,3}#{1,6}\s*", "", text, flags=re.M)  # títulos
    text = re.sub(r"^\s*>\s?", "", text, flags=re.M)  # citações
    # tópicos: vírgula entre eles (pausa curta) e ponto só no último, em vez de um ponto final em cada um
    text = re.sub(r"^\s*(?:[-*+•]|\d{1,2}[.)])\s+(.+?)\s*$", "\x01\\1", text, flags=re.M)
    text = re.sub(r"\x01([^\n]*?)([.!?:;,]?)\n(?=\x01)", lambda m: f"{m.group(1)}{m.group(2) or ','}\n", text)
    text = text.replace("\x01", "")
    text = re.sub(r"^\s*\|?\s*:?-{3,}.*$", "", text, flags=re.M)  # linha separadora de tabela
    text = text.replace("|", ", ")
    text = re.sub(r"(\*\*|__|~~|\*|_)(?=\S)(.+?)(?<=\S)\1", r"\2", text)  # negrito, itálico, riscado
    text = text.replace("(resposta interrompida)", "")
    text = EMOJI.sub("", text)
    text = re.sub(r"\s+[—–]\s+", ", ", text)  # travessão: pausa curta
    text = re.sub(r"\s*\(id [\w-]+\)", "", text, flags=re.I)  # ids internos de lembrete/tarefa
    text = re.sub(r"(^|[.!?]\s+)ex\.:?\s", lambda m: f"{m.group(1)}Por exemplo, ", text, flags=re.I)
    text = re.sub(r"\bex\.:?\s", "por exemplo, ", text, flags=re.I)
    text = re.sub(r"\b(\d{1,2})h(\d{2})\b", r"\1:\2", text)  # 18h30 -> 18:30 ("dezoito e trinta")
    text = re.sub(r"\b(\d{1,2})h\b", lambda m: f"{m.group(1)} {'hora' if m.group(1) == '1' else 'horas'}", text)  # 5h -> 5 horas
    lines = [line.strip() for line in text.splitlines()]
    # cada linha vira uma frase (tópicos sem ponto final ficariam emendados)
    text = " ".join(line if line[-1:] in ".!?:;," else line + "." for line in lines if line)
    text = re.sub(r"\s+", " ", text)
    return re.sub(r"\s+([.,!?;:])", r"\1", text).strip()  # "chover ." (sobrou de um emoji) -> "chover."


def judge(text: str, segments: list[dict]) -> tuple[str, bool]:
    """Usa o grau de certeza do Whisper: (texto, duvidoso). Texto vazio = descartado (ruído, silêncio, invenção)."""
    text = clean_transcript(text)
    if not text or not segments:
        return text, False
    logprob, no_speech = scores(segments)
    short = len(text.split()) <= SHORT_WORDS
    if no_speech >= NO_SPEECH_DROP or logprob < LOGPROB_DROP or (short and no_speech >= SHORT_NO_SPEECH_DROP):
        log.info("Transcrição descartada (logprob %.2f, sem fala %.2f): %r", logprob, no_speech, text)
        return "", False
    if short:
        return text, False
    return text, logprob < LOGPROB_DOUBT or no_speech >= NO_SPEECH_DOUBT


class Transcriber:
    def __init__(
        self,
        groq_key: str = "",
        gemini=None,  # GeminiLLM (tem .transcribe); opcional
        model: str = "whisper-large-v3",
        client: httpx.Client | None = None,
        fallback_model: str = "whisper-large-v3-turbo",
    ):
        self.groq_key = groq_key
        self.gemini = gemini
        self.model = model
        # cada modelo tem a sua cota (2.000 por dia): se um esgotar, o outro transcreve
        self.models = list(dict.fromkeys(m for m in (model, fallback_model) if m))
        self.client = client or httpx.Client(timeout=httpx.Timeout(60.0, connect=10.0))

    @property
    def available(self) -> bool:
        return bool(self.groq_key or self.gemini)

    def _groq(self, data: bytes, filename: str, mime: str, model: str, context: str) -> dict:
        form = {"model": model, "language": "pt", "response_format": "verbose_json", "temperature": "0"}
        if context:
            # a última fala do A.RION como "texto anterior": acerta nomes e assuntos da conversa.
            # (o nome do assistente sozinho como dica fazia o Whisper "ouvir" "A.RION." em qualquer ruído)
            form["prompt"] = context[-400:]
        response = self.client.post(
            GROQ_TRANSCRIBE_URL,
            headers={"Authorization": f"Bearer {self.groq_key}"},
            files={"file": (filename, data, mime)},
            data=form,
        )
        if response.status_code >= 400:
            try:
                detail = response.json().get("error", {}).get("message", "")
            except Exception:
                detail = response.text[:200]
            raise VoiceError(f"Groq {response.status_code}: {detail}")
        return response.json()

    def transcribe(self, data: bytes, filename: str, mime: str, context: str = "") -> Transcript:
        """Transcreve a fala. context = o que o A.RION disse por último (ajuda a entender nomes e assuntos)."""
        mime = (mime or "audio/wav").split(";")[0].strip().lower()
        context = " ".join(clean_for_speech(context).split()) if context else ""
        errors: list[str] = []
        if self.groq_key:
            for model in self.models:
                try:
                    result = self._groq(data, filename, mime, model, context)
                    raw = str(result.get("text") or "").strip()
                    segments = list(result.get("segments") or [])
                    text, uncertain = judge(raw, segments)
                    logprob, no_speech = scores(segments) if segments else (None, None)
                    return Transcript(text, f"groq:{model}", uncertain, raw, logprob, no_speech)
                except Exception as exc:
                    log.warning("Transcrição pelo Groq (%s) falhou: %s", model, exc)
                    errors.append(str(exc))
        if self.gemini is not None and mime in GEMINI_AUDIO:
            try:
                text, model = self.gemini.transcribe(data, mime)
                return Transcript(clean_transcript(text), model)
            except Exception as exc:
                log.warning("Transcrição pelo Gemini falhou: %s", exc)
                errors.append(str(exc))
        if not errors:
            raise VoiceError("Nenhum serviço de transcrição configurado (falta GROQ_API_KEY).")
        raise VoiceError("Não consegui entender o áudio agora: os serviços de transcrição não responderam. Tente de novo.")


class Speaker:
    def __init__(self, voices_dir: Path, voice: str = "pt_BR-faber-medium", speed: float = 1.0):
        self.voices_dir = Path(voices_dir)
        self.voice_name = voice
        self.speed = max(0.5, min(2.0, speed))
        self._voice = None
        self._lock = threading.Lock()
        self._error: str | None = None
        try:
            import piper  # noqa: F401

            self._installed = True
        except ImportError:
            self._installed = False
            self._error = "O Piper não está instalado (pip install piper-tts)."

    @property
    def model_path(self) -> Path:
        return self.voices_dir / f"{self.voice_name}.onnx"

    @property
    def available(self) -> bool:
        return self._installed and self._error is None

    def _load(self):
        if self._voice is not None:
            return self._voice
        from piper import PiperVoice

        if not self.model_path.exists():
            from piper.download_voices import download_voice

            log.info("Baixando a voz %s do repositório de vozes do Piper…", self.voice_name)
            self.voices_dir.mkdir(parents=True, exist_ok=True)
            download_voice(self.voice_name, self.voices_dir)
        self._voice = PiperVoice.load(self.model_path)
        return self._voice

    def warm_up(self) -> None:
        """Carrega a voz e sintetiza uma palavra: a primeira frase de verdade sai rápida."""
        if not self._installed:
            return
        try:
            self.synthesize("Olá.")
            log.info("Voz %s pronta", self.voice_name)
        except Exception as exc:
            self._error = f"Não consegui carregar a voz {self.voice_name}: {exc}"
            log.warning("%s", self._error)

    def synthesize(self, text: str) -> bytes:
        """Texto -> WAV (mono, 16 bits)."""
        if not self._installed:
            raise VoiceError(self._error or "Voz indisponível.")
        spoken = clean_for_speech(text)
        if not spoken:
            raise VoiceError("Não há texto para ler.")
        from piper import SynthesisConfig

        config = SynthesisConfig(length_scale=1.0 / self.speed)
        buffer = io.BytesIO()
        with self._lock:  # o fonetizador (espeak) não é seguro para várias frases ao mesmo tempo
            voice = self._load()
            with wave.open(buffer, "wb") as wav:
                voice.synthesize_wav(spoken, wav, syn_config=config)
        return buffer.getvalue()


EDGE_FALLBACK_VOICES = [
    {"ShortName": "pt-BR-AntonioNeural", "Gender": "Male"},
    {"ShortName": "pt-BR-FranciscaNeural", "Gender": "Female"},
    {"ShortName": "pt-BR-ThalitaMultilingualNeural", "Gender": "Female"},
]


class EdgeSpeaker:
    """Vozes neurais do "Ler em voz alta" do Microsoft Edge (biblioteca edge-tts): as mais naturais de graça.
    Precisa de internet e o texto vai para a Microsoft; é um uso não oficial, então pode parar de funcionar
    um dia. Por isso o Piper continua instalado como reserva automática."""

    def __init__(self, speed: float = 1.0, timeout_s: float = 15.0, locale: str = "pt-BR"):
        self.speed = max(0.5, min(2.0, speed))
        self.timeout_s = timeout_s
        self.locale = locale
        self._voices: list[dict] | None = None
        self._voices_at = 0.0
        try:
            import edge_tts  # noqa: F401

            self.available = True
        except ImportError:
            self.available = False

    def voices(self) -> list[dict]:
        """Vozes do idioma (lista da Microsoft, guardada por 1 dia; sem internet, as três conhecidas)."""
        if self._voices is not None and time.time() - self._voices_at < 24 * 3600:
            return self._voices
        try:
            import edge_tts

            listed = asyncio.run(asyncio.wait_for(edge_tts.list_voices(), self.timeout_s))
            found = [v for v in listed if v.get("Locale") == self.locale]
            self._voices = found or EDGE_FALLBACK_VOICES
        except Exception as exc:
            log.warning("Não consegui listar as vozes do Edge: %s", exc)
            return EDGE_FALLBACK_VOICES
        self._voices_at = time.time()
        return self._voices

    def synthesize(self, text: str, voice: str) -> bytes:
        """Texto -> MP3."""
        import edge_tts

        spoken = clean_for_speech(text)
        if not spoken:
            raise VoiceError("Não há texto para ler.")
        rate = f"{round((self.speed - 1) * 100):+d}%"

        async def run() -> bytes:
            audio = bytearray()
            async for chunk in edge_tts.Communicate(spoken, voice, rate=rate).stream():
                if chunk.get("type") == "audio":
                    audio.extend(chunk["data"])
            return bytes(audio)

        data = asyncio.run(asyncio.wait_for(run(), self.timeout_s))
        if not data:
            raise VoiceError("O Edge não devolveu áudio.")
        return data


def edge_option(v: dict) -> dict:
    short = str(v["ShortName"])
    name = re.sub(r"(Multilingual)?Neural$", "", short.split("-")[-1])
    gender = "feminina" if v.get("Gender") == "Female" else "masculina"
    return {"id": short, "nome": name, "descricao": f"Voz {gender} da Microsoft · online"}


class Voice:
    """O que o servidor expõe ao app: ouvir (transcrever) e falar (Edge, com o Piper de reserva).
    A voz escolhida nas Configurações do app fica guardada em data/voz.json."""

    def __init__(
        self,
        transcriber: Transcriber | None,
        speaker: Speaker | None,
        edge: EdgeSpeaker | None = None,
        default_voice: str = "pt-BR-AntonioNeural",
        prefs_path: Path | None = None,
        debug_dir: Path | None = None,
    ):
        self.transcriber = transcriber
        self.speaker = speaker
        self.edge = edge if edge is not None and edge.available else None
        self.default_voice = default_voice
        self.prefs_path = prefs_path
        self.debug_dir = debug_dir  # AIRON_VOICE_DEBUG=1: guarda as últimas falas para diagnóstico

    def save_debug(self, audio: bytes, filename: str, result: Transcript, context: str, keep: int = 40) -> None:
        """Diagnóstico (só no PC): guarda o áudio que chegou e o que o Whisper entendeu. Mantém as últimas `keep`."""
        if not self.debug_dir:
            return
        try:
            self.debug_dir.mkdir(parents=True, exist_ok=True)
            stamp = time.strftime("%Y%m%d-%H%M%S") + f"-{int(time.time() * 1000) % 1000:03d}"
            ext = Path(filename).suffix or ".wav"
            (self.debug_dir / f"{stamp}{ext}").write_bytes(audio)
            info = {
                "texto": result.text,
                "whisper": result.raw,
                "motor": result.engine,
                "duvidosa": result.uncertain,
                "logprob": result.logprob,
                "sem_fala": result.no_speech,
                "contexto": context[-400:],
            }
            (self.debug_dir / f"{stamp}.json").write_text(json.dumps(info, ensure_ascii=False, indent=1), encoding="utf-8")
            for old in sorted(self.debug_dir.glob("*.json"))[:-keep]:
                for f in self.debug_dir.glob(old.stem + ".*"):
                    f.unlink(missing_ok=True)
        except OSError as exc:
            log.warning("Não consegui guardar o diagnóstico de voz: %s", exc)

    @property
    def piper_id(self) -> str | None:
        return f"piper:{self.speaker.voice_name}" if self.speaker and self.speaker.available else None

    def options(self) -> list[dict]:
        options = sorted((edge_option(v) for v in self.edge.voices()), key=lambda o: o["nome"]) if self.edge else []
        if self.piper_id and self.speaker:
            name = self.speaker.voice_name.split("-")[1].capitalize() if "-" in self.speaker.voice_name else self.speaker.voice_name
            options.append({"id": self.piper_id, "nome": name, "descricao": "Voz do Piper · no seu PC, sem internet"})
        return options

    def current(self) -> str | None:
        chosen = None
        if self.prefs_path and self.prefs_path.exists():
            try:
                chosen = json.loads(self.prefs_path.read_text(encoding="utf-8")).get("voz")
            except (OSError, ValueError):
                chosen = None
        if chosen:
            if chosen.startswith("piper:"):
                if chosen == self.piper_id:
                    return chosen
            elif self.edge:
                return chosen
        if self.edge:
            return self.default_voice
        return self.piper_id

    def set_voice(self, voice: str) -> None:
        if voice not in {o["id"] for o in self.options()}:
            raise VoiceError("Voz desconhecida.")
        if self.prefs_path:
            self.prefs_path.parent.mkdir(parents=True, exist_ok=True)
            self.prefs_path.write_text(json.dumps({"voz": voice}), encoding="utf-8")

    def speak(self, text: str, voice: str | None = None) -> tuple[bytes, str]:
        """Devolve (áudio, tipo). Se o Edge falhar (sem internet, Microsoft fora do ar), lê com o Piper."""
        voice = voice or self.current()
        if voice and not voice.startswith("piper:") and self.edge:
            try:
                return self.edge.synthesize(text, voice), "audio/mpeg"
            except VoiceError:
                raise
            except Exception as exc:
                log.warning("Voz do Edge falhou (%s); lendo com o Piper", exc)
        if self.speaker is None:
            raise VoiceError("A leitura em voz alta não está disponível.")
        return self.speaker.synthesize(text), "audio/wav"

    @property
    def can_speak(self) -> bool:
        return bool(self.edge or (self.speaker and self.speaker.available))

    def info(self) -> dict:
        return {
            "ouvir": bool(self.transcriber and self.transcriber.available),
            "falar": self.can_speak,
            "voz": self.current(),
            "vozes": self.options(),
        }
