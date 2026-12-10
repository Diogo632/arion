"""Voz: transcrição (Groq simulado, Gemini falso) e leitura em voz alta (Piper de verdade, se a voz estiver baixada)."""
from __future__ import annotations

import io
import json
import time
import wave
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from airon.server import create_app
from airon.voice import Speaker, Transcript, Transcriber, Voice, VoiceError, clean_for_speech, clean_transcript, judge

AUTH = {"Authorization": "Bearer segredo"}
VOICES = Path(__file__).resolve().parent.parent / "data" / "voices"


def groq_client(handler) -> tuple[httpx.Client, list[httpx.Request]]:
    seen: list[httpx.Request] = []

    def transport(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return handler(request)

    return httpx.Client(transport=httpx.MockTransport(transport)), seen


class FakeGemini:
    def __init__(self, text="transcrito pelo gemini", fail=False):
        self.text, self.fail, self.calls = text, fail, []

    def transcribe(self, data, mime):
        self.calls.append(mime)
        if self.fail:
            raise RuntimeError("sem cota")
        return self.text, "gemini-falso"


def test_clean_for_speech_removes_markdown_links_code_and_emoji():
    text = (
        "## Previsão\n**Amanhã** vai chover 🌧️.\n- Leve [guarda-chuva](https://x.com)\n- Veja https://site.com\n"
        "```python\nprint(1)\n```\nPronto! (resposta interrompida)"
    )
    assert clean_for_speech(text) == "Previsão. Amanhã vai chover. Leve guarda-chuva, Veja. (trecho de código). Pronto!"


def test_the_assistant_name_is_read_as_a_word():
    assert clean_for_speech("Eu sou o A.RION.") == "Eu sou o Arion."


def test_clean_transcript_drops_whisper_hallucinations():
    assert clean_transcript("  Legendas pela comunidade Amara.org ") == ""
    assert clean_transcript("Qual  é a previsão?") == "Qual é a previsão?"


def test_transcribe_with_groq_whisper():
    client, seen = groq_client(lambda r: httpx.Response(200, json={"text": " Oi, A.RION. "}))
    t = Transcriber("gsk_x", FakeGemini(), client=client)
    r = t.transcribe(b"RIFF...", "fala.wav", "audio/wav")
    assert (r.text, r.engine, r.uncertain, r.raw) == ("Oi, A.RION.", "groq:whisper-large-v3", False, "Oi, A.RION.")
    body = seen[0].content.decode("latin-1")
    assert 'name="language"' in body and "\r\n\r\npt\r\n" in body and "whisper-large-v3\r\n" in body and "verbose_json" in body


def test_transcribe_falls_back_to_gemini():
    client, _ = groq_client(lambda r: httpx.Response(429, json={"error": {"message": "limite"}}))
    gemini = FakeGemini()
    t = Transcriber("gsk_x", gemini, client=client)
    assert t.transcribe(b"RIFF", "fala.wav", "audio/wav; codecs=1") == Transcript("transcrito pelo gemini", "gemini-falso")
    assert gemini.calls == ["audio/wav"]


def test_gemini_is_not_used_for_webm():
    client, _ = groq_client(lambda r: httpx.Response(503, json={"error": {"message": "fora"}}))
    gemini = FakeGemini()
    with pytest.raises(VoiceError):
        Transcriber("gsk_x", gemini, client=client).transcribe(b"x", "fala.webm", "audio/webm")
    assert gemini.calls == []


def test_transcribe_endpoint(agent):
    client, _ = groq_client(lambda r: httpx.Response(200, json={"text": "qual é a previsão do tempo"}))
    voice = Voice(Transcriber("gsk_x", None, client=client), None)
    api = TestClient(create_app(agent, "segredo", voice))
    response = api.post("/transcribe", files={"file": ("fala.wav", b"RIFF1234", "audio/wav")}, headers=AUTH)
    assert response.json() == {"text": "qual é a previsão do tempo", "engine": "groq:whisper-large-v3", "duvidosa": False}
    assert api.post("/transcribe", files={"file": ("f.wav", b"x", "audio/wav")}).status_code == 401
    assert api.get("/voice", headers=AUTH).json() == {"ouvir": True, "falar": False, "voz": None, "vozes": []}


def test_voice_endpoints_without_voice(agent):
    api = TestClient(create_app(agent, "segredo"))
    assert api.post("/speak", json={"text": "oi"}, headers=AUTH).status_code == 503
    assert api.post("/transcribe", files={"file": ("f.wav", b"x", "audio/wav")}, headers=AUTH).status_code == 503


def test_transcription_errors_become_503(agent):
    client, _ = groq_client(lambda r: httpx.Response(500, json={"error": {"message": "erro"}}))
    voice = Voice(Transcriber("gsk_x", FakeGemini(fail=True), client=client), None)
    response = TestClient(create_app(agent, "segredo", voice)).post(
        "/transcribe", files={"file": ("fala.wav", b"RIFF", "audio/wav")}, headers=AUTH
    )
    assert response.status_code == 503 and "Tente de novo" in response.json()["detail"]


@pytest.mark.skipif(not (VOICES / "pt_BR-faber-medium.onnx").exists(), reason="voz do Piper não baixada")
def test_speak_returns_wav(agent):
    voice = Voice(None, Speaker(VOICES, "pt_BR-faber-medium"))
    api = TestClient(create_app(agent, "segredo", voice))
    response = api.post("/speak", json={"text": "**Olá**, Alex! 👋"}, headers=AUTH)
    assert response.status_code == 200 and response.headers["content-type"] == "audio/wav"
    with wave.open(io.BytesIO(response.content)) as wav:
        assert wav.getframerate() == 22050 and wav.getnchannels() == 1
        assert 0.3 < wav.getnframes() / wav.getframerate() < 5
    assert api.post("/speak", json={"text": "🌧️ ```x```"[:3]}, headers=AUTH).status_code == 503  # só emoji: nada a ler


# ---------------- vozes do Edge (com o Piper de reserva) ----------------
class FakeEdge:
    available = True

    def __init__(self, fail=False):
        self.fail = fail
        self.calls: list[tuple[str, str]] = []

    def voices(self):
        return [
            {"ShortName": "pt-BR-AntonioNeural", "Gender": "Male"},
            {"ShortName": "pt-BR-ThalitaMultilingualNeural", "Gender": "Female"},
        ]

    def synthesize(self, text, voice):
        self.calls.append((text, voice))
        if self.fail:
            raise ConnectionError("sem internet")
        return b"ID3-mp3-falso"


class FakePiper:
    available = True
    voice_name = "pt_BR-faber-medium"

    def synthesize(self, text):
        return b"RIFF-wav-falso"


def test_edge_voice_is_the_default_and_lists_options(tmp_path):
    voice = Voice(None, FakePiper(), FakeEdge(), "pt-BR-AntonioNeural", tmp_path / "voz.json")
    assert voice.speak("Olá") == (b"ID3-mp3-falso", "audio/mpeg")
    info = voice.info()
    assert info["voz"] == "pt-BR-AntonioNeural" and info["falar"] is True
    assert [o["nome"] for o in info["vozes"]] == ["Antonio", "Thalita", "Faber"]
    assert info["vozes"][1]["descricao"].startswith("Voz feminina da Microsoft")
    assert info["vozes"][2]["id"] == "piper:pt_BR-faber-medium"


def test_edge_failure_falls_back_to_piper(tmp_path):
    edge = FakeEdge(fail=True)
    voice = Voice(None, FakePiper(), edge, "pt-BR-AntonioNeural", tmp_path / "voz.json")
    assert voice.speak("Olá") == (b"RIFF-wav-falso", "audio/wav")
    assert edge.calls == [("Olá", "pt-BR-AntonioNeural")]


def test_choosing_a_voice_is_remembered(tmp_path):
    prefs = tmp_path / "voz.json"
    voice = Voice(None, FakePiper(), FakeEdge(), "pt-BR-AntonioNeural", prefs)
    voice.set_voice("pt-BR-ThalitaMultilingualNeural")
    again = Voice(None, FakePiper(), FakeEdge(), "pt-BR-AntonioNeural", prefs)
    assert again.current() == "pt-BR-ThalitaMultilingualNeural"
    again.set_voice("piper:pt_BR-faber-medium")
    assert again.speak("Olá") == (b"RIFF-wav-falso", "audio/wav")  # escolheu a voz do PC
    with pytest.raises(VoiceError):
        again.set_voice("pt-BR-Inventada")
    # sem a voz do Edge (desligada no .env), a escolha antiga do Edge não vale
    assert Voice(None, FakePiper(), None, "pt-BR-AntonioNeural", tmp_path / "x.json").current() == "piper:pt_BR-faber-medium"


def test_voice_endpoints_choose_and_preview(agent, tmp_path):
    edge = FakeEdge()
    voice = Voice(None, FakePiper(), edge, "pt-BR-AntonioNeural", tmp_path / "voz.json")
    api = TestClient(create_app(agent, "segredo", voice))
    assert api.put("/voice", json={"voz": "pt-BR-Inventada"}, headers=AUTH).status_code == 422
    chosen = api.put("/voice", json={"voz": "pt-BR-ThalitaMultilingualNeural"}, headers=AUTH).json()
    assert chosen["voz"] == "pt-BR-ThalitaMultilingualNeural"
    preview = api.post("/speak", json={"text": "Oi", "voz": "pt-BR-AntonioNeural"}, headers=AUTH)
    assert preview.status_code == 200 and preview.headers["content-type"] == "audio/mpeg"
    api.post("/speak", json={"text": "Oi de novo"}, headers=AUTH)
    assert [v for _, v in edge.calls] == ["pt-BR-AntonioNeural", "pt-BR-ThalitaMultilingualNeural"]


# ---------------- entender melhor o que foi falado ----------------
def seg(logprob, no_speech, start=0.0, end=2.0):
    return {"avg_logprob": logprob, "no_speech_prob": no_speech, "start": start, "end": end}


def test_judge_uses_whisper_confidence():
    assert judge("Me conta uma história.", [seg(-0.12, 0.01)]) == ("Me conta uma história.", False)
    assert judge("Compara os da Gol, por favor.", [seg(-0.65, 0.05)]) == ("Compara os da Gol, por favor.", True)  # duvidosa
    assert judge("E aí", [seg(-0.63, 0.86)]) == ("", False)  # ruído: descarta
    assert judge("A Azeite é uma fruta.", [seg(-1.43, 0.06)]) == ("", False)  # inventado no silêncio
    # frases curtas: o que vale é se havia fala ("E aí" inventado no barulho x "Sim" de verdade)
    assert judge("E aí", [seg(-0.53, 0.07)]) == ("", False)
    assert judge("Sim.", [seg(-0.67, 0.01)]) == ("Sim.", False)
    assert judge("Tchau!", [seg(-0.51, 0.0)]) == ("Tchau!", False)
    # média ponderada pela duração: um pedacinho ruim no fim não derruba uma frase boa
    assert judge("Frase longa boa. tá", [seg(-0.1, 0.0, 0, 4), seg(-0.9, 0.2, 4, 4.3)]) == ("Frase longa boa. tá", False)


def test_clean_transcript_drops_name_only_and_invented_credits():
    assert clean_transcript("A.RION.") == ""
    assert clean_transcript("A.RION. A.RION. A.RION.") == ""
    assert clean_transcript("Oi, A.RION.") == "Oi, A.RION."  # cumprimento de verdade fica
    assert clean_transcript("Legenda Adriana Zanotto") == ""
    assert clean_transcript("Obrigado. Obrigado. Obrigado.") == "Obrigado."


def test_context_goes_as_prompt_and_name_alone_never_does():
    client, seen = groq_client(lambda r: httpx.Response(200, json={"text": "Compara os da Gol", "segments": [seg(-0.3, 0.0)]}))
    t = Transcriber("gsk_x", None, client=client)
    t.transcribe(b"RIFF", "fala.wav", "audio/wav")
    assert 'name="prompt"' not in seen[0].content.decode("latin-1")  # sem contexto, sem dica
    t.transcribe(b"RIFF", "fala.wav", "audio/wav", context="A **Azul** sai às 7h10 e a Gol às 9h45. " + "x" * 600)
    body = seen[1].content.decode("utf-8", errors="replace")
    prompt = body.split('name="prompt"')[1].split("\r\n\r\n", 1)[1].split("\r\n--")[0]
    assert len(prompt) <= 400 and "**" not in prompt


def test_second_whisper_model_when_first_runs_out():
    def handler(request):
        body = request.content.decode("latin-1")
        if "whisper-large-v3\r\n" in body:
            return httpx.Response(429, json={"error": {"message": "limite diário"}})
        return httpx.Response(200, json={"text": "oi", "segments": [seg(-0.1, 0.0)]})

    client, _ = groq_client(handler)
    assert Transcriber("gsk_x", None, client=client).transcribe(b"RIFF", "f.wav", "audio/wav").engine == "groq:whisper-large-v3-turbo"


def test_endpoint_reports_doubt_and_receives_context(agent):
    client, seen = groq_client(lambda r: httpx.Response(200, json={"text": "o pessoal vai de distância", "segments": [seg(-0.7, 0.1)]}))
    api = TestClient(create_app(agent, "segredo", Voice(Transcriber("gsk_x", None, client=client), None)))
    response = api.post(
        "/transcribe", files={"file": ("fala.wav", b"RIFF", "audio/wav")}, data={"contexto": "Quer que eu conte?"}, headers=AUTH
    )
    assert response.json()["duvidosa"] is True
    assert "Quer que eu conte?" in seen[0].content.decode("utf-8", errors="replace")


def test_spoken_messages_warn_the_model_but_are_stored_as_said(agent, fake_llm):
    result = agent.chat("muito bom anjo", via_voz=True)
    assert "transcrita automaticamente" in fake_llm.calls[-1]["message"]
    assert agent.conversation(result.conversation_id)[0]["text"] == "muito bom anjo"
    agent.chat("digitado", result.conversation_id)
    assert "transcrita" not in fake_llm.calls[-1]["message"]


def test_voice_debug_keeps_the_last_clips(tmp_path):
    voice = Voice(None, None, debug_dir=tmp_path / "diag")
    for i in range(5):
        voice.save_debug(b"RIFF%d" % i, "fala.wav", Transcript("oi", "groq:x", False, "oi", -0.2, 0.01), "contexto", keep=3)
        time.sleep(0.002)
    jsons = sorted((tmp_path / "diag").glob("*.json"))
    assert len(jsons) == 3 and len(list((tmp_path / "diag").glob("*.wav"))) == 3
    assert json.loads(jsons[-1].read_text(encoding="utf-8"))["whisper"] == "oi"
    Voice(None, None).save_debug(b"x", "f.wav", Transcript("", "x"), "")  # desligado: não faz nada


def test_speech_text_reads_naturally():
    text = "Hoje:\n- Academia às 5h\n- Alemão às 18h30 (id ab12cd)\n\nTudo certo — ex.: me lembra às 17h. Ex.: amanhã."
    assert clean_for_speech(text) == (
        "Hoje: Academia às 5 horas, Alemão às 18:30. Tudo certo, por exemplo, me lembra às 17 horas. Por exemplo, amanhã."
    )
