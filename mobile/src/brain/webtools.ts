// Internet no celular: pesquisa (DuckDuckGo, com a Wikipédia como reserva) e leitura de páginas.
// Mesmas regras do PC: só http(s) públicos e só links que vieram do usuário, de uma pesquisa ou de uma
// página já aberta (o agente controla isso), para uma página maliciosa não vazar memórias.
import { decodeEntities, truncate } from './util';

const UA = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36';
const MAX_CHARS = 12000;

export type SearchResult = { title: string; url: string; snippet: string };
export type Page = { title: string; url: string; text: string; links: { text: string; url: string }[] };

export function normalizeUrl(url: string): string {
  const noHash = url.trim().split('#')[0];
  return noHash.endsWith('/') ? noHash.slice(0, -1) : noHash;
}

export function urlsIn(text: string): Set<string> {
  const found = text.match(/https?:\/\/[^\s<>"']+/g) ?? [];
  return new Set(found.map((u) => normalizeUrl(u.replace(/[.,;:!?)"']+$/, ''))));
}

// Sem DNS no app: bloqueia pelo endereço escrito (localhost, IPs internos, .local).
export function blockedReason(url: string): string | null {
  const m = /^(https?):\/\/(\[[^\]]+\]|[^/:?#]+)/i.exec(url);
  if (!m) return 'Só abro endereços http(s).';
  const host = m[2].toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.lan')) {
    return 'Endereços internos (rede local, VPN) são bloqueados.';
  }
  const ip = host.split('.').map(Number);
  if (ip.length === 4 && ip.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
    const [a, b] = ip;
    const internal =
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127);
    if (internal) return 'Endereços internos (rede local, VPN) são bloqueados.';
  }
  if (host.includes(':') && (host === '::1' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80'))) {
    return 'Endereços internos (rede local, VPN) são bloqueados.';
  }
  return null;
}

function stripTags(html: string): string {
  return decodeEntities(html.replace(/<[^>]+>/g, ''))
    .replace(/\s+/g, ' ')
    .trim();
}

function resolve(href: string, base: string): string | null {
  if (/^https?:\/\//i.test(href)) return href;
  const m = /^(https?:)\/\/([^/]+)(\/[^?#]*)?/i.exec(base);
  if (!m) return null;
  if (href.startsWith('//')) return m[1] + href;
  if (href.startsWith('/')) return `${m[1]}//${m[2]}${href}`;
  if (/^[a-z]+:/i.test(href)) return null; // mailto:, javascript:...
  const dir = (m[3] ?? '/').replace(/[^/]*$/, '');
  return `${m[1]}//${m[2]}${dir}${href}`;
}

async function searchDuckDuckGo(query: string, max: number): Promise<SearchResult[]> {
  const res = await fetch('https://html.duckduckgo.com/html/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': UA },
    body: `q=${encodeURIComponent(query)}&kl=br-pt`,
  });
  const html = await res.text();
  const out: SearchResult[] = [];
  const blocks = html.split(/class="result__body|class="links_main/).slice(1);
  for (const block of blocks) {
    const a = /class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(block);
    if (!a) continue;
    let url = decodeEntities(a[1]);
    const redirect = /[?&]uddg=([^&]+)/.exec(url);
    if (redirect) url = decodeURIComponent(redirect[1]);
    if (url.startsWith('//')) url = 'https:' + url;
    if (!/^https?:\/\//.test(url) || url.includes('duckduckgo.com/y.js')) continue;
    const snippet = /class="result__snippet"[^>]*>([\s\S]*?)<\/(?:a|div)>/.exec(block);
    out.push({ title: stripTags(a[2]), url, snippet: snippet ? stripTags(snippet[1]) : '' });
    if (out.length >= max) break;
  }
  return out;
}

async function searchWikipedia(query: string, max: number): Promise<SearchResult[]> {
  const res = await fetch(
    `https://pt.wikipedia.org/w/api.php?action=query&list=search&format=json&origin=*&srlimit=${max}&srsearch=${encodeURIComponent(query)}`,
  );
  const json = await res.json();
  return ((json?.query?.search ?? []) as { title: string; snippet: string }[]).map((r) => ({
    title: `${r.title} – Wikipédia`,
    url: `https://pt.wikipedia.org/wiki/${encodeURIComponent(r.title.replace(/ /g, '_'))}`,
    snippet: stripTags(r.snippet),
  }));
}

export async function searchWeb(query: string, max = 6): Promise<SearchResult[]> {
  try {
    const results = await searchDuckDuckGo(query, max);
    if (results.length) return results;
  } catch {
    // DuckDuckGo fora do ar ou bloqueado (no navegador do PC o CORS bloqueia): usa a Wikipédia
  }
  return searchWikipedia(query, max);
}

const GOOGLE_NEWS_RSS = 'https://news.google.com/rss?hl=pt-BR&gl=BR&ceid=BR:pt-419';

/** Principais manchetes do Brasil agora (feed público do Google Notícias, igual ao PC). No lugar do resumo, o veículo. */
export async function topNews(max = 10, fetchImpl: typeof fetch = fetch): Promise<SearchResult[]> {
  const res = await fetchImpl(GOOGLE_NEWS_RSS, { headers: { 'User-Agent': 'Mozilla/5.0' } });
  if (!res.ok) throw new Error(`feed de notícias: erro ${res.status}`);
  const xml = await res.text();
  const tag = (block: string, name: string) => {
    const m = new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, 'i').exec(block)?.[1] ?? '';
    return decodeEntities(m.replace(/^<!\[CDATA\[|\]\]>$/g, '')).trim();
  };
  const out: SearchResult[] = [];
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
    const source = tag(m[1], 'source');
    let title = tag(m[1], 'title');
    const url = tag(m[1], 'link');
    if (source && title.endsWith(` - ${source}`)) title = title.slice(0, -(source.length + 3)).trim();
    if (title && /^https?:\/\//.test(url)) out.push({ title, url, snippet: source });
    if (out.length >= max) break;
  }
  return out;
}

export function extractPage(html: string, url: string, contentType = 'text/html'): Page {
  if (!contentType.includes('html')) return { title: url, url, text: truncate(html.trim(), MAX_CHARS), links: [] };
  const title = stripTags(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '') || url;
  const links: Page['links'] = [];
  const seen = new Set<string>();
  for (const m of html.matchAll(/<a\s[^>]*href="([^"#][^"]*)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    const href = resolve(decodeEntities(m[1]), url);
    const label = stripTags(m[2]);
    if (href && /^https?:\/\//.test(href) && label && !seen.has(normalizeUrl(href))) {
      seen.add(normalizeUrl(href));
      links.push({ text: label.slice(0, 80), url: normalizeUrl(href) });
    }
    if (links.length >= 200) break;
  }
  let body = html.replace(/<(script|style|noscript|svg|nav|footer|header|aside|form|iframe)\b[\s\S]*?<\/\1>/gi, ' ');
  const main = /<(article|main)\b[\s\S]*?<\/\1>/i.exec(body);
  if (main) body = main[0];
  const text = decodeEntities(body.replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr)[^>]*>/gi, '\n').replace(/<[^>]+>/g, ' '))
    .split('\n')
    .map((l) => l.replace(/[ \t ]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
  return { title, url, text: truncate(text, MAX_CHARS), links };
}

export async function fetchPage(url: string): Promise<Page> {
  const blocked = blockedReason(url);
  if (blocked) throw new Error(blocked);
  const res = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.8' } });
  if (!res.ok) throw new Error(`a página respondeu ${res.status}`);
  const ctype = (res.headers.get('content-type') ?? 'text/html').toLowerCase();
  if (!/text\/|html|json|xml/.test(ctype)) throw new Error(`não leio esse tipo de arquivo (${ctype})`);
  return extractPage(await res.text(), res.url || url, ctype);
}
