// Busca híbrida no celular, igual à do PC (server/airon/memory.py): tudo o que o A.RION sabe vira trechos
// (memórias, arquivos de texto enviados e conversas antigas, uma troca por trecho) e a busca junta
// - por significado: vetores do Gemini (guardados no banco do celular, calculados uma vez por trecho);
// - por palavras: BM25 com "cobertura" das palavras da pergunta (acha nomes, placas, números exatos);
// e o ranking aprendido (MemoryRanker) dá a ordem final. Sem cota de vetores, a parte por significado vira uma
// comparação simples de palavras, que funciona sem internet.
import type { DocStore } from './docstore';
import * as gemini from './gemini';
import { BM25, cosine, splitText, tokens } from './knowledge';
import { MEMORY_KINDS, MemoryRanker, memoryFeatures } from './ml';
import { hash, plain } from './util';

// Limiares medidos com gemini-embedding-2 (os mesmos do PC)
const MIN_SIM = 0.66;
const RELATIVE_GAP = 0.1;
const LEXICAL_MIN = 0.1;
const LEX_COVERAGE = 0.6;
const LEX_BOOST = 0.08;
const LEX_MARGIN = 0.08;
const CONVERSATION_PENALTY = 0.03;
const MAX_PER_SOURCE = 2;
const INLINE_EMBED = 24;
const DUPLICATE_SIM = 0.925;
const LEXICAL_DUPLICATE = 0.8;
const QUERY_PREFIX = 'task: search result | query: ';

export type ChunkSource = 'memoria' | 'anexo' | 'conversa';
export type Chunk = {
  key: string; // único por trecho
  rel: string; // a "fonte" (memória, arquivo ou conversa): no máximo 2 trechos de cada por resposta
  source: ChunkSource;
  title: string;
  text: string;
  kind: string;
  date: string; // AAAA-MM-DD
  ref: string; // id da memória, do anexo ou da conversa
  embed: string; // texto que vira vetor
  words: string[];
};
export type Hit = { chunk: Chunk; similarity: number; score: number; features: number[]; coverage: number; terms: string[] };
export type MemStats = Record<string, { used: number; helpful: number; unhelpful: number }>;
export type SourceCount = { trechos: number; com_vetor: number; itens: number };

export function cleanBody(body: string): string {
  return body
    .split('\n')
    .filter((l) => !/^\s*(Related:|Up:|<!--)/.test(l))
    .join('\n')
    .trim();
}

export function docFormat(title: string, body: string): string {
  return `title: ${title} | text: ${cleanBody(body).slice(0, 3000)}`;
}

