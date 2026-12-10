// Qual IA responde, no celular (igual ao servidor do PC):
// - a lista de modelos é tentada em ordem; nomes com "groq:" vão para o Groq (só texto);
// - modelo sem cota (429) fica "de molho" pelo tempo que o serviço mandar esperar e é pulado na hora;
// - modelo que fica 20 s sem escrever nem usar ferramenta é abandonado (o Gemini grátis às vezes trava);
// - se a cota acaba no meio da resposta, onReset avisa a tela para apagar o começo e a resposta recomeça no próximo;
// - perguntas simples começam pelos modelos rápidos (SIMPLE_MODELS).
// As ferramentas rodam aqui também: o modelo pede, runTool executa, e a conversa continua até a resposta final.
import * as gemini from './gemini';
import type { Content, FunctionDeclaration, Part } from './gemini';
import * as groq from './groq';
import { streamingFetch } from './net';

export const MODELS = [
  'gemini-3.6-flash',
  'gemini-3.5-flash-lite',
  'groq:openai/gpt-oss-120b',
  'groq:openai/gpt-oss-20b',
  'groq:qwen/qwen3.8-27b',
  'gemini-3.8-flash',
];
export const SIMPLE_MODELS = ['groq:openai/gpt-oss-120b', 'gemini-3.5-flash-lite', 'groq:openai/gpt-oss-20b', 'gemini-3.6-flash'];
export const CHEAP_MODELS = ['gemini-3.5-flash-lite', 'groq:openai/gpt-oss-20b', 'gemini-3.6-flash'];
// "Pensar mais" (botão 🧠): modelos fortes primeiro, o Flash-Lite só no fim (igual a AIRON_THINK_MODELS no PC)
export const THINK_MODELS = [
  'gemini-3.6-flash',
  'groq:openai/gpt-oss-120b',
  'gemini-3.8-flash',
  'gemini-3.5-flash-lite',
  'groq:openai/gpt-oss-20b',
];

const FIRST_TEXT_MS = 20000;
const THINK_FIRST_TEXT_MS = 60000; // raciocínio alto demora para começar a escrever
const GEMINI_ROUNDS = 8;
const GROQ_ROUNDS = 5;
const DEFAULT_REST_MS = 60000;

export type Keys = { gemini: string; groq?: string };
export type RunTool = (name: string, args: Record<string, unknown>) => Promise<string>;
export type ConverseOptions = {
  keys: Keys;
  system: string;
  history: Content[];
  user: Part[];
  tools: FunctionDeclaration[];
  runTool: RunTool;
  models?: string[];
  onText?: (text: string) => void;
  onReset?: () => void;
  onActivity?: () => void; // uma ferramenta começou (conta como "está trabalhando" para o tempo-limite)
  think?: boolean; // "Pensar mais": raciocínio alto no Gemini e no Groq
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
};
export type ConverseResult = { reply: string; model: string; interrupted: boolean };

export class AllModelsFailed extends Error {}
export class MediaNeedsGemini extends Error {}
/** O filtro do Gemini bloqueou e não havia outro provedor que respondesse. */
export class ContentBlocked extends Error {}

const resting = new Map<string, number>(); // modelo → até quando fica de molho
const noQuota = new Set<string>(); // de molho por falta de cota (429): nem o "Pensar mais" tenta

export function isResting(model: string, now = Date.now()): boolean {
  return (resting.get(model) ?? 0) > now;
}

function rest(model: string, ms: number | null, quota = false) {
  resting.set(model, Date.now() + (ms ?? DEFAULT_REST_MS));
  if (quota) noQuota.add(model);
  else noQuota.delete(model);
}

function hasMedia(parts: Part[]): boolean {
  return parts.some((p) => p.inlineData || p.fileData);
}

class Stalled extends Error {}

