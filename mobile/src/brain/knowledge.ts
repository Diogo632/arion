// Busca híbrida no celular (igual ao PC, server/airon/knowledge.py e memory.py): tudo o que ele sabe vira trechos
// (memórias, conversas antigas — uma troca por trecho — e arquivos de texto enviados), e a busca junta:
// - por significado: vetores do Gemini (guardados no banco do celular);
// - por palavras: BM25 (acha nomes, placas, números exatos), com "cobertura" das palavras da pergunta;
// e o ranking aprendido dá a ordem final.
import { plain } from './util';

const STOPWORDS = new Set(
  `a o e de da do das dos em no na nos nas um uma uns umas para pra pro por com sem que se ao aos as os
  eu tu ele ela nos vos eles elas me te lhe mim meu minha meus minhas seu sua seus suas nosso nossa
  isso isto esse essa este esta aquilo aquele aquela ai la aqui ali
  qual quais quando onde como quem porque pq oque sobre mais menos muito muita bem ja nao sim
  foi era ser ter tem tinha vai vou esta estou sao fazer faz fiz tenho estava pode posso quero queria
  voce voces vc arion lembra lembrar sabe falei falamos disse conversamos
  era eram mesmo mesma entao tambem ainda agora cade dessa desse disso nisso nesse nessa daquele daquela
  coisa coisas algo alguma algum tudo todo toda vez quanto quanta quantos quantas tipo acho preciso favor
  pode podia poderia seria tava ta tah ne aquilo dele dela deles delas pelo pela pelos pelas num numa`.split(/\s+/),
);

export function tokens(text: string): string[] {
  const out: string[] = [];
  for (let w of plain(text).match(/[a-z0-9]+/g) ?? []) {
    if (STOPWORDS.has(w) || (w.length < 3 && !/^\d+$/.test(w))) continue;
    if (w.length > 4 && w.endsWith('s') && !/^\d+$/.test(w)) w = w.slice(0, -1);
    out.push(w);
  }
  return out;
}

export function splitText(text: string, size = 900, overlap = 150): string[] {
  text = text.trim().replace(/\n{3,}/g, '\n\n');
  if (text.length <= size) return text ? [text] : [];
  const pieces: string[] = [];
  for (let block of text.split(/\n(?=#{1,6} )|\n\s*\n/)) {
    block = block.trim();
    while (block.length > size) {
      let cut = Math.max(block.lastIndexOf('. ', size), block.lastIndexOf('\n', size));
      cut = cut > size / 3 ? cut + 1 : size;
      pieces.push(block.slice(0, cut).trim());
      block = block.slice(cut).trim();
    }
    if (block) pieces.push(block);
  }
  const chunks: string[] = [];
  let current = '';
  for (const piece of pieces) {
    if (current && current.length + piece.length + 2 > size) {
      chunks.push(current);
      let tail = current.slice(-overlap);
      tail = tail.includes(' ') ? tail.slice(tail.indexOf(' ') + 1) : tail;
      current = overlap ? `${tail} ${piece}` : piece;
    } else current = current ? `${current}\n\n${piece}` : piece;
  }
  if (current) chunks.push(current);
  return chunks;
}

export class BM25 {
  n: number;
  idf = new Map<string, number>();
  maxIdf: number;
  private postings = new Map<string, [number, number][]>();
  private lengths: number[];
  private avg: number;

  constructor(
    docs: string[][],
    private k1 = 1.4,
    private b = 0.75,
  ) {
    this.n = docs.length;
    this.lengths = docs.map((d) => d.length);
    this.avg = this.n ? this.lengths.reduce((a, b2) => a + b2, 0) / this.n : 0;
    docs.forEach((doc, i) => {
      const counts = new Map<string, number>();
      for (const w of doc) counts.set(w, (counts.get(w) ?? 0) + 1);
      for (const [w, c] of counts) {
        const list = this.postings.get(w) ?? [];
        list.push([i, c]);
        this.postings.set(w, list);
      }
    });
    for (const [w, p] of this.postings) this.idf.set(w, Math.log(1 + (this.n - p.length + 0.5) / (p.length + 0.5)));
    this.maxIdf = this.n ? Math.log(1 + (this.n + 0.5) / 0.5) : 1;
  }

  /** Nota BM25 e cobertura (0 a 1: quanto do "peso" das palavras da pergunta o trecho tem). */
  scores(query: string[]): { score: number[]; coverage: number[] } {
    const score = new Array(this.n).fill(0);
    const covered = new Array(this.n).fill(0);
    const terms = [...new Set(query)];
    const total = terms.reduce((s, t) => s + (this.idf.get(t) ?? this.maxIdf), 0);
    if (!terms.length || !this.n || total <= 0) return { score, coverage: covered };
    for (const t of terms) {
      const idf = this.idf.get(t);
      if (idf === undefined) continue;
      for (const [i, tf] of this.postings.get(t) ?? []) {
        score[i] += (idf * (tf * (this.k1 + 1))) / (tf + this.k1 * (1 - this.b + (this.b * this.lengths[i]) / (this.avg || 1)));
        covered[i] += idf;
      }
    }
    return { score, coverage: covered.map((c) => c / total) };
  }
}

export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let d = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    d += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return d / (Math.sqrt(na) * Math.sqrt(nb) || 1);
}
