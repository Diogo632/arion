"""O servidor entrega o app web (mobile/dist) e as peças do aplicativo instalável (PWA)."""
from __future__ import annotations

import io

from fastapi.testclient import TestClient
from PIL import Image

from airon.server import create_app

INDEX = """<!doctype html>
<html lang="en">
  <head><title>A.RION</title></head>
  <body><div id="root"></div><script src="/_expo/static/js/web/index-abc.js" defer></script></body>
</html>"""


def site(tmp_path):
    dist = tmp_path / "dist"
    (dist / "_expo/static/js/web").mkdir(parents=True)
    (dist / "index.html").write_text(INDEX, encoding="utf-8")
    (dist / "_expo/static/js/web/index-abc.js").write_text("console.log('app')", encoding="utf-8")
    return dist


def test_home_is_the_app_with_pwa_tags(agent, tmp_path):
    api = TestClient(create_app(agent, "segredo", web_dir=site(tmp_path)))
    page = api.get("/")
    assert page.status_code == 200 and '<div id="root">' in page.text
    assert 'lang="pt-BR"' in page.text and 'rel="manifest"' in page.text and "serviceWorker" in page.text
    assert page.headers["cache-control"] == "no-cache"  # app novo aparece sem precisar limpar cache
    assert api.get("/_expo/static/js/web/index-abc.js").text == "console.log('app')"
    # a API continua respondendo normalmente (e protegida pelo token)
    assert api.get("/health").json()["status"] == "ok"
    assert api.get("/stats").status_code == 401


def test_manifest_icons_and_service_worker(agent, tmp_path):
    api = TestClient(create_app(agent, "segredo", web_dir=site(tmp_path)))
    manifest = api.get("/manifest.webmanifest").json()
    assert manifest["name"] == "A.RION" and manifest["display"] == "standalone" and manifest["start_url"] == "/"
    for icon in manifest["icons"]:
        png = api.get(icon["src"])
        assert png.status_code == 200 and png.headers["content-type"] == "image/png"
        size = int(icon["sizes"].split("x")[0])
        assert Image.open(io.BytesIO(png.content)).size == (size, size)
    assert api.get("/icons/qualquer-999.png").status_code == 404
    sw = api.get("/sw.js")
    assert sw.headers["content-type"].startswith("text/javascript") and "offline.html" in sw.text
    assert "fora do ar" in api.get("/offline.html").text


def test_without_built_app_explains_what_to_do(agent, tmp_path):
    api = TestClient(create_app(agent, "segredo", web_dir=tmp_path / "nao-existe"))
    assert "atualizar-web.bat" in api.get("/").text
    assert api.get("/health").status_code == 200
