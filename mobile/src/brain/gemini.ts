// Cliente da API REST do Gemini (camada gratuita), usado pelo cérebro local do celular.
// Mesma lógica do servidor do PC: se um modelo esgota a cota (429), falha (5xx) ou demora demais,
// a pergunta vai para o próximo da lista.
import { sseData } from './sse';
import { TimeoutError, withTimeout } from './util';

const BASE = 'https://generativelanguage.googleapis.com';
const RETRYABLE = new Set([404, 429, 500, 502, 503, 504]);

export const MODELS = ['gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-3.8-flash'];
export const REFLECT_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.6-flash'];
export const EMBED_MODEL = 'gemini-embedding-2';

export type Part = {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  inlineData?: { mimeType: string; data: string };
  fileData?: { mimeType?: string; fileUri: string };
  functionCall?: { name: string; args?: Record<string, unknown> };
  functionResponse?: { name: string; response: Record<string, unknown> };
};
export type Content = { role: 'user' | 'model'; parts: Part[] };
export type Schema = {
  type: 'STRING' | 'NUMBER' | 'INTEGER' | 'BOOLEAN' | 'ARRAY' | 'OBJECT';
  description?: string;
  enum?: string[];
  items?: Schema;
  properties?: Record<string, Schema>;
  required?: string[];
};
export type FunctionDeclaration = { name: string; description: string; parameters: Schema };

export class GeminiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
  get retryable() {
    return RETRYABLE.has(this.status);
  }
}

export class GeminiUnavailable extends Error {}

/** O filtro de segurança do Gemini bloqueou o pedido (às vezes por engano, ex.: "história do violão"). Vale tentar
 * outro provedor (Groq); os outros modelos do Gemini usam o mesmo filtro. */
export class GeminiBlocked extends Error {}

