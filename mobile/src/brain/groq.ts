// Groq (gratuito e muito rápido), reserva do Gemini no celular, igual ao servidor do PC: API no formato da OpenAI,
// com ferramentas e resposta em tempo real. Só texto: perguntas sobre imagem, áudio, vídeo ou PDF ficam com o Gemini.
import type { Content, FunctionDeclaration, Part, Schema } from './gemini';
import { sseData } from './sse';

const URL_CHAT = 'https://api.groq.com/openai/v1/chat/completions';
export const PREFIX = 'groq:';

export class GroqError extends Error {
  constructor(
    public status: number,
    message: string,
    public retryAfterMs: number | null = null,
  ) {
    super(message);
  }
  get retryable() {
    return this.status === 429 || this.status >= 500 || this.status === 404;
  }
}

type ToolCall = { id: string; type: 'function'; function: { name: string; arguments: string } };
export type GroqMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };

function jsonSchema(s: Schema): Record<string, unknown> {
  const out: Record<string, unknown> = { type: s.type.toLowerCase() };
  if (s.description) out.description = s.description;
  if (s.enum) out.enum = s.enum;
  if (s.items) out.items = jsonSchema(s.items);
  if (s.properties) out.properties = Object.fromEntries(Object.entries(s.properties).map(([k, v]) => [k, jsonSchema(v)]));
  if (s.required) out.required = s.required;
  return out;
}

export function toolsFor(declarations: FunctionDeclaration[]) {
  return declarations.map((d) => ({
    type: 'function' as const,
    function: { name: d.name, description: d.description, parameters: jsonSchema(d.parameters) },
  }));
}

/** Converte o histórico no formato do Gemini para o do Groq: só texto (mídia vira só o nome do arquivo). */
export function messagesFrom(system: string, contents: Content[]): GroqMessage[] {
  const text = (parts: Part[]) =>
    parts
      .map((p) =>
        typeof p.text === 'string' && !p.thought ? p.text : p.inlineData || p.fileData ? '(conteúdo de mídia: só o Gemini lê)' : '',
      )
      .filter(Boolean)
      .join('\n');
  const out: GroqMessage[] = [{ role: 'system', content: system }];
  for (const c of contents) {
    const t = text(c.parts);
    if (t) out.push(c.role === 'user' ? { role: 'user', content: t } : { role: 'assistant', content: t });
  }
  return out;
}

function params(model: string, think = false): Record<string, unknown> {
  if (model.includes('gpt-oss')) return { reasoning_effort: think ? 'high' : 'low' }; // "Pensar mais": raciocínio alto
  if (model.includes('qwen')) return { reasoning_format: 'hidden' };
  return {};
}

/** Uma rodada: devolve o texto e as chamadas de ferramenta (o texto também sai aos pedaços em onText). */
export async function streamRound(
  key: string,
  model: string,
  messages: GroqMessage[],
  tools: ReturnType<typeof toolsFor>,
  onText: (t: string) => void,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
  think = false,
): Promise<{ text: string; calls: ToolCall[] }> {
  const res = await fetchImpl(URL_CHAT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({ model, messages, stream: true, ...(tools.length ? { tools, tool_choice: 'auto' } : {}), ...params(model, think) }),
    signal,
  });
  if (!res.ok) {
    const json = await res.json().catch(() => ({}));
    const retry = Number(res.headers.get('retry-after'));
    throw new GroqError(
      res.status,
      json?.error?.message ?? `erro ${res.status}`,
      Number.isFinite(retry) && retry > 0 ? retry * 1000 : null,
    );
  }
  let text = '';
  const calls: ToolCall[] = [];
  for await (const data of sseData(res)) {
    if (!data || data === '[DONE]') continue;
    let chunk: {
      choices?: {
        delta?: {
          content?: string | null;
          tool_calls?: { index: number; id?: string; function?: { name?: string; arguments?: string } }[];
        };
      }[];
      error?: { message?: string };
    };
    try {
      chunk = JSON.parse(data);
    } catch {
      continue;
    }
    if (chunk.error) throw new GroqError(500, chunk.error.message ?? 'erro no meio da resposta');
    const delta = chunk.choices?.[0]?.delta;
    if (delta?.content) {
      text += delta.content;
      onText(delta.content);
    }
    for (const tc of delta?.tool_calls ?? []) {
      const call = (calls[tc.index] ??= { id: tc.id ?? `call_${tc.index}`, type: 'function', function: { name: '', arguments: '' } });
      if (tc.id) call.id = tc.id;
      if (tc.function?.name) call.function.name += tc.function.name;
      if (tc.function?.arguments) call.function.arguments += tc.function.arguments;
    }
  }
  return { text, calls: calls.filter(Boolean) };
}
