// Nome amigável dos modelos para as etiquetas ("gemini-3.6-flash" -> "Gemini 3.6 Flash").
export function modelLabel(model?: string | null): string {
  if (!model) return '';
  // Claude (modo 🧠 → Claude): "claude-opus-5-5" -> "Claude Opus 5.5"
  const claude = /^claude(?:-(opus|sonnet|haiku|fable)-(\d+)-(\d+))?/i.exec(model);
  if (claude) return claude[1] ? `Claude ${claude[1][0].toUpperCase()}${claude[1].slice(1)} ${claude[2]}.${claude[3]}` : 'Claude';
  const name = model.replace(/^groq:/, '');
  const groq = model.startsWith('groq:') || name.includes('/');
  const pretty = name
    .replace(/^(openai|qwen|meta-llama|google)\//, '')
    .replace(/^gemini-/i, 'Gemini ')
    .replace(/^gpt-oss-/i, 'GPT-OSS ')
    .replace(/^qwen/i, 'Qwen ')
    .replace(/-flash-lite$/i, ' Flash-Lite')
    .replace(/-flash$/i, ' Flash')
    .replace(/-(\d+b)$/i, ' $1')
    .replace(/\b(\d+)b\b/gi, '$1B') // tamanho do modelo: 120b -> 120B
    .replace(/\s+/g, ' ')
    .trim();
  return groq ? `${pretty} (Groq)` : pretty;
}

export function secondsLabel(seconds?: number | null): string {
  if (seconds == null) return '';
  return seconds < 10 ? `${seconds.toFixed(1).replace('.', ',')} s` : `${Math.round(seconds)} s`;
}
