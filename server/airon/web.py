"""Pesquisa na internet e leitura de páginas.

- Pesquisa: biblioteca ddgs (DuckDuckGo e outros buscadores), gratuita e sem chave. A busca do
  Google embutida no Gemini não faz parte da camada gratuita.
- Leitura: baixa a página e extrai o texto principal. Endereços internos (localhost, rede de casa,
  Tailscale) são bloqueados, para que uma página maliciosa não faça o A.RION acessar sua rede.
"""
from __future__ import annotations

import ipaddress
import re
import socket
from urllib.parse import urldefrag, urljoin, urlparse

import httpx
from bs4 import BeautifulSoup

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/130.0 Safari/537.36"
)
MAX_BYTES = 3_000_000
MAX_CHARS = 12_000
MAX_LINKS = 40


class BlockedURL(ValueError):
    pass


def normalize_url(url: str) -> str:
    url = urldefrag(url.strip())[0]
    return url[:-1] if url.endswith("/") else url


def urls_in(text: str) -> set[str]:
    return {normalize_url(u.rstrip(".,;:!?)\"'")) for u in re.findall(r"https?://[^\s<>\"']+", text)}


def check_url(url: str) -> list[str]:
    """Confere se o endereço é público e devolve os IPs conferidos, na ordem que o sistema prefere (a conexão
    vai exatamente num deles)."""
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise BlockedURL("Só abro endereços http(s).")
    port = parsed.port or (443 if parsed.scheme == "https" else 80)
    try:
        infos = socket.getaddrinfo(parsed.hostname, port, proto=socket.IPPROTO_TCP)
    except socket.gaierror as exc:
        raise BlockedURL(f"Endereço não encontrado: {parsed.hostname}") from exc
    ips = []
    for info in infos:
        ip = ipaddress.ip_address(str(info[4][0]).split("%")[0])
        if not ip.is_global:
            raise BlockedURL("Endereços internos (localhost, rede local, VPN) são bloqueados.")
        if str(ip) not in ips:
            ips.append(str(ip))
    if not ips:
        raise BlockedURL(f"Endereço não encontrado: {parsed.hostname}")
    return ips


def _pinned(url: str, ip: str) -> tuple[str, dict, dict]:
    """O mesmo endereço, mas conectando direto no IP já conferido. Sem isso, um site malicioso poderia
    responder um IP público na conferência e o da sua rede na conexão (DNS rebinding). O nome original vai no
    cabeçalho Host e no TLS (SNI), então o certificado continua sendo checado contra o site certo."""
    parsed = urlparse(url)
    host = f"[{ip}]" if ":" in ip else ip
    netloc = host + (f":{parsed.port}" if parsed.port else "")
    pinned = parsed._replace(netloc=netloc).geturl()
    headers = {"Host": parsed.hostname + (f":{parsed.port}" if parsed.port else "")}
    extensions = {"sni_hostname": parsed.hostname} if parsed.scheme == "https" else {}
    return pinned, headers, extensions


def search_web(query: str, max_results: int = 6) -> list[dict]:
    from ddgs import DDGS

    results = DDGS().text(query, region="br-pt", safesearch="moderate", max_results=max_results) or []
    out = []
    for r in results:
        url = r.get("href") or r.get("url") or ""
        if url.startswith(("http://", "https://")):
            out.append({"title": r.get("title", "").strip(), "url": url, "snippet": r.get("body", "").strip()})
    return out


GOOGLE_NEWS_RSS = "https://news.google.com/rss?hl=pt-BR&gl=BR&ceid=BR:pt-419"


