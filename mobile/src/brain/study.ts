// Treino de idiomas no celular: as mesmas regras do PC (server/airon/study.py).
//   study_card {id, idioma: 'de'|'en', frente (pt), verso (no idioma), dica, caixa, proxima: 'AAAA-MM-DD', acertos, erros,
//               nova, estreia?, origem, criada_em, ultima}
//   study_log  {id: 'idioma|AAAA-MM-DD', idioma, dia, revisados, acertos}   (dias seguidos = sequência 🔥)
import { dayKey } from './tasks';

export type StudyLang = 'de' | 'en';
export type StudyCard = {
  id: string;
  idioma: StudyLang;
  frente: string;
  verso: string;
  dica: string;
  caixa: number;
  proxima: string;
  acertos: number;
  erros: number;
  nova: boolean;
  estreia?: string;
  origem?: string;
  criada_em: string;
  ultima: string | null;
};
export type StudyLog = { id: string; idioma: StudyLang; dia: string; revisados: number; acertos: number };
export type StudyStats = {
  total: number;
  para_hoje: number;
  novos: number;
  aprendidos: number;
  sequencia: number;
  hoje: { revisados: number; acertos: number };
};
export type StudySession = StudyStats & { idioma: StudyLang; nome: string; voz: string; cartoes: StudyCard[] };
export type StudyInput = { frente: string; verso: string; dica?: string };

export const LANGS: Record<StudyLang, string> = { de: 'alemão', en: 'inglês' };
export const LEVELS: Record<StudyLang, string> = { de: 'iniciante (A1): palavras e frases do dia a dia', en: 'básico indo para o intermediário (A2/B1)' };
export const STUDY_VOICES: Record<StudyLang, string> = { de: 'de-DE-KatjaNeural', en: 'en-US-JennyNeural' };
export const INTERVALS = [0, 1, 2, 4, 7, 15, 30, 60];
export const NEW_PER_DAY = 5;
export const SESSION_MAX = 20;
export const LEARNED_BOX = 4;

export function normAnswer(text: string): string {
  return (text || '')
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\w\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .join(' ');
}

function ratio(a: string, b: string): number {
  // parecido com o SequenceMatcher do Python: 2 * letras em comum (na ordem) / total
  const m = a.length;
  const n = b.length;
  if (!m && !n) return 1;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1]);
  return (2 * dp[m][n]) / (m + n);
}

const ARTICLE = /^(der|die|das|to|the|a|an) /;

/** 'certo', 'quase' (um errinho) ou 'errado'; aceita qualquer opção separada por / ou ; e artigo opcional. */
export function gradeAnswer(answer: string, expected: string): 'certo' | 'quase' | 'errado' {
  const a = normAnswer(answer);
  if (!a) return 'errado';
  let best = 0;
  for (const option of expected.split(/[/;]| ou /)) {
    const e = normAnswer(option);
    if (!e) continue;
    for (const v of new Set([e, e.replace(ARTICLE, '')])) {
      if (a === v || a.replace(ARTICLE, '') === v) return 'certo';
      best = Math.max(best, ratio(a, v));
    }
  }
  return best >= 0.8 ? 'quase' : 'errado';
}

const addDays = (day: string, n: number) => {
  const [y, m, d] = day.split('-').map(Number);
  return dayKey(new Date(y, m - 1, d + n));
};

export function studyStats(cards: StudyCard[], logs: StudyLog[], lang: StudyLang, today: string): StudyStats {
  const byId = new Map(logs.filter((l) => l.idioma === lang).map((l) => [l.id, l]));
  let day = byId.has(`${lang}|${today}`) ? today : addDays(today, -1);
  let streak = 0;
  while (byId.has(`${lang}|${day}`)) {
    streak++;
    day = addDays(day, -1);
  }
  const t = byId.get(`${lang}|${today}`);
  return {
    total: cards.length,
    para_hoje: cards.filter((c) => !c.nova && c.proxima <= today).length,
    novos: cards.filter((c) => c.nova).length,
    aprendidos: cards.filter((c) => c.caixa >= LEARNED_BOX).length,
    sequencia: streak,
    hoje: { revisados: t?.revisados ?? 0, acertos: t?.acertos ?? 0 },
  };
}

export function buildSession(cards: StudyCard[], logs: StudyLog[], lang: StudyLang, today: string): StudySession {
  const due = cards.filter((c) => !c.nova && c.proxima <= today).sort((a, b) => a.caixa - b.caixa || a.proxima.localeCompare(b.proxima));
  const started = cards.filter((c) => c.estreia === today).length;
  const fresh = cards.filter((c) => c.nova).slice(0, Math.max(0, NEW_PER_DAY - started));
  return { idioma: lang, nome: LANGS[lang], voz: STUDY_VOICES[lang], cartoes: [...due, ...fresh].slice(0, SESSION_MAX), ...studyStats(cards, logs, lang, today) };
}

/** Acertou: sobe de caixa e volta mais tarde; errou: caixa 0, volta hoje. */
export function answerCard(card: StudyCard, correct: boolean, today: string, now: string): StudyCard {
  const caixa = correct ? Math.min(card.caixa + 1, INTERVALS.length - 1) : 0;
  return {
    ...card,
    caixa,
    acertos: card.acertos + (correct ? 1 : 0),
    erros: card.erros + (correct ? 0 : 1),
    proxima: addDays(today, INTERVALS[caixa]),
    estreia: card.nova ? today : card.estreia,
    nova: false,
    ultima: now,
  };
}

export function generationPrompt(lang: StudyLang, n: number, existing: string[], theme = ''): string {
  return (
    `Crie ${n} cartões de estudo de ${LANGS[lang]} para um brasileiro de nível ${LEVELS[lang]}` +
    (theme ? `, sobre: ${theme}` : ', com palavras e expressões muito usadas no dia a dia, no trabalho com tecnologia e em viagem') +
    '. Cada cartão: "frente" (em português), "verso" (no idioma; no alemão, substantivos com o artigo, ex.: "der Hund") ' +
    'e "dica" (uma frase curta de exemplo no idioma, com a tradução entre parênteses). Varie: palavras, verbos e frases curtas. ' +
    `Não repita nenhum destes: ${existing.slice(-150).join(', ') || '(nenhum ainda)'}.\n` +
    'Responda só com JSON, sem comentários: [{"frente": "...", "verso": "...", "dica": "..."}]'
  );
}

export function parseCards(text: string): StudyInput[] {
  const m = /\[[\s\S]*\]/.exec(text || '');
  try {
    const items = m ? (JSON.parse(m[0]) as unknown) : [];
    return Array.isArray(items) ? items.filter((i): i is StudyInput => !!i && typeof i === 'object' && 'frente' in i && 'verso' in i) : [];
  } catch {
    return [];
  }
}