function vecKey(text: string): string {
  return hash(`${gemini.EMBED_MODEL}\n${text}`);
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** O trecho cortado em `limit` caracteres; num trecho longo, a janela começa perto das palavras da pergunta. */
export function snippet(hit: Hit, limit: number): string {
  const text = hit.chunk.text.replace('Related:', '').replace(/\s+/g, ' ').trim();
  if (text.length <= limit) return text;
  const flat = plain(text);
  const found = hit.terms.map((t) => flat.search(new RegExp(`\\b${escapeRe(t)}`))).filter((i) => i >= 0);
  let start = 0;
  if (found.length && flat.length === text.length) {
    start = Math.max(0, Math.min(found[0] - Math.floor(limit / 4), text.length - limit));
    start = start ? text.lastIndexOf(' ', start) + 1 : 0;
  }
  const piece = text.slice(start, start + limit - 3).trimEnd();
  return (start ? '...' : '') + piece + (start + piece.length < text.length ? '...' : '');
}

const br = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

/** Como o trecho aparece para a IA (nas instruções e no resultado de buscar_memoria). */
export function hitLine(hit: Hit): string {
  const c = hit.chunk;
  if (c.source === 'memoria') return `- [${c.kind} · ${c.date}] ${c.title}: ${snippet(hit, 400)} (arquivo: ${c.ref})`;
  if (c.source === 'conversa') return `- [conversa de ${br(c.date)} · "${c.title}"] ${snippet(hit, 500)}`;
  return `- [arquivo enviado · ${c.date}] ${c.title}: ${snippet(hit, 600)} (arquivo enviado: ${c.title})`;
}

/** Para o app mostrar o que ajudou na resposta. */
export function hitInfo(hit: Hit): { titulo: string; origem: ChunkSource; tipo: string; ref: string; trecho: string } {
  const c = hit.chunk;
  return { titulo: c.title, origem: c.source, tipo: c.kind, ref: c.ref, trecho: snippet(hit, 220) };
}

function termCosine(a: string, b: string): number {
  const count = (t: string) => {
    const m = new Map<string, number>();
    for (const w of tokens(t)) m.set(w, (m.get(w) ?? 0) + 1);
    return m;
  };
  const ca = count(a);
  const cb = count(b);
  let dot = 0;
  for (const [w, n] of ca) dot += n * (cb.get(w) ?? 0);
  const norm = (m: Map<string, number>) => Math.sqrt([...m.values()].reduce((s, n) => s + n * n, 0));
  return dot / (norm(ca) * norm(cb) || 1);
}

function day(value: unknown): string {
  const s = typeof value === 'string' ? value : '';
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : new Date().toISOString().slice(0, 10);
}

function title60(value: string): string {
  return value.replace(/\s+/g, ' ').trim().slice(0, 60) || 'Conversa';
}

export class Recall {
  private chunks: Chunk[] = [];
  private bm25: BM25 | null = null;
  private revision = -1;
  private building: Promise<void> | null = null;
  private wordCache = new Map<string, { text: string; words: string[] }>();
  private vecs: Map<string, Float32Array> | null = null;
  private queryVecs = new Map<string, Float32Array>();
  lastError: string | null = null;

  constructor(
    private store: DocStore,
    private geminiKey: () => Promise<string>,
    private ranker: () => MemoryRanker,
    private stats: () => Promise<MemStats>,
  ) {}

  // ---------------- trechos ----------------
  private async corpus(): Promise<{ chunks: Chunk[]; bm25: BM25 }> {
    const rev = await this.store.revision();
    if (rev !== this.revision || !this.bm25) {
      if (!this.building) {
        this.building = this.build(rev).finally(() => {
          this.building = null;
        });
      }
      await this.building;
    }
    return { chunks: this.chunks, bm25: this.bm25 as BM25 };
  }

  private async build(rev: number): Promise<void> {
    const out: Omit<Chunk, 'words'>[] = [];
    const mems = await this.store.query<{ id: string; data: string }>("SELECT id, data FROM docs WHERE entity = 'memory'");
    for (const r of mems) {
      const m = JSON.parse(r.data) as { title?: string; text?: string; kind?: string; date?: string };
      const text = cleanBody(m.text ?? '');
      if (!text) continue;
      const title = m.title || text.slice(0, 60);
      const kind = MEMORY_KINDS.includes(m.kind ?? '') ? (m.kind as string) : 'nota';
      out.push({
        key: `memoria:${r.id}`,
        rel: `memoria:${r.id}`,
        source: 'memoria',
        title,
        text,
        kind,
        date: day(m.date),
        ref: r.id,
        embed: docFormat(title, text),
      });
    }
    const atts = await this.store.query<{ id: string; name: string; text: string | null; created: string | null }>(
      "SELECT id, json_extract(data, '$.name') AS name, json_extract(data, '$.text') AS text, json_extract(data, '$.created_at') AS created " +
        "FROM docs WHERE entity = 'attachment' AND json_extract(data, '$.kind') = 'texto'",
    );
    for (const a of atts) {
      if (!a.text || /\.md$/i.test(a.name ?? '')) continue;
      splitText(a.text).forEach((piece, i) => {
        const name = a.name || 'arquivo';
        out.push({
          key: `anexo:${a.id}#${i}`,
          rel: `anexo:${a.id}`,
          source: 'anexo',
          title: name,
          text: piece,
          kind: 'nota',
          date: day(a.created),
          ref: a.id,
          embed: docFormat(name, piece),
        });
      });
    }
    const titles = new Map(
      (
        await this.store.query<{ id: string; title: string | null }>(
          "SELECT id, json_extract(data, '$.title') AS title FROM docs WHERE entity = 'conversation'",
        )
      ).map((r) => [r.id, r.title]),
    );
    const msgs = await this.store.query<{ id: string; parent: string; role: string; text: string | null; created: string | null }>(
      "SELECT id, parent, json_extract(data, '$.role') AS role, json_extract(data, '$.text') AS text, json_extract(data, '$.created_at') AS created " +
        "FROM docs WHERE entity = 'message' ORDER BY parent, substr(json_extract(data, '$.created_at'), 1, 19), rowid",
    );
    const first = new Map<string, string>();
    const question = new Map<string, string>();
    for (const r of msgs) {
      const cid = r.parent;
      const text = r.text ?? '';
      if (r.role === 'user') {
        question.set(cid, text);
        if (!first.has(cid)) first.set(cid, text);
        continue;
      }
      const asked = question.get(cid) ?? '';
      question.delete(cid);
      if (!asked.trim() && !text.trim()) continue;
      const title = title60(titles.get(cid) || first.get(cid) || 'Conversa');
      const askedShort = asked.replace(/\s+/g, ' ').trim().slice(0, 300);
      const reply = text.replace('(resposta interrompida)', '').trim();
      const pieces = splitText(reply, 700, 100);
      (pieces.length ? pieces : ['']).forEach((piece, i) => {
        const t = `Você: ${askedShort}\nA.RION: ${piece}`;
        out.push({
          key: `conversa:${cid}:${r.id}#${i}`,
          rel: `conversa:${cid}`,
          source: 'conversa',
          title,
          text: t,
          kind: 'nota',
          date: day(r.created),
          ref: cid,
          embed: docFormat(title, t),
        });
      });
    }
    const cache = new Map<string, { text: string; words: string[] }>();
    this.chunks = out.map((c) => {
      const full = `${c.title} ${c.text}`;
      const old = this.wordCache.get(c.key);
      const words = old && old.text === full ? old.words : tokens(full);
      cache.set(c.key, { text: full, words });
      return { ...c, words };
    });
    this.wordCache = cache;
    this.bm25 = new BM25(this.chunks.map((c) => c.words));
    this.revision = rev;
  }

  // ---------------- vetores ----------------
  private async vectors(): Promise<Map<string, Float32Array>> {
    if (!this.vecs) this.vecs = await this.store.allVectors();
    return this.vecs;
  }

  private async vectorOf(c: Chunk): Promise<Float32Array | undefined> {
    return (await this.vectors()).get(vecKey(c.embed));
  }

  /** Calcula e guarda os vetores que faltam. false se não deu (sem chave, sem cota ou sem internet). */
  private async embedMissing(texts: string[]): Promise<boolean> {
    const vecs = await this.vectors();
    const missing = [...new Set(texts.filter((t) => !vecs.has(vecKey(t))))];
    if (!missing.length) return true;
    const key = await this.geminiKey();
    if (!key) return false;
    try {
      const values = await gemini.embed(key, missing);
      for (let i = 0; i < missing.length; i++) {
        const k = vecKey(missing[i]);
        const v = Float32Array.from(values[i]);
        if (!v.length) return false;
        vecs.set(k, v);
        await this.store.putVector(k, v);
      }
      this.lastError = null;
      return true;
    } catch (e) {
      this.lastError = e instanceof Error ? e.message.slice(0, 200) : 'erro';
      return false;
    }
  }

  private async queryVector(query: string): Promise<Float32Array | null> {
    const k = vecKey(QUERY_PREFIX + query);
    const cached = this.queryVecs.get(k);
    if (cached) return cached;
    const key = await this.geminiKey();
    if (!key) return null;
    try {
      const [v] = await gemini.embed(key, [QUERY_PREFIX + query]);
      const vec = Float32Array.from(v);
      if (this.queryVecs.size > 200) this.queryVecs.clear();
      this.queryVecs.set(k, vec);
      return vec;
    } catch (e) {
      this.lastError = e instanceof Error ? e.message.slice(0, 200) : 'erro';
      return null;
    }
  }

  // ---------------- busca ----------------
  async search(query: string, k = 5, sources?: Set<ChunkSource>, excludeConversation?: string): Promise<Hit[]> {
    if (!query.trim()) return [];
    const { chunks, bm25 } = await this.corpus();
    const skip = excludeConversation ? `conversa:${excludeConversation}` : null;
    const pool = chunks.map((_, i) => i).filter((i) => (!sources || sources.has(chunks[i].source)) && chunks[i].rel !== skip);
    if (!pool.length) return [];
    const queryTerms = tokens(query);
    const { score: bm, coverage } = bm25.scores(queryTerms);
    const rareFirst = [...new Set(queryTerms)].sort((a, b) => (bm25.idf.get(b) ?? 0) - (bm25.idf.get(a) ?? 0));
    // memórias sempre têm vetor na hora; poucos arquivos novos também; conversas vêm do índice em segundo plano
    const vecs = await this.vectors();
    const now = pool.filter((i) => chunks[i].source === 'memoria').map((i) => chunks[i].embed);
    const fresh = pool.filter((i) => chunks[i].source === 'anexo' && !vecs.has(vecKey(chunks[i].embed))).map((i) => chunks[i].embed);
    let semantic = await this.embedMissing(fresh.length <= INLINE_EMBED ? [...now, ...fresh] : now);
    const sims = new Map<number, number>();
    let floor = LEXICAL_MIN;
    const qvec = semantic ? await this.queryVector(query) : null;
    semantic = !!qvec;
    if (qvec) {
      for (const i of pool) {
        const v = vecs.get(vecKey(chunks[i].embed));
        if (v) sims.set(i, cosine(qvec, v));
      }
      const known = [...sims.values()];
      floor = known.length ? Math.max(MIN_SIM, Math.max(...known) - RELATIVE_GAP) : 1;
    } else {
      for (const i of pool) sims.set(i, termCosine(query, `${chunks[i].title} ${chunks[i].text}`));
    }
    // candidatos: parecidos no sentido OU com as palavras da pergunta (mas não os de sentido claramente outro)
    const lexical = pool
      .filter((i) => coverage[i] >= LEX_COVERAGE && bm[i] > 0 && !(semantic && sims.has(i) && (sims.get(i) as number) < floor - LEX_MARGIN))
      .sort((a, b) => bm[b] - bm[a])
      .slice(0, 20);
    const byMeaning = pool
      .filter((i) => sims.has(i) && (sims.get(i) as number) >= floor)
      .sort((a, b) => (sims.get(b) as number) - (sims.get(a) as number))
      .slice(0, Math.max(k * 4, 20));
    const candidates = [...new Set([...byMeaning, ...lexical])];
    if (!candidates.length) return [];
    const stats = await this.stats();
    const today = Date.now();
    const feats = candidates.map((i) => {
      const c = chunks[i];
      const sim = sims.get(i) ?? (semantic ? MIN_SIM : LEXICAL_MIN);
      const s = stats[c.rel] ?? { used: 0, helpful: 0, unhelpful: 0 };
      const age = Math.max(0, Math.floor((today - Date.parse(`${c.date}T12:00:00`)) / 86400000));
      return memoryFeatures(sim, coverage[i], Number.isFinite(age) ? age : 0, s.used, s.helpful, s.unhelpful, c.kind);
    });
    const scores = this.ranker().score(feats);
    const hits: Hit[] = candidates.map((i, j) => ({
      chunk: chunks[i],
      similarity: feats[j][0],
      score: scores[j] + LEX_BOOST * coverage[i] - (chunks[i].source === 'conversa' ? CONVERSATION_PENALTY : 0),
      features: feats[j],
      coverage: coverage[i],
      terms: rareFirst.filter((t) => chunks[i].words.includes(t)),
    }));
    hits.sort((a, b) => b.score - a.score);
    const out: Hit[] = [];
    const perSource = new Map<string, number>();
    for (const h of hits) {
      const n = perSource.get(h.chunk.rel) ?? 0;
      if (n >= MAX_PER_SOURCE) continue;
      perSource.set(h.chunk.rel, n + 1);
      out.push(h);
      if (out.length >= k) break;
    }
    return out;
  }

  /** Quanto da memória aparece na resposta (0 a 1): a parte das palavras mais raras dela que a resposta repete. */
  usage(hit: Hit, reply: string): number {
    const words = new Set(tokens(reply));
    const idf = this.bm25?.idf ?? new Map<string, number>();
    const top = this.bm25?.maxIdf ?? 1;
    const terms = [...new Set(hit.chunk.words)].sort((a, b) => (idf.get(b) ?? top) - (idf.get(a) ?? top)).slice(0, 12);
    const total = terms.reduce((s, t) => s + (idf.get(t) ?? top), 0);
    if (!total) return 0;
    return terms.filter((t) => words.has(t)).reduce((s, t) => s + (idf.get(t) ?? top), 0) / total;
  }

  /** Já existe uma memória com esse conteúdo? (mesma ideia com outras palavras também conta) */
  async isDuplicate(title: string, text: string, exceptId?: string): Promise<boolean> {
    const { chunks } = await this.corpus();
    const mems = chunks.filter((c) => c.source === 'memoria' && c.ref !== exceptId);
    if (!mems.length) return false;
    const probe = docFormat(title, text);
    if (await this.embedMissing([...mems.map((c) => c.embed), probe])) {
      const vecs = await this.vectors();
      const p = vecs.get(vecKey(probe)) as Float32Array;
      return mems.some((c) => cosine(p, vecs.get(vecKey(c.embed)) as Float32Array) >= DUPLICATE_SIM);
    }
    return mems.some((c) => termCosine(probe, c.embed) >= LEXICAL_DUPLICATE);
  }

  // ---------------- índice em segundo plano ----------------
  /** Calcula os vetores de até `limit` trechos que ainda não têm (conversas e arquivos). Devolve quantos. */
  async indexPending(limit: number): Promise<number> {
    if (limit <= 0) return 0;
    const { chunks } = await this.corpus();
    const vecs = await this.vectors();
    const todo = [...new Set(chunks.filter((c) => !vecs.has(vecKey(c.embed))).map((c) => c.embed))].slice(0, limit);
    let done = 0;
    for (let i = 0; i < todo.length; i += 50) {
      const batch = todo.slice(i, i + 50);
      if (!(await this.embedMissing(batch))) break;
      done += batch.length;
    }
    return done;
  }

  /** Apaga vetores de trechos que não existem mais (conversa apagada, memória editada). */
  async cleanVectors(): Promise<number> {
    const { chunks } = await this.corpus();
    const keep = new Set(chunks.map((c) => vecKey(c.embed)));
    const removed = await this.store.deleteVectors(keep);
    if (removed && this.vecs) for (const k of [...this.vecs.keys()]) if (!keep.has(k)) this.vecs.delete(k);
    return removed;
  }

  /** O que já está na busca, por fonte (tela de Memórias). */
  async status(): Promise<{ trechos: number; com_vetor: number; pendentes: number; fontes: Partial<Record<ChunkSource, SourceCount>> }> {
    const { chunks } = await this.corpus();
    const vecs = await this.vectors();
    const fontes: Partial<Record<ChunkSource, SourceCount & { refs: Set<string> }>> = {};
    let withVec = 0;
    for (const c of chunks) {
      const f = (fontes[c.source] ??= { trechos: 0, com_vetor: 0, itens: 0, refs: new Set() });
      f.trechos++;
      f.refs.add(c.rel);
      if (vecs.has(vecKey(c.embed))) {
        f.com_vetor++;
        withVec++;
      }
    }
    const out: Partial<Record<ChunkSource, SourceCount>> = {};
    for (const [k, f] of Object.entries(fontes) as [ChunkSource, SourceCount & { refs: Set<string> }][]) {
      out[k] = { trechos: f.trechos, com_vetor: f.com_vetor, itens: f.refs.size };
    }
    return { trechos: chunks.length, com_vetor: withVec, pendentes: chunks.length - withVec, fontes: out };
  }

  /** As lições mais recentes (vão sempre nas instruções). */
  async lessons(): Promise<string[]> {
    const { chunks } = await this.corpus();
    return chunks
      .filter((c) => c.source === 'memoria' && c.kind === 'licao')
      .sort((a, b) => b.date.localeCompare(a.date))
      .slice(0, 8)
      .map((c) => `- ${c.title}: ${c.text.split('\n')[0].slice(0, 200)}`);
  }

  /** Preferências explícitas do usuário: vão sempre no prompt (antes dependiam da busca e às vezes não vinham). */
  async preferences(): Promise<string[]> {
    const { chunks } = await this.corpus();
    const seen = new Set<string>();
    return chunks
      .filter((c) => c.source === 'memoria' && c.kind === 'preferencia')
      .sort((a, b) => b.date.localeCompare(a.date))
      .filter((c) => (seen.has(c.title) ? false : (seen.add(c.title), true)))
      .slice(0, 12)
      .map((c) => {
        const text = c.text.replace(/\s+/g, ' ').trim();
        return `- ${c.title}: ${text.length > 400 ? text.slice(0, 397) + '...' : text}`;
      });
  }
}
