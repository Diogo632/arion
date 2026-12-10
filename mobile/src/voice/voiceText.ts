// Texto da voz, igual ao PC (server/airon/voice.py): o que tirar antes de ler em voz alta e como julgar a certeza
// do Whisper (fala boa, fala duvidosa que o app pede para conferir, ou ruído que é descartado).

// frases que o Whisper "inventa" em trechos sem fala (vêm de legendas de vídeos usadas no treino)
const HALLUCINATIONS = /amara\.org|legendas pela comunidade|legendado por|^\W*legenda|obrigad[oa] por assistir|inscreva-se no canal|deixe seu like|até o próximo vídeo/i;
const EMOJI = /[\u{1F000}-\u{1FAFF}☀-➿️‍]/gu;
const NAME_ONLY = /^(?:\W*(?:a\.?\s?rion|arion|ariom|árion)\W*)+$/i; // "A.RION." / "A.RION. A.RION."

// Grau de certeza do Whisper (verbose_json), calibrado no PC em 20/11/2026 com fala, ruído e silêncio
const NO_SPEECH_DROP = 0.6;
const LOGPROB_DROP = -1.0;
const SHORT_WORDS = 3;
const SHORT_NO_SPEECH_DROP = 0.05;
const LOGPROB_DOUBT = -0.6;
const NO_SPEECH_DOUBT = 0.35;

export type Segment = { start?: number; end?: number; avg_logprob?: number; no_speech_prob?: number };

export function scores(segments: Segment[]): { logprob: number; noSpeech: number } {
  const durations = segments.map((s) => Math.max(0.01, Number(s.end ?? 0) - Number(s.start ?? 0)));
  const total = durations.reduce((a, b) => a + b, 0) || 1;
  const logprob = segments.reduce((sum, s, i) => sum + Number(s.avg_logprob ?? 0) * durations[i], 0) / total;
  const noSpeech = segments.reduce((sum, s, i) => sum + Number(s.no_speech_prob ?? 0) * durations[i], 0) / total;
  return { logprob, noSpeech };
}

export function cleanTranscript(text: string): string {
  text = (text ?? '').split(/\s+/).filter(Boolean).join(' ');
  if (HALLUCINATIONS.test(text) || NAME_ONLY.test(text)) return '';
  const sentences = text
    .replace(/([.!?])\s+/g, '$1\n')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  if (sentences.length >= 3 && new Set(sentences.map((s) => s.toLowerCase())).size === 1) return sentences[0];
  return text;
}

/** Tira do texto o que não faz sentido ler em voz alta: markdown, código, links e emojis. */
export function cleanForSpeech(text: string): string {
  let t = text.replace(/\bA\.RION\b/gi, 'Arion'); // senão a voz lê "A ponto Rion"
  t = t.replace(/```[\s\S]*?(```|$)/g, ' (trecho de código) ');
  t = t.replace(/`([^`]*)`/g, '$1');
  t = t.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ');
  t = t.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  t = t.replace(/https?:\/\/\S+/g, ' ');
  t = t.replace(/^\s{0,3}#{1,6}\s*/gm, '');
  t = t.replace(/^\s*>\s?/gm, '');
  // itens de lista: vírgula entre eles (pausa curta) e ponto só no último, em vez de um ponto final em cada um
  t = t.replace(/^\s*(?:[-*+•]|\d{1,2}[.)])\s+(.+?)\s*$/gm, (_all, item: string) => `\u0001${item}`);
  t = t.replace(/\u0001([^\n]*?)([.!?:;,]?)\n(?=\u0001)/g, (_all, item: string, end: string) => `${item}${end || ','}\n`);
  t = t.replace(/\u0001/g, '');
  t = t.replace(/^\s*\|?\s*:?-{3,}.*$/gm, '');
  t = t.replace(/\|/g, ', ');
  t = t.replace(/(\*\*|__|~~|\*|_)(\S(?:.*?\S)?)\1/g, '$2');
  t = t.replace('(resposta interrompida)', '');
  t = t.replace(EMOJI, '');
  t = t.replace(/\s+[—–]\s+/g, ', '); // travessão: pausa curta
  t = t.replace(/\s*\(id [\w-]+\)/gi, ''); // ids internos de lembrete/tarefa não se leem
  t = t.replace(/(^|[.!?]\s+)ex\.:?\s/gi, (_all, before: string) => `${before}Por exemplo, `);
  t = t.replace(/\bex\.:?\s/gi, 'por exemplo, ');
  t = t.replace(/\b(\d{1,2})h(\d{2})\b/g, '$1:$2'); // 18h30 -> 18:30 (a voz lê "dezoito e trinta")
  t = t.replace(/\b(\d{1,2})h\b/g, (_all, h: string) => `${h} ${h === '1' ? 'hora' : 'horas'}`); // 5h -> 5 horas
  const lines = t.split('\n').map((l) => l.trim()).filter(Boolean);
  t = lines.map((l) => (/[.!?:;,]$/.test(l) ? l : `${l}.`)).join(' ');
  t = t.replace(/\s+/g, ' ');
  return t.replace(/\s+([.,!?;:])/g, '$1').trim();
}

/** Usa o grau de certeza do Whisper: texto vazio = descartado (ruído, silêncio, invenção). */
export function judge(text: string, segments: Segment[]): { text: string; uncertain: boolean } {
  const clean = cleanTranscript(text);
  if (!clean || !segments.length) return { text: clean, uncertain: false };
  const { logprob, noSpeech } = scores(segments);
  const short = clean.split(' ').length <= SHORT_WORDS;
  if (noSpeech >= NO_SPEECH_DROP || logprob < LOGPROB_DROP || (short && noSpeech >= SHORT_NO_SPEECH_DROP)) return { text: '', uncertain: false };
  if (short) return { text: clean, uncertain: false };
  return { text: clean, uncertain: logprob < LOGPROB_DOUBT || noSpeech >= NO_SPEECH_DOUBT };
}