def top_news(max_results: int = 10, timeout: float = 15.0) -> list[dict]:
    """Principais manchetes do Brasil agora (feed público do Google Notícias em português, sem chave).
    Mesmo formato da search_web: título, endereço e, no lugar do resumo, o veículo."""
    import xml.etree.ElementTree as ET

    response = httpx.get(GOOGLE_NEWS_RSS, timeout=timeout, follow_redirects=True, headers={"User-Agent": "Mozilla/5.0"})
    response.raise_for_status()
    out = []
    for item in ET.fromstring(response.text).iter("item"):
        title = (item.findtext("title") or "").strip()
        source = (item.findtext("source") or "").strip()
        url = (item.findtext("link") or "").strip()
        if source and title.endswith(f" - {source}"):
            title = title[: -len(source) - 3].strip()  # o feed repete o veículo no fim do título
        if title and url.startswith(("http://", "https://")):
            out.append({"title": title, "url": url, "snippet": source})
        if len(out) >= max_results:
            break
    return out


def extract_page(html: str, url: str, content_type: str = "text/html") -> dict:
    if "html" not in content_type:
        text = html.strip()
        return {"title": url, "url": url, "text": _truncate(text), "links": []}
    soup = BeautifulSoup(html, "html.parser")
    title = (soup.title.string or "").strip() if soup.title and soup.title.string else url
    links: list[dict] = []
    seen: set[str] = set()
    for a in soup.find_all("a", href=True):
        href = normalize_url(urljoin(url, a["href"]))
        label = re.sub(r"\s+", " ", a.get_text(" ")).strip()
        if href.startswith(("http://", "https://")) and href not in seen and label:
            seen.add(href)
            links.append({"text": label[:80], "url": href})
    for tag in soup(["script", "style", "noscript", "svg", "nav", "footer", "header", "aside", "form", "iframe"]):
        tag.decompose()
    root = soup.find("article") or soup.find("main") or soup.body or soup
    lines = [re.sub(r"[ \t ]+", " ", line).strip() for line in root.get_text("\n").splitlines()]
    text = "\n".join(line for line in lines if line)
    return {"title": title, "url": url, "text": _truncate(text), "links": links[:200]}


def _truncate(text: str) -> str:
    return text if len(text) <= MAX_CHARS else text[:MAX_CHARS].rstrip() + "\n[... texto cortado ...]"


def fetch_page(url: str, timeout: float = 20.0) -> dict:
    headers = {"User-Agent": USER_AGENT, "Accept-Language": "pt-BR,pt;q=0.9,en;q=0.8"}
    # conexão curta por IP: se um não responde (ex.: a rede não tem IPv6, ou bloqueia http no IPv4), passa logo ao próximo
    with httpx.Client(headers=headers, timeout=httpx.Timeout(timeout, connect=6.0), follow_redirects=False) as client:
        for _ in range(6):
            ips = check_url(url)  # checado a cada redirecionamento
            for n, ip in enumerate(ips):
                pinned, host_header, extensions = _pinned(url, ip)
                try:
                    result = _get(client, pinned, host_header, extensions, url)
                except (httpx.ConnectError, httpx.ConnectTimeout):
                    if n == len(ips) - 1:
                        raise
                    continue  # esse IP não respondeu: tenta o próximo (também conferido)
                break
            if isinstance(result, str):  # redirecionamento
                url = result
                continue
            return result
    raise ValueError("Redirecionamentos demais.")


def _get(client: httpx.Client, pinned: str, host_header: dict, extensions: dict, url: str) -> dict | str:
    """Baixa a página (ou devolve o próximo endereço, se for um redirecionamento)."""
    with client.stream("GET", pinned, headers=host_header, extensions=extensions) as response:
        if response.is_redirect:
            return urljoin(url, response.headers.get("location", ""))
        response.raise_for_status()
        ctype = response.headers.get("content-type", "").lower()
        if not any(t in ctype for t in ("text/", "html", "json", "xml")):
            raise ValueError(f"Não leio esse tipo de arquivo ({ctype or 'desconhecido'}).")
        body = bytearray()
        for chunk in response.iter_bytes():
            body.extend(chunk)
            if len(body) > MAX_BYTES:
                break
        html = bytes(body).decode(response.encoding or "utf-8", errors="replace")
        return extract_page(html, url, ctype)  # o endereço com o nome do site, não o IP
