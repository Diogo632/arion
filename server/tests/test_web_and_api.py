import pytest
from fastapi.testclient import TestClient
from google.genai import errors

from airon.llm import GeminiLLM, LLMError, LLMUnavailable
from airon.server import create_app
from airon.web import BlockedURL, check_url, extract_page, urls_in


@pytest.mark.parametrize(
    "url",
    ["http://localhost/x", "http://127.0.0.1:8000", "http://10.0.0.1", "http://192.168.1.1", "http://169.254.169.254/",
     "http://100.64.0.1", "ftp://example.com", "file:///C:/Windows"],
)
def test_internal_and_non_http_urls_are_blocked(url):
    with pytest.raises(BlockedURL):
        check_url(url)


def test_extract_page_keeps_article_and_drops_scripts():
    html = """<html><head><title>Notícia</title><script>alert('x')</script></head><body>
    <nav>menu</nav><article><h1>Título</h1><p>Texto   importante.</p><a href="/mais">Leia mais</a></article>
    <footer>rodapé</footer></body></html>"""
    page = extract_page(html, "https://site.com/a/b")
    assert page["title"] == "Notícia"
    assert "Texto importante." in page["text"]
    assert "alert" not in page["text"] and "menu" not in page["text"] and "rodapé" not in page["text"]
    assert {"text": "Leia mais", "url": "https://site.com/mais"} in page["links"]


def test_urls_in_message():
    assert urls_in("veja https://a.com/x/, e http://b.org.") == {"https://a.com/x", "http://b.org"}


def _api_error(code, status):
    return errors.ClientError(code, {"error": {"code": code, "message": status.lower(), "status": status}})


def test_model_fallback_on_quota_and_error_on_bad_request():
    llm = GeminiLLM.__new__(GeminiLLM)
    llm._resting = {}

    def call(model):
        if model == "a":
            raise _api_error(429, "RESOURCE_EXHAUSTED")
        return f"ok-{model}"

    assert llm._try_models(["a", "b"], call) == ("ok-b", "b")
    with pytest.raises(LLMUnavailable):
        llm._try_models(["a"], call)

    class ReadTimeout(Exception):
        pass

    def slow(model):
        if model == "lento":
            raise ReadTimeout("demorou")
        return "rápido"

    assert llm._try_models(["lento", "b"], slow) == ("rápido", "b")

    def bad(model):
        raise _api_error(400, "INVALID_ARGUMENT")

    with pytest.raises(LLMError):
        llm._try_models(["a", "b"], bad)


@pytest.fixture
def client(agent):
    return TestClient(create_app(agent, "segredo"))


AUTH = {"Authorization": "Bearer segredo"}


def test_api_requires_token(client):
    assert client.get("/health").status_code == 200
    assert client.post("/chat", json={"message": "oi"}).status_code == 401
    assert client.post("/chat", json={"message": "oi"}, headers={"Authorization": "Bearer errado"}).status_code == 401
    assert client.get("/stats").status_code == 401


def test_api_chat_feedback_stats(client):
    r = client.post("/chat", json={"message": "oi"}, headers=AUTH)
    assert r.status_code == 200
    body = r.json()
    assert body["reply"] == "eco: oi" and body["style"] and body["conversation_id"]
    r = client.post("/feedback", json={"message_id": body["message_id"], "rating": 1}, headers=AUTH)
    assert r.status_code == 200 and r.json()["aprendido"] is True
    assert client.post("/feedback", json={"message_id": "x", "rating": 1}, headers=AUTH).status_code == 404
    assert client.post("/feedback", json={"message_id": body["message_id"], "rating": 5}, headers=AUTH).status_code == 422
    stats = client.get("/stats", headers=AUTH).json()
    assert stats["avaliacoes"] == 1 and stats["avaliacoes_positivas"] == 1
    assert client.get("/memories", params={"q": "oi"}, headers=AUTH).status_code == 200


def test_cors_allows_only_pages_on_this_pc(client):
    def preflight(origin):
        return client.options(
            "/chat",
            headers={"Origin": origin, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization,content-type"},
        )

    assert preflight("http://localhost:8081").headers.get("access-control-allow-origin") == "http://localhost:8081"
    # o Expo também mostra o app pelo endereço da rede de casa
    assert preflight("http://192.168.1.3:8081").headers.get("access-control-allow-origin") == "http://192.168.1.3:8081"
    assert "access-control-allow-origin" not in preflight("https://site-malicioso.com").headers
    assert "access-control-allow-origin" not in preflight("http://192.168.1.3.malicioso.com").headers
    assert "access-control-allow-origin" not in preflight("http://8.8.8.8:8081").headers


def test_api_reports_quota_exhaustion(client, fake_llm):
    def script(*_):
        raise LLMUnavailable("cota")

    fake_llm.script = script
    r = client.post("/chat", json={"message": "oi"}, headers=AUTH)
    assert r.status_code == 503 and "cota" in r.json()["detail"]