const BLOCKED_FINISH = new Set(['SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'IMAGE_SAFETY', 'RECITATION']);

async function post(key: string, path: string, body: unknown, timeoutMs: number): Promise<any> {
  const res = await withTimeout(
    fetch(`${BASE}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify(body),
    }),
    timeoutMs,
    'O Gemini demorou demais.',
  );
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new GeminiError(res.status, json?.error?.message ?? `erro ${res.status}`);
  return json;
}

// Tenta cada modelo da lista até um responder.
async function tryModels<T>(models: string[], call: (model: string) => Promise<T>): Promise<{ result: T; model: string }> {
  let last: unknown;
  for (const model of models) {
    try {
      return { result: await call(model), model };
    } catch (e) {
      if ((e instanceof GeminiError && e.retryable) || e instanceof TimeoutError) {
        last = e;
        continue;
      }
      throw e;
    }
  }
  throw new GeminiUnavailable(`Nenhum modelo respondeu (${last instanceof Error ? last.message : 'erro'})`);
}

export type GenerateRequest = {
  systemInstruction?: { parts: Part[] };
  contents: Content[];
  tools?: { functionDeclarations: FunctionDeclaration[] }[];
  generationConfig?: Record<string, unknown>;
};

export async function generate(
  key: string,
  models: string[],
  request: GenerateRequest,
  timeoutMs = 40000,
): Promise<{ content: Content; model: string }> {
  const { result, model } = await tryModels(models, async (m) => {
    const json = await post(key, `/v1beta/models/${m}:generateContent`, request, timeoutMs);
    const content = json?.candidates?.[0]?.content as Content | undefined;
    return content && Array.isArray(content.parts) ? content : { role: 'model' as const, parts: [] };
  });
  return { content: result, model };
}

/** Quanto tempo o Gemini mandou esperar num erro de cota (429), em ms (ou null). */
export function retryDelayMs(message: string): number | null {
  const m = /retry(?:Delay)?["\s:]*["']?(\d+(?:\.\d+)?)s/i.exec(message) ?? /try again in (\d+(?:\.\d+)?)s/i.exec(message);
  return m ? Math.round(parseFloat(m[1]) * 1000) : null;
}

/** Uma ida ao Gemini com a resposta em tempo real (SSE). onText recebe cada pedaço de texto visível; devolve a
 * resposta completa, com as chamadas de ferramenta e as "assinaturas de pensamento" (o Gemini 3 exige que voltem). */
export async function streamGenerate(
  key: string,
  model: string,
  request: GenerateRequest,
  onText: (text: string) => void,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<Content> {
  const res = await fetchImpl(`${BASE}/v1beta/models/${model}:streamGenerateContent?alt=sse`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify(request),
    signal,
  });
  if (!res.ok) {
    const json = await res.json().catch(() => ({}));
    const details = JSON.stringify(json?.error?.details ?? '');
    throw new GeminiError(res.status, `${json?.error?.message ?? `erro ${res.status}`} ${details}`.trim());
  }
  const parts: Part[] = [];
  let blocked: string | null = null;
  for await (const data of sseData(res)) {
    if (!data || data === '[DONE]') continue;
    let chunk: {
      candidates?: { content?: { parts?: Part[] }; finishReason?: string }[];
      promptFeedback?: { blockReason?: string };
      error?: { code?: number; message?: string };
    };
    try {
      chunk = JSON.parse(data);
    } catch {
      continue;
    }
    if (chunk.error) throw new GeminiError(chunk.error.code ?? 500, chunk.error.message ?? 'erro no meio da resposta');
    const finish = chunk.candidates?.[0]?.finishReason;
    blocked = chunk.promptFeedback?.blockReason ?? (finish && BLOCKED_FINISH.has(finish) ? finish : blocked);
    for (const p of chunk.candidates?.[0]?.content?.parts ?? []) {
      if (typeof p.text === 'string' && !p.thought && !p.functionCall) {
        onText(p.text);
        const last = parts[parts.length - 1];
        // junta pedaços de texto seguidos (a assinatura, se vier, fica no primeiro)
        if (last && typeof last.text === 'string' && !last.thought && !last.functionCall && !p.thoughtSignature) {
          last.text += p.text;
          continue;
        }
      }
      parts.push({ ...p });
    }
  }
  if (blocked && !parts.some((p) => (typeof p.text === 'string' && p.text.trim() && !p.thought) || p.functionCall)) {
    throw new GeminiBlocked(`o filtro do Gemini bloqueou (${blocked})`);
  }
  return { role: 'model', parts };
}

export function textOf(content: Content): string {
  return content.parts
    .filter((p) => typeof p.text === 'string' && !p.thought)
    .map((p) => p.text)
    .join('')
    .trim();
}

export async function generateJSON<T>(key: string, models: string[], prompt: string, schema: Schema): Promise<T> {
  const { content } = await generate(key, models, {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: { responseMimeType: 'application/json', responseSchema: schema },
  });
  return JSON.parse(textOf(content) || 'null') as T;
}

export async function embed(key: string, texts: string[], dim = 768): Promise<number[][]> {
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += 50) {
    const batch = texts.slice(i, i + 50);
    const json = await post(
      key,
      `/v1beta/models/${EMBED_MODEL}:batchEmbedContents`,
      { requests: batch.map((text) => ({ model: `models/${EMBED_MODEL}`, content: { parts: [{ text }] }, outputDimensionality: dim })) },
      30000,
    );
    const embeddings = (json?.embeddings ?? []) as { values: number[] }[];
    if (embeddings.length !== batch.length) throw new GeminiError(500, 'resposta de embeddings incompleta');
    out.push(...embeddings.map((e) => e.values));
  }
  return out;
}

// Files API (arquivos grandes): envio "resumable" em duas etapas e espera o arquivo ficar pronto.
export async function uploadFile(
  key: string,
  body: Blob,
  mime: string,
  size: number,
  displayName: string,
): Promise<{ uri: string; mime: string; expiresAt: string | null }> {
  const start = await fetch(`${BASE}/upload/v1beta/files`, {
    method: 'POST',
    headers: {
      'x-goog-api-key': key,
      'X-Goog-Upload-Protocol': 'resumable',
      'X-Goog-Upload-Command': 'start',
      'X-Goog-Upload-Header-Content-Length': String(size),
      'X-Goog-Upload-Header-Content-Type': mime,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ file: { display_name: displayName.slice(0, 120) } }),
  });
  const uploadUrl = start.headers.get('x-goog-upload-url');
  if (!start.ok || !uploadUrl) throw new GeminiError(start.status, 'não consegui iniciar o envio do arquivo');
  const done = await fetch(uploadUrl, {
    method: 'POST',
    headers: { 'X-Goog-Upload-Offset': '0', 'X-Goog-Upload-Command': 'upload, finalize' },
    body,
  });
  let file = (await done.json())?.file;
  if (!done.ok || !file?.name) throw new GeminiError(done.status, 'o envio do arquivo falhou');
  for (let i = 0; i < 150 && file.state === 'PROCESSING'; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    const res = await fetch(`${BASE}/v1beta/${file.name}`, { headers: { 'x-goog-api-key': key } });
    file = await res.json();
  }
  if (file.state && file.state !== 'ACTIVE') throw new GeminiError(500, `o Gemini não processou o arquivo (${file.state})`);
  return { uri: file.uri, mime: file.mimeType ?? mime, expiresAt: file.expirationTime ?? null };
}

export async function checkKey(key: string): Promise<boolean> {
  const res = await fetch(`${BASE}/v1beta/models?pageSize=1`, { headers: { 'x-goog-api-key': key } });
  return res.ok;
}