/** Uma resposta completa (com ferramentas), tentando os modelos em ordem. */
export async function converse(o: ConverseOptions): Promise<ConverseResult> {
  const media = hasMedia(o.user) || o.history.some((c) => hasMedia(c.parts));
  const list = (o.models ?? MODELS).filter((m) => (m.startsWith(groq.PREFIX) ? !!o.keys.groq && !media : true));
  let streamed = false;
  let last: unknown = null;
  let blocked = false;
  for (const model of list) {
    // no "Pensar mais" o usuário aceita esperar: um modelo só instável (não sem cota) é tentado de novo
    const skip = isResting(model) && (!o.think || noQuota.has(model));
    if (skip && list.some((m) => !isResting(m))) continue;
    if (blocked && !model.startsWith(groq.PREFIX)) continue; // os outros Gemini usam o mesmo filtro
    if (o.signal?.aborted) break;
    if (streamed) o.onReset?.(); // a resposta anterior ficou pela metade: a tela apaga e recomeça
    streamed = false;
    try {
      const reply = await attempt(model, o, () => (streamed = true));
      return { reply: reply.text, model, interrupted: reply.interrupted };
    } catch (e) {
      last = e;
      if (o.signal?.aborted) return { reply: '', model, interrupted: true };
      if (e instanceof gemini.GeminiBlocked) {
        blocked = true; // não é culpa do modelo: não fica de molho
      } else if (e instanceof gemini.GeminiError) {
        if (!e.retryable) throw e;
        rest(model, e.status === 429 ? gemini.retryDelayMs(e.message) : 30000, e.status === 429);
      } else if (e instanceof groq.GroqError) {
        if (!e.retryable) throw e;
        rest(model, e.retryAfterMs ?? (e.status === 429 ? DEFAULT_REST_MS : 30000), e.status === 429);
      } else if (!(e instanceof Stalled) && !(e instanceof TypeError)) {
        throw e;
      }
    }
  }
  if (blocked && last instanceof gemini.GeminiBlocked) throw new ContentBlocked(last.message);
  if (media && !o.keys.groq) throw new AllModelsFailed('Nenhum modelo do Gemini respondeu.');
  if (media) throw new MediaNeedsGemini('O Gemini não respondeu e o Groq não lê imagens, áudio, vídeo nem PDF.');
  throw new AllModelsFailed(`Nenhum modelo respondeu (${last instanceof Error ? last.message : 'erro'})`);
}

async function attempt(model: string, o: ConverseOptions, markStreamed: () => void): Promise<{ text: string; interrupted: boolean }> {
  // tempo-limite do primeiro sinal de vida: sem texto nem ferramenta em 20 s, passa para o próximo modelo
  const controller = new AbortController();
  const stop = () => controller.abort();
  o.signal?.addEventListener('abort', stop);
  let alive = false;
  let stalled = false;
  const timer = setTimeout(
    () => {
      if (!alive) {
        stalled = true;
        controller.abort();
      }
    },
    o.think ? THINK_FIRST_TEXT_MS : FIRST_TEXT_MS,
  );
  let partial = ''; // o que já apareceu (fica salvo se você apertar Parar)
  const onText = (t: string) => {
    alive = true;
    partial += t;
    markStreamed();
    o.onText?.(t);
  };
  const runTool: RunTool = async (name, args) => {
    alive = true;
    o.onActivity?.();
    return o.runTool(name, args);
  };
  const fetchImpl = o.fetchImpl ?? streamingFetch;
  try {
    const text = model.startsWith(groq.PREFIX)
      ? await groqLoop(model.slice(groq.PREFIX.length), o, runTool, onText, controller.signal, fetchImpl)
      : await geminiLoop(model, o, runTool, onText, controller.signal, fetchImpl);
    return { text, interrupted: false };
  } catch (e) {
    if (stalled) throw new Stalled(`${model} ficou ${(o.think ? THINK_FIRST_TEXT_MS : FIRST_TEXT_MS) / 1000} s sem responder`);
    if (o.signal?.aborted) return { text: partial.trim(), interrupted: true };
    throw e;
  } finally {
    clearTimeout(timer);
    o.signal?.removeEventListener('abort', stop);
  }
}

