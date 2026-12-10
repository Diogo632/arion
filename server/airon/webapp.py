"""O servidor entrega o próprio app web: abra http://127.0.0.1:8000 no PC (ou o endereço do Tailscale no celular)
e o A.RION está lá, sem precisar do `npx expo start` nem de uma aba de terminal aberta.

O app vem da pasta mobile/dist, gerada por `atualizar-web.bat` (npx expo export --platform web). Aqui também
ficam as peças que o tornam instalável como aplicativo (PWA): manifesto, ícones e um service worker que mostra
um aviso amigável quando o PC está desligado.
"""
from __future__ import annotations

import json
import logging
from pathlib import Path

from fastapi import FastAPI
from fastapi.responses import HTMLResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles

log = logging.getLogger("airon.web")

APP_NAME = "A.RION"
LIGHT_BG = "#f8f6f1"
DARK_BG = "#262624"
ICON_SIZES = (192, 512)
NO_CACHE = {"Cache-Control": "no-cache"}

# Mostrado quando o servidor não responde (o service worker guarda esta página na instalação).
OFFLINE_HTML = """<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>A.RION fora do ar</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; font-family: system-ui, "Segoe UI", sans-serif;
         background: #f8f6f1; color: #2b2722; }
  @media (prefers-color-scheme: dark) { body { background: #262624; color: #ece9e1; } }
  main { max-width: 420px; padding: 24px; text-align: center; }
  .mark { width: 64px; height: 64px; border-radius: 18px; background: #1a1918; color: #fff; display: grid;
          place-items: center; font-size: 34px; font-weight: 700; margin: 0 auto 18px; }
  h1 { font-size: 22px; margin: 0 0 8px; }
  p { line-height: 1.5; opacity: .8; margin: 0 0 20px; }
  button { font: inherit; padding: 10px 22px; border-radius: 10px; border: 0; background: #1a1918; color: #fff; cursor: pointer; }
</style></head><body><main>
  <div class="mark">A</div>
  <h1>O A.RION está fora do ar</h1>
  <p>Não consegui falar com o servidor. Confira se o PC está ligado com o A.RION rodando
     (e, no celular, se o Tailscale está conectado).</p>
  <button onclick="location.reload()">Tentar de novo</button>
</main></body></html>"""

SERVICE_WORKER = """// A.RION: guarda só a página de "fora do ar". O app em si sempre vem do servidor (nada fica velho em cache).
const CACHE = 'arion-offline-v1';
self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.add('/offline.html')).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});
self.addEventListener('fetch', (event) => {
  if (event.request.mode !== 'navigate') return;
  event.respondWith(fetch(event.request).catch(() => caches.match('/offline.html')));
});
"""

HEAD_TAGS = f"""
    <link rel="manifest" href="/manifest.webmanifest" />
    <meta name="theme-color" content="{LIGHT_BG}" media="(prefers-color-scheme: light)" />
    <meta name="theme-color" content="{DARK_BG}" media="(prefers-color-scheme: dark)" />
    <meta name="apple-mobile-web-app-capable" content="yes" />
    <meta name="apple-mobile-web-app-title" content="{APP_NAME}" />
    <link rel="apple-touch-icon" href="/icons/icon-192.png" />
    <link rel="icon" type="image/png" sizes="192x192" href="/icons/icon-192.png" />
    <script>if ('serviceWorker' in navigator) addEventListener('load', () => navigator.serviceWorker.register('/sw.js'));</script>
"""


def manifest() -> dict:
    return {
        "name": APP_NAME,
        "short_name": APP_NAME,
        "description": "Assistente pessoal de IA com memória no Obsidian",
        "lang": "pt-BR",
        "start_url": "/",
        "scope": "/",
        "display": "standalone",
        "background_color": LIGHT_BG,
        "theme_color": LIGHT_BG,
        "icons": [
            *({"src": f"/icons/icon-{s}.png", "sizes": f"{s}x{s}", "type": "image/png", "purpose": "any"} for s in ICON_SIZES),
            *({"src": f"/icons/maskable-{s}.png", "sizes": f"{s}x{s}", "type": "image/png", "purpose": "maskable"} for s in ICON_SIZES),
        ],
    }


def make_icon(size: int, maskable: bool) -> bytes:
    """O robozinho do A.RION (brand.py). maskable: preenche tudo, com o robô na área segura."""
    from .brand import draw_icon

    return draw_icon(size, "maskable" if maskable else "any")


def mount_webapp(app: FastAPI, web_dir: Path | None) -> None:
    """Coloca o app web na raiz do servidor (depois das rotas da API, que continuam com prioridade)."""
    index = web_dir / "index.html" if web_dir else None
    icons: dict[str, bytes] = {}

    def icon(name: str) -> bytes:
        if name not in icons:
            kind, size = name.split("-")
            icons[name] = make_icon(int(size), maskable=kind == "maskable")
        return icons[name]

    @app.get("/manifest.webmanifest", include_in_schema=False)
    def webmanifest() -> JSONResponse:
        return JSONResponse(manifest(), media_type="application/manifest+json", headers=NO_CACHE)

    @app.get("/sw.js", include_in_schema=False)
    def service_worker() -> Response:
        return Response(SERVICE_WORKER, media_type="text/javascript", headers={**NO_CACHE, "Service-Worker-Allowed": "/"})

    @app.get("/offline.html", include_in_schema=False)
    def offline() -> HTMLResponse:
        return HTMLResponse(OFFLINE_HTML)

    @app.get("/icons/{name}.png", include_in_schema=False)
    def icon_png(name: str) -> Response:
        valid = {f"{kind}-{s}" for kind in ("icon", "maskable") for s in ICON_SIZES}
        if name not in valid:
            return Response(status_code=404)
        return Response(icon(name), media_type="image/png", headers={"Cache-Control": "public, max-age=86400"})

    @app.get("/", include_in_schema=False)
    @app.get("/index.html", include_in_schema=False)
    def home() -> HTMLResponse:
        if index is None or not index.exists():
            return HTMLResponse(
                "<!doctype html><meta charset='utf-8'><title>A.RION</title><body style='font-family:system-ui;padding:32px'>"
                "<h1>O servidor do A.RION está no ar</h1><p>Mas o app web ainda não foi gerado. No PC, rode "
                "<code>atualizar-web.bat</code> (na pasta do A.RION) e recarregue esta página.</p></body>",
                headers=NO_CACHE,
            )
        html = index.read_text(encoding="utf-8").replace('<html lang="en">', '<html lang="pt-BR">')
        html = html.replace("</head>", HEAD_TAGS + "</head>", 1)
        return HTMLResponse(html, headers=NO_CACHE)

    if index is not None and index.exists():
        # o resto (scripts, fontes, favicon) sai direto da pasta; os nomes têm hash, então podem ficar em cache
        app.mount("/", StaticFiles(directory=web_dir), name="webapp")
        log.info("App web servido de %s", web_dir)
    else:
        log.info("App web não encontrado em %s (rode atualizar-web.bat)", web_dir)


def web_info(web_dir: Path | None) -> dict:
    index = web_dir / "index.html" if web_dir else None
    if index is None or not index.exists():
        return {"app_web": False}
    meta = web_dir / "metadata.json"
    return {"app_web": True, "gerado_em": index.stat().st_mtime, "metadata": json.loads(meta.read_text()) if meta.exists() else {}}
