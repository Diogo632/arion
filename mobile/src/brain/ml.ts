// Aprendizado no celular, igual ao servidor do PC (server/airon/learning.py e os sinais do agent.py):
// 1. StylePolicy: bandido contextual com amostragem de Thompson (regressão linear bayesiana com esquecimento) que
//    escolhe o estilo da resposta (curta/média/longa × texto/tópicos) conforme a situação, arriscando mais onde
//    ainda não sabe e cada vez menos conforme ganha confiança.
// 2. MemoryRanker: regressão logística que aprende quais memórias ajudam (com peso: 👍/👎 valem mais que sinais).
// 3. Sinais automáticos: copiar, ouvir, escolher opção, agradecer (a favor); refazer, editar, parar, "não foi isso",
//    "mais curto"/"mais detalhes" (contra).
import { plain } from './util';

// ---------------- estilos e contexto ----------------
export const LENGTHS: Record<string, string> = {
  curta: 'Responda de forma curta e direta (até 3 frases), a menos que peçam detalhes.',
  media: 'Responda com tamanho médio: completo, mas sem rodeios.',
  longa: 'Responda de forma detalhada, explicando o raciocínio e dando exemplos.',
};
export const FORMATS: Record<string, string> = {
  texto: 'Escreva em parágrafos corridos.',
  topicos: 'Organize a resposta em tópicos curtos quando fizer sentido.',
};
export type Style = [string, string];
export const STYLES: Style[] = Object.keys(LENGTHS).flatMap((l) => Object.keys(FORMATS).map((f) => [l, f] as Style));
const DEFAULT: Style = ['media', 'texto'];

const TECH = /\b(codigo|python|erro|bug|script|programa|instalar|config|api|sql|planilha|excel|calcul|formula)/;
const ADVICE = /\b(devo|deveria|vale a pena|o que (voce )?acha|recomend|indica|qual (e )?(o |a )?melhor|compensa)/;
const CASUAL = /^(oi|ola|opa|e ai|eai|bom dia|boa tarde|boa noite|tudo bem|beleza|valeu|obrigad)/;
const PLANNING = /\b(organiz|planej|plano|roteiro|cronograma|passo a passo|checklist|lista de|agenda)/;
const EXPLAIN = /\b(o que (e|sao|significa)|como funciona|por que|porque|explic|qual a diferenca)/;

export const CONTEXT_NAMES = [
  'base',
  'pergunta',
  'longa',
  'codigo',
  'conselho',
  'papo',
  'planejamento',
  'explicacao',
  'voz',
  'celular',
  'noite',
  'projeto',
];

export function messageContext(message: string, o: { viaVoz?: boolean; device?: string; hour?: number; project?: boolean } = {}): number[] {
  const p = plain(message);
  const words = p.split(/\s+/).filter(Boolean).length;
  const hour = o.hour ?? new Date().getHours();
  return [
    1,
    message.includes('?') ? 1 : 0,
    message.length > 200 ? 1 : 0,
    TECH.test(p) ? 1 : 0,
    ADVICE.test(p) ? 1 : 0,
    words <= 6 && CASUAL.test(p) ? 1 : 0,
    PLANNING.test(p) ? 1 : 0,
    EXPLAIN.test(p) ? 1 : 0,
    o.viaVoz ? 1 : 0,
    (o.device ?? 'celular') === 'celular' ? 1 : 0,
    hour >= 22 || hour < 6 ? 1 : 0,
    o.project ? 1 : 0,
  ];
}

export function styleFeatures(style: Style, context: number[]): number[] {
  return STYLES.flatMap((s) => context.map((c) => (s[0] === style[0] && s[1] === style[1] ? c : 0)));
}

export const N_STYLE = STYLES.length * CONTEXT_NAMES.length;

// ---------------- álgebra mínima (matrizes pequenas, 72×72) ----------------
function cholesky(A: number[], n: number): number[] {
  const L = new Array(n * n).fill(0);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let s = A[i * n + j];
      for (let k = 0; k < j; k++) s -= L[i * n + k] * L[j * n + k];
      L[i * n + j] = i === j ? Math.sqrt(Math.max(s, 1e-12)) : s / L[j * n + j];
    }
  }
  return L;
}

function solveLower(L: number[], b: number[], n: number): number[] {
  const y = new Array(n).fill(0);
  for (let i = 0; i < n; i++) {
    let s = b[i];
    for (let k = 0; k < i; k++) s -= L[i * n + k] * y[k];
    y[i] = s / L[i * n + i];
  }
  return y;
}

function solveUpperT(L: number[], y: number[], n: number): number[] {
  // resolve Lᵀ x = y
  const x = new Array(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let s = y[i];
    for (let k = i + 1; k < n; k++) s -= L[k * n + i] * x[k];
    x[i] = s / L[i * n + i];
  }
  return x;
}