async function geminiLoop(
  model: string,
  o: ConverseOptions,
  runTool: RunTool,
  onText: (t: string) => void,
  signal: AbortSignal,
  fetchImpl: typeof fetch,
): Promise<string> {
  const contents: Content[] = [...o.history, { role: 'user', parts: o.user }];
  let text = '';
  for (let round = 0; round <= GEMINI_ROUNDS; round++) {
    const useTools = round < GEMINI_ROUNDS && o.tools.length > 0;
    const content = await gemini.streamGenerate(
      o.keys.gemini,
      model,
      {
        systemInstruction: { parts: [{ text: o.system }] },
        contents,
        ...(useTools ? { tools: [{ functionDeclarations: o.tools }] } : {}),
        ...(o.think ? { generationConfig: { thinkingConfig: { thinkingLevel: 'high' } } } : {}),
      },
      (t) => {
        text += t;
        onText(t);
      },
      signal,
      fetchImpl,
    );
    const calls = content.parts.filter((p) => p.functionCall);
    if (!calls.length) return gemini.textOf(content) || text.trim() || 'Não consegui gerar uma resposta agora. Pode reformular a pergunta?';
    contents.push({ role: 'model', parts: content.parts }); // devolve as assinaturas de pensamento do Gemini 3
    const responses: Part[] = [];
    for (const p of calls) {
      const call = p.functionCall as { name: string; args?: Record<string, unknown> };
      responses.push({ functionResponse: { name: call.name, response: { result: await runTool(call.name, call.args ?? {}) } } });
    }
    contents.push({ role: 'user', parts: responses });
  }
  return text.trim() || 'Não consegui concluir. Pode reformular a pergunta?';
}

const FRUGAL = '\n\n(Seja econômico com ferramentas: no máximo 2 pesquisas e 1 página por resposta.)';

async function groqLoop(
  model: string,
  o: ConverseOptions,
  runTool: RunTool,
  onText: (t: string) => void,
  signal: AbortSignal,
  fetchImpl: typeof fetch,
): Promise<string> {
  const messages = groq.messagesFrom(o.system + FRUGAL, [...o.history.slice(-8), { role: 'user', parts: o.user }]);
  const tools = groq.toolsFor(o.tools);
  let text = '';
  for (let round = 0; round <= GROQ_ROUNDS; round++) {
    const r = await groq.streamRound(
      o.keys.groq as string,
      model,
      messages,
      round < GROQ_ROUNDS ? tools : [],
      (t) => {
        text += t;
        onText(t);
      },
      signal,
      fetchImpl,
      o.think,
    );
    if (!r.calls.length) return r.text.trim() || text.trim() || 'Não consegui gerar uma resposta agora. Pode reformular a pergunta?';
    messages.push({ role: 'assistant', content: r.text || null, tool_calls: r.calls });
    for (const call of r.calls) {
      let args: Record<string, unknown> = {};
      try {
        args = JSON.parse(call.function.arguments || '{}');
      } catch {
        args = {};
      }
      messages.push({ role: 'tool', tool_call_id: call.id, content: await runTool(call.function.name, args) });
    }
  }
  return text.trim() || 'Não consegui concluir. Pode reformular a pergunta?';
}

/** Texto simples, sem ferramentas (resumos, extração de memórias), começando pelos modelos baratos. */
export async function complete(
  keys: Keys,
  system: string,
  prompt: string,
  models: string[] = CHEAP_MODELS,
): Promise<{ text: string; model: string }> {
  const r = await converse({ keys, system, history: [], user: [{ text: prompt }], tools: [], runTool: async () => '', models });
  return { text: r.reply, model: r.model };
}