function gaussian(): number {
  let u = 0;
  while (u === 0) u = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * Math.random());
}

export type LinearTSState = { A: number[]; b: number[]; n: number; dim: number };

/** Regressão linear bayesiana com amostragem de Thompson e esquecimento gradual (igual ao PC). */
export class LinearTS {
  state: LinearTSState;
  constructor(
    public dim: number,
    state?: LinearTSState | null,
    public lam = 1,
    public decay = 0.997,
    public minSamples = 6,
  ) {
    this.state =
      state && state.dim === dim
        ? state
        : { A: Array.from({ length: dim * dim }, (_, i) => (i % (dim + 1) === 0 ? lam : 0)), b: new Array(dim).fill(0), n: 0, dim };
  }

  get ready(): boolean {
    return this.state.n >= this.minSamples;
  }

  mean(): number[] {
    const L = cholesky(this.state.A, this.dim);
    return solveUpperT(L, solveLower(L, this.state.b, this.dim), this.dim);
  }

  sample(scale: number): number[] {
    const L = cholesky(this.state.A, this.dim);
    const mean = solveUpperT(L, solveLower(L, this.state.b, this.dim), this.dim);
    if (scale <= 0) return mean;
    // θ = média + escala · L⁻ᵀ z  (covariância = escala² · A⁻¹)
    const noise = solveUpperT(L, Array.from({ length: this.dim }, gaussian), this.dim);
    return mean.map((m, i) => m + scale * noise[i]);
  }

  update(x: number[], reward: number, weight = 1, count = true): void {
    if (x.length !== this.dim) return;
    const { A, b } = this.state;
    const d = this.decay;
    for (let i = 0; i < this.dim; i++) {
      for (let j = 0; j < this.dim; j++) {
        A[i * this.dim + j] = d * A[i * this.dim + j] + (i === j ? (1 - d) * this.lam : 0) + weight * x[i] * x[j];
      }
      b[i] = d * b[i] + weight * reward * x[i];
    }
    if (count) this.state.n += 1;
  }
}

const dot = (a: number[], b: number[]) => a.reduce((s, v, i) => s + v * b[i], 0);

export type StyleChoice = { name: string; hint: string; features: number[]; explored: boolean };

export class StylePolicy {
  model: LinearTS;
  constructor(
    state?: LinearTSState | null,
    public exploreRate = 0.15,
  ) {
    this.model = new LinearTS(N_STYLE, state);
    if (this.model.state.n === 0 && this.model.state.b.every((v) => v === 0)) {
      const base = CONTEXT_NAMES.map((_, i) => (i === 0 ? 1 : 0));
      const prior = styleFeatures(DEFAULT, base);
      this.model.state.b = this.model.state.b.map((v, i) => v + 0.25 * prior[i]);
    }
  }

  choose(context: number[], lengths?: string[]): StyleChoice {
    const options = STYLES.filter((s) => !lengths?.length || lengths.includes(s[0]));
    const list = options.length ? options : STYLES;
    const X = list.map((s) => styleFeatures(s, context));
    const mean = this.model.mean();
    const sampled = this.model.sample(this.exploreRate * 2);
    const sScores = X.map((x) => dot(x, sampled));
    const mScores = X.map((x) => dot(x, mean));
    const idx = sScores.indexOf(Math.max(...sScores));
    const best = mScores.indexOf(Math.max(...mScores));
    const [length, format] = list[idx];
    return { name: `${length}/${format}`, hint: `${LENGTHS[length]} ${FORMATS[format]}`, features: X[idx], explored: idx !== best };
  }

  learn(features: number[], reward: number, weight = 1): void {
    this.model.update(features, reward, weight);
  }

  preferences(): Record<string, { estilo: string; chance_de_gostar: number } | null> {
    const cases: Record<string, string> = {
      conversa: 'oi, tudo bem',
      pergunta: 'o que é isso?',
      tecnica: 'como corrijo esse erro no python?',
    };
    const out: Record<string, { estilo: string; chance_de_gostar: number } | null> = {};
    const mean = this.model.mean();
    for (const [label, message] of Object.entries(cases)) {
      if (!this.model.ready) {
        out[label] = null;
        continue;
      }
      const ctx = messageContext(message, { hour: 12 });
      const scores = STYLES.map((s) => dot(styleFeatures(s, ctx), mean));
      const i = scores.indexOf(Math.max(...scores));
      out[label] = { estilo: STYLES[i].join('/'), chance_de_gostar: Math.round(Math.min(1, Math.max(0, (scores[i] + 1) / 2)) * 100) / 100 };
    }
    return out;
  }
}

export function shorter(length: string): string | null {
  const order = Object.keys(LENGTHS);
  const i = order.indexOf(length);
  return i > 0 ? order[i - 1] : null;
}

export function longer(length: string): string | null {
  const order = Object.keys(LENGTHS);
  const i = order.indexOf(length);
  return i >= 0 && i < order.length - 1 ? order[i + 1] : null;
}

// ---------------- ranking de memórias ----------------
export const MEMORY_KINDS = ['fato', 'preferencia', 'licao', 'pesquisa', 'nota'];

export function memoryFeatures(
  similarity: number,
  lexical: number,
  ageDays: number,
  used: number,
  helpful: number,
  unhelpful: number,
  kind: string,
): number[] {
  return [
    similarity,
    lexical,
    Math.exp(-Math.max(ageDays, 0) / 60),
    Math.log1p(used),
    (helpful + 1) / (helpful + unhelpful + 2),
    ...MEMORY_KINDS.map((k) => (k === kind ? 1 : 0)),
  ];
}

export type LogisticState = { w: number[]; b: number; t: number; seen: number; labels: number[] };

export class OnlineLogistic {
  state: LogisticState;
  constructor(
    public n: number,
    public minSamples = 10,
    state?: LogisticState | null,
  ) {
    this.state = state && state.w.length === n ? state : { w: new Array(n).fill(0), b: 0, t: 0, seen: 0, labels: [] };
  }
  get ready(): boolean {
    return this.state.seen >= this.minSamples && this.state.labels.includes(0) && this.state.labels.includes(1);
  }
  prob(x: number[]): number {
    return 1 / (1 + Math.exp(-(this.state.b + dot(this.state.w, x))));
  }
  learn(x: number[], y: number, weight = 1): void {
    const s = this.state;
    s.t += 1;
    const lr = (0.5 / Math.sqrt(s.t)) * weight;
    const g = this.prob(x) - y;
    s.w = s.w.map((w, i) => w * (1 - lr * 1e-3) - lr * g * x[i]);
    s.b -= lr * g;
    s.seen += 1;
    if (!s.labels.includes(y)) s.labels.push(y);
  }
}

export class MemoryRanker {
  model: OnlineLogistic;
  constructor(state?: LogisticState | null) {
    this.model = new OnlineLogistic(5 + MEMORY_KINDS.length, 10, state);
  }
  score(features: number[][]): number[] {
    const licao = 5 + MEMORY_KINDS.indexOf('licao');
    const pref = 5 + MEMORY_KINDS.indexOf('preferencia');
    return features.map((x) =>
      this.model.ready ? 0.6 * x[0] + 0.4 * this.model.prob(x) : x[0] + 0.03 * x[2] + 0.03 * (x[licao] + x[pref]),
    );
  }
  learn(features: number[], liked: boolean, weight = 1): void {
    this.model.learn(features, liked ? 1 : 0, weight);
  }
}

// ---------------- sinais ----------------
export const SIGNALS: Record<string, number> = {
  gostei: 1,
  nao_gostei: -1,
  copiou: 0.5,
  ouviu: 0.2,
  opcao: 0.4,
  agradeceu: 0.6,
  corrigiu: -0.7,
  mais_curto: -0.5,
  mais_detalhe: -0.4,
  refez: -0.6,
  editou: -0.4,
  parou: -0.3,
};
export const EXPLICIT = new Set(['gostei', 'nao_gostei']);

const FOLLOWUPS: [string, RegExp][] = [
  ['corrigiu', /\b(nao (foi|e|era) (bem )?isso|errad|nao entend|entendeu errado|nao faz sentido|incorret|nao e assim)/],
  ['mais_curto', /\b(mais curt|resum|muito long|encurt|so o essencial|direto ao ponto|sem enrolar|menor)/],
  ['mais_detalhe', /\b(mais detalh|explica melhor|aprofund|mais complet|desenvolv|da um exemplo|mais exemplos)/],
  ['agradeceu', /^(obrigad|valeu|vlw|perfeito|otimo|show|top|massa|excelente|isso mesmo|exatamente|maravilha|muito bom|ajudou|boa)/],
];

/** O que a sua mensagem seguinte diz sobre a resposta anterior (ou null). */
export function followupSignal(text: string, options?: string[] | null): string | null {
  if (options?.some((o) => o && text.includes(o))) return 'opcao';
  const p = plain(text).slice(0, 160);
  for (const [kind, re] of FOLLOWUPS) {
    if (re.test(p)) {
      if (kind === 'agradeceu' && p.split(/\s+/).length > 12) continue;
      return kind;
    }
  }
  return null;
}
