// Cliente da API do servidor A.RION (pasta server/ no PC).
import { streamingFetch } from './brain/net';
import type { RoutineRun, RoutineView } from './brain/routines';

export type Settings = { url: string; token: string };
export type Source = { title: string; url: string };

export type Options = { pergunta: string; opcoes: string[]; multipla: boolean };

// O que o A.RION consultou para responder: memória, nota do cofre, PDF, arquivo enviado ou conversa antiga
export type MemorySource = 'memoria' | 'nota' | 'pdf' | 'anexo' | 'conversa';
export type UsedMemory = {
  titulo: string;
  origem: MemorySource;
  tipo: string;
  ref: string;
  trecho: string;
  id?: string; // para o botão "não tem a ver"
  usada?: boolean; // a resposta realmente usou (as outras só foram consultadas)
  irrelevante?: boolean; // você marcou "não tem a ver"
};

export type ChatResponse = {
  reply: string;
  message_id: string;
  conversation_id: string;
  sources: Source[];
  memories: string[];
  saved: string[];
  style: string;
  model: string;
  options: Options | null;
  interrupted?: boolean;
  seconds?: number | null;
  pensou?: boolean; // respondeu no modo "Pensar mais"
  memorias_usadas?: UsedMemory[];
  user_message_id?: string;
  telas?: string[]; // fotos de tela do navegador do A.RION (servidor do PC)
};

export type UploadedFile = { id: string; name: string; mime: string; size: number; tipo: string; resumo: string };

export type Conversation = {
  id: string;
  titulo: string;
  atualizada_em: string;
  mensagens: number;
  fixada?: boolean;
  projeto?: string | null;
};
export type Project = { nome: string; instrucoes: string; conversas: number };

export type MemoryKind = 'fato' | 'preferencia' | 'licao' | 'pesquisa' | 'nota';
export type MemoryItem = { id: string; title: string; text: string; kind: MemoryKind; date: string; fonte: string };

// Eventos da resposta em tempo real (/chat/stream)
export type StreamEvent =
  | { type: 'start'; conversation_id: string; message_id: string; user_message_id?: string }
  | { type: 'status'; text: string }
  | { type: 'delta'; text: string }
  | { type: 'reset' } // a cota de um modelo acabou no meio: apague o texto, a resposta recomeça em outro modelo
  | { type: 'tela'; nome: string; url: string; titulo: string } // o navegador do A.RION deu um passo (janelinha ao vivo)
  | ({ type: 'done' } & ChatResponse);

export type ChatRequest = {
  message: string;
  conversation_id?: string;
  attachment_ids?: string[];
  retry_of?: string;
  via_voz?: boolean; // falada no microfone: a IA é avisada de que a transcrição pode ter palavras trocadas
  edit_of?: string; // troca esta mensagem sua (e o que veio depois) pelo novo texto
  projeto?: string; // projeto de uma conversa nova
  dispositivo?: 'celular' | 'pc'; // entra no aprendizado (no celular você pode preferir respostas mais curtas)
  pensar?: boolean; // botão 🧠 "Pensar mais"
  claude?: boolean; // botão 🧠 → Claude (Claude Code do PC)
};

export const INTERRUPTED = 499; // status usado quando você aperta Parar

export type ServerMessage = {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  created_at: string;
  attachments?: { id?: string; name: string; mime: string }[];
  sources?: Source[];
  options?: Options | null;
  saved?: string[];
  rating?: 1 | -1 | null;
  interrupted?: boolean;
  model?: string | null; // qual modelo respondeu
  seconds?: number | null; // quanto levou
  pensou?: boolean;
  memories?: UsedMemory[]; // o que ele consultou para responder
  telas?: string[]; // fotos de tela do navegador
};

// Índice de busca da memória (tela de Memórias) e a arrumação noturna
export type SourceCount = { trechos: number; com_vetor: number; itens: number };
export type TidyReport = {
  quando: string;
  juntadas: { de: string[]; para: string; arquivo: string }[];
  sobre_mim: boolean;
  erros: string[];
  faxina?: {
    escondidas: { pergunta: string; motivo: 'repetida' | 'desatualizada'; data: string }[];
    resumidas: number;
    vetores_apagados: number;
    liberado: number; // bytes
    compactou: boolean;
  };
};
export type MemoryIndex = {
  trechos: number;
  com_vetor: number;
  pendentes: number;
  fontes: Partial<Record<MemorySource, SourceCount>>;
  erro: string | null;
  arrumacao: TidyReport | null;
};

// Personalidade, lembretes e resumo do dia
export type Tone = 'amigavel' | 'direto' | 'divertido' | 'formal';
export type Size = 'auto' | 'curta' | 'media' | 'longa';
export type Profile = { como_chamar: string; tom: Tone; tamanho: Size; cidade: string; instrucoes: string };
export type Reminder = {
  id: string;
  texto: string;
  quando: string; // AAAA-MM-DDTHH:MM
  quando_texto: string; // "amanhã às 09:00"
  repetir?: number[] | null; // dias da semana em que repete (0 = domingo)
  concluido: boolean;
  avisado: boolean;
  atrasado: boolean;
};
export type { Routine, RoutineRun, RoutineView } from './brain/routines';
export type { Task, TaskAlert, TaskCheck, TaskDay, TaskInput, TaskView, TaskWeek } from './brain/tasks';
export type RoutineInput = { nome: string; instrucoes: string; agenda: import('./brain/routines').Agenda; projeto: string | null; ativa: boolean };

export type Briefing = { data: string; texto: string; gerado_em: string; modelo?: string; fontes?: Source[] }; // fontes: só nas notícias

// Painel de saúde (Configurações)
export type ModelHealth = {
  nome: string;
  provedor: 'gemini' | 'groq';
  estado: 'pronto' | 'sem cota' | 'instável' | 'desligado';
  volta_em: number | null; // segundos desde 1970 (quando a cota volta)
  respostas_hoje: number;
  pedidos_restantes?: string; // Groq: "987/1000"
};
export type BackupInfo = { arquivo?: string; quando?: number; tamanho?: number; copias?: number };
export type Health = {
  servidor: { versao: string; no_ar_desde: number };
  modelos: ModelHealth[];
  hoje: { respostas: number; simples: number; tempo_medio: number | null; primeiro_texto_medio: number | null };
  voz: { ouvir: boolean; falar: boolean; voz: string | null };
  backup: BackupInfo & { erro?: string | null; ativo: boolean };
  app_web: { app_web: boolean; gerado_em?: number };
  memorias: number;
  // últimos 7 dias, lidos do log do servidor
  semana?: {
    dias: number;
    respostas: number;
    tempo_medio: number | null;
    tempo_p90: number | null;
    primeiro_texto_medio: number | null;
    reserva: number;
    modelos: { modelo: string; respostas: number; falhas: number; tipos: Record<string, number> }[];
    ultimas_falhas: { quando: string; modelo: string; tipo: string }[];
  } | null;
};

export type StylePreference = { estilo: string; chance_de_gostar: number } | null;

export type Stats = {
  memorias: number;
  avaliacoes: number;
  avaliacoes_positivas: number;
  estilo_aprendido: boolean;
  estilo_preferido: Record<string, StylePreference>;
  ranking_de_memorias_aprendido: boolean;
  exemplos_ranking: number;
  exemplos_estilo?: number;
  sinais?: Record<string, number>; // quantas vezes cada sinal automático foi aprendido
};

export type FeedbackResponse = { aprendido: boolean; licao: string | null };

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function normalizeUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

type Fetch = (url: string, init: RequestInit) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>;

async function request<T>(
  settings: Settings,
  path: string,
  init: RequestInit = {},
  timeoutMs = 120000,
  fetchImpl: Fetch = fetch,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const isForm = typeof FormData !== 'undefined' && init.body instanceof FormData;
  try {
    const res = await fetchImpl(normalizeUrl(settings.url) + path, {
      ...init,
      signal: controller.signal,
      // com FormData o próprio fetch define o Content-Type (com o boundary do multipart)
      headers: isForm
        ? { Authorization: `Bearer ${settings.token}` }
        : { 'Content-Type': 'application/json', Authorization: `Bearer ${settings.token}` },
    });
    const body = await res.text();
    let data: unknown = null;
    try {
      data = body ? JSON.parse(body) : null;
    } catch {
      data = null;
    }
    if (!res.ok) {
      const detail = (data as { detail?: unknown } | null)?.detail;
      throw new ApiError(res.status, typeof detail === 'string' ? detail : `O servidor respondeu com erro ${res.status}.`);
    }
    return data as T;
  } catch (e) {
    if (e instanceof ApiError) throw e;
    if (e instanceof Error && e.name === 'AbortError') {
      throw new ApiError(0, 'O servidor demorou demais para responder. Tente de novo.');
    }
    throw new ApiError(0, 'Não consegui falar com o servidor. O PC está ligado com o A.RION rodando? O endereço está certo?');
  } finally {
    clearTimeout(timer);
  }
}

export const api = {
  health: (s: Settings) => request<{ status: string; nome: string; versao: string }>(s, '/health', {}, 10000),
  stats: (s: Settings) => request<Stats>(s, '/stats', {}, 20000),
  saude: (s: Settings) => request<Health>(s, '/saude', {}, 20000),
  claude: (s: Settings) => request<{ disponivel: boolean; erro: string | null }>(s, '/claude', {}, 10000),
  profile: (s: Settings) => request<Profile>(s, '/perfil', {}, 15000),
  saveProfile: (s: Settings, p: Partial<Profile>) =>
    request<Profile>(s, '/perfil', { method: 'PUT', body: JSON.stringify(p) }, 15000),
  reminders: (s: Settings, all = false) => request<Reminder[]>(s, `/lembretes${all ? '?todos=true' : ''}`, {}, 15000),
  addReminder: (s: Settings, texto: string, quando: string, repetir?: number[] | null) =>
    request<Reminder>(s, '/lembretes', { method: 'POST', body: JSON.stringify({ texto, quando, repetir: repetir ?? null }) }, 15000),
  updateReminder: (s: Settings, id: string, changes: { texto?: string; quando?: string; repetir?: number[] }) =>
    request<Reminder>(s, `/lembretes/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(changes) }, 15000),
  deleteReminders: (s: Settings, ids: string[]) =>
    request<{ apagados: string[]; nao_encontrados: string[] }>(s, '/lembretes/apagar', { method: 'POST', body: JSON.stringify({ ids }) }, 15000),
  tasks: (s: Settings) => request<import('./brain/tasks').TaskView[]>(s, '/tarefas', {}, 15000),
  createTask: (s: Settings, t: import('./brain/tasks').TaskInput) =>
    request<import('./brain/tasks').TaskView>(s, '/tarefas', { method: 'POST', body: JSON.stringify(t) }, 15000),
  updateTask: (s: Settings, id: string, t: import('./brain/tasks').TaskInput) =>
    request<import('./brain/tasks').TaskView>(s, `/tarefas/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(t) }, 15000),
  deleteTask: (s: Settings, id: string) => request<{ ok: boolean }>(s, `/tarefas/${encodeURIComponent(id)}`, { method: 'DELETE' }, 15000),
  taskDay: (s: Settings, dia?: string) => request<import('./brain/tasks').TaskDay[]>(s, `/tarefas/dia${dia ? `?dia=${dia}` : ''}`, {}, 15000),
  checkTask: (s: Settings, id: string, status: 'feito' | 'nao_deu', motivo = '', dia?: string) =>
    request<import('./brain/tasks').TaskCheck>(
      s,
      `/tarefas/${encodeURIComponent(id)}/marcar`,
      { method: 'POST', body: JSON.stringify({ status, motivo, dia: dia ?? null }) },
      15000,
    ),
  uncheckTask: (s: Settings, id: string, dia?: string) =>
    request<{ ok: boolean }>(s, `/tarefas/${encodeURIComponent(id)}/marcar${dia ? `?dia=${dia}` : ''}`, { method: 'DELETE' }, 15000),
  overdueTasks: (s: Settings) => request<import('./brain/tasks').TaskDay[]>(s, '/tarefas/atrasadas', {}, 15000),
  taskAlerts: (s: Settings) => request<import('./brain/tasks').TaskAlert[]>(s, '/tarefas/avisar', {}, 15000),
  agendaStatus: (s: Settings) => request<import('./brain/phoneBrain').AgendaStatus>(s, '/agenda/config', {}, 15000),
  setAgendaUrl: (s: Settings, url: string) =>
    request<import('./brain/phoneBrain').AgendaStatus>(s, '/agenda/config', { method: 'PUT', body: JSON.stringify({ url }) }, 30000),
  clearAgenda: (s: Settings) => request<import('./brain/phoneBrain').AgendaStatus>(s, '/agenda/config', { method: 'DELETE' }, 15000),
  agendaEvents: (s: Settings, dias = 7) => request<import('./brain/phoneBrain').AgendaEvent[]>(s, `/agenda?dias=${dias}`, {}, 30000),
  agendaAlerts: (s: Settings) => request<import('./brain/phoneBrain').AgendaEvent[]>(s, '/agenda/avisar', {}, 15000),
  checkinToday: (s: Settings) => request<{ checkin: import('./brain/phoneBrain').Checkin | null; hora: string }>(s, '/checkin/hoje', {}, 15000),
  saveCheckin: (s: Settings, humor: number, nota = '', dia?: string) =>
    request<import('./brain/phoneBrain').Checkin>(s, '/checkin', { method: 'POST', body: JSON.stringify({ humor, nota, dia: dia ?? null }) }, 15000),
  recentCheckins: (s: Settings, dias = 14) => request<import('./brain/phoneBrain').Checkin[]>(s, `/checkin?dias=${dias}`, {}, 15000),
  studySession: (s: Settings, lang: string) => request<import('./brain/study').StudySession>(s, `/estudo/${lang}`, {}, 60000),
  studyAnswer: (s: Settings, lang: string, id: string, acertou: boolean) =>
    request<import('./brain/study').StudyCard>(s, `/estudo/${lang}/responder`, { method: 'POST', body: JSON.stringify({ id, acertou }) }, 15000),
  studyGenerate: (s: Settings, lang: string, tema = '') =>
    request<{ novos: import('./brain/study').StudyCard[] }>(s, `/estudo/${lang}/gerar?tema=${encodeURIComponent(tema)}`, { method: 'POST' }, 60000),
  studyAdd: (s: Settings, lang: string, cartoes: import('./brain/study').StudyInput[]) =>
    request<{ novos: import('./brain/study').StudyCard[] }>(s, `/estudo/${lang}/cartoes`, { method: 'POST', body: JSON.stringify({ cartoes }) }, 15000),
  studyCards: (s: Settings, lang: string) => request<import('./brain/study').StudyCard[]>(s, `/estudo/${lang}/cartoes`, {}, 15000),
  studyDelete: (s: Settings, id: string) => request<{ ok: boolean }>(s, `/estudo/cartoes/${encodeURIComponent(id)}`, { method: 'DELETE' }, 15000),
  taskWeek: (s: Settings, inicio?: string) => request<import('./brain/tasks').TaskWeek>(s, `/tarefas/semana${inicio ? `?inicio=${inicio}` : ''}`, {}, 15000),
  snoozeTask: (s: Settings, id: string, dia?: string, minutos = 30) =>
    request<{ volta_em: string }>(s, `/tarefas/${encodeURIComponent(id)}/adiar?minutos=${minutos}${dia ? `&dia=${dia}` : ''}`, { method: 'POST' }, 15000),
  taskHistory: (s: Settings, dias = 14) => request<import('./brain/tasks').TaskCheck[]>(s, `/tarefas/historico?dias=${dias}`, {}, 15000),
  completeReminder: (s: Settings, id: string) =>
    request<Reminder>(s, `/lembretes/${encodeURIComponent(id)}/concluir`, { method: 'POST' }, 15000),
  deleteReminder: (s: Settings, id: string) =>
    request<{ status: string }>(s, `/lembretes/${encodeURIComponent(id)}`, { method: 'DELETE' }, 15000),
  dueReminders: (s: Settings) => request<Reminder[]>(s, '/lembretes/avisar', {}, 15000),
  briefing: (s: Settings, refresh = false) =>
    request<Briefing>(s, `/resumo-do-dia${refresh ? '?atualizar=true' : ''}`, {}, 120000),
  routines: (s: Settings) => request<RoutineView[]>(s, '/rotinas', {}, 20000),
  createRoutine: (s: Settings, r: RoutineInput) => request<RoutineView>(s, '/rotinas', { method: 'POST', body: JSON.stringify(r) }, 20000),
  updateRoutine: (s: Settings, id: string, r: RoutineInput) =>
    request<RoutineView>(s, `/rotinas/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(r) }, 20000),
  deleteRoutine: (s: Settings, id: string) => request<{ ok: boolean }>(s, `/rotinas/${encodeURIComponent(id)}`, { method: 'DELETE' }, 20000),
  routineRuns: (s: Settings, id: string) => request<RoutineRun[]>(s, `/rotinas/${encodeURIComponent(id)}/execucoes`, {}, 20000),
  runRoutine: (s: Settings, id: string, slot?: string) =>
    request<{ slot: string }>(s, `/rotinas/${encodeURIComponent(id)}/rodar${slot ? `?slot=${encodeURIComponent(slot)}` : ''}`, { method: 'POST' }, 20000),
  routineRunsSince: (s: Settings, since?: string) =>
    request<RoutineRun[]>(s, `/rotinas/execucoes${since ? `?desde=${encodeURIComponent(since)}` : ''}`, {}, 15000),
  routineRunsToday: (s: Settings) => request<RoutineRun[]>(s, '/rotinas/hoje', {}, 15000),
  news: (s: Settings, refresh = false) =>
    request<Briefing>(s, `/noticias-de-hoje${refresh ? '?atualizar=true' : ''}`, {}, 120000),
  backupNow: (s: Settings) => request<BackupInfo>(s, '/backup', { method: 'POST' }, 120000),
  chat: (s: Settings, message: string, conversationId?: string, attachmentIds: string[] = []) =>
    request<ChatResponse>(s, '/chat', {
      method: 'POST',
      body: JSON.stringify({ message, conversation_id: conversationId ?? null, attachment_ids: attachmentIds }),
    }),
  retry: (s: Settings, messageId: string) =>
    request<ChatResponse>(s, '/chat', { method: 'POST', body: JSON.stringify({ retry_of: messageId }) }),
  conversations: (s: Settings, q?: string) =>
    request<Conversation[]>(s, `/conversations?limit=100${q ? `&q=${encodeURIComponent(q)}` : ''}`, {}, 20000),
  renameConversation: (s: Settings, id: string, titulo: string) =>
    request<{ ok: boolean }>(s, `/conversations/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ titulo }) }, 20000),
  deleteConversation: (s: Settings, id: string) =>
    request<{ ok: boolean }>(s, `/conversations/${encodeURIComponent(id)}`, { method: 'DELETE' }, 20000),
  organizeConversation: (s: Settings, id: string, changes: { fixada?: boolean; projeto?: string }) =>
    request<{ ok: boolean }>(s, `/conversations/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(changes) }, 20000),
  exportConversation: async (s: Settings, id: string): Promise<{ filename: string; text: string }> => {
    const res = await fetch(`${normalizeUrl(s.url)}/conversations/${encodeURIComponent(id)}/export`, {
      headers: { Authorization: `Bearer ${s.token}` },
    });
    if (!res.ok) throw new ApiError(res.status, 'Não consegui exportar a conversa.');
    const disposition = res.headers.get('content-disposition') ?? '';
    const utf8 = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
    const plain = /filename="([^"]+)"/i.exec(disposition);
    const filename = utf8 ? decodeURIComponent(utf8[1]) : plain ? plain[1] : 'conversa.md';
    return { filename, text: await res.text() };
  },
  projects: (s: Settings) => request<Project[]>(s, '/projetos', {}, 20000),
  saveProject: (s: Settings, name: string, changes: { instrucoes?: string; novo_nome?: string }) =>
    request<Project>(s, `/projetos/${encodeURIComponent(name)}`, { method: 'PUT', body: JSON.stringify(changes) }, 20000),
  deleteProject: (s: Settings, name: string) =>
    request<{ ok: boolean }>(s, `/projetos/${encodeURIComponent(name)}`, { method: 'DELETE' }, 20000),
  memories: (s: Settings) => request<MemoryItem[]>(s, '/memories/all', {}, 20000),
  createMemory: (s: Settings, m: { title: string; text: string; kind: MemoryKind }) =>
    request<MemoryItem>(s, '/memories', { method: 'POST', body: JSON.stringify(m) }, 30000),
  updateMemory: (s: Settings, id: string, m: { title: string; text: string; kind: MemoryKind }) =>
    request<MemoryItem>(s, `/memories/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(m) }, 30000),
  deleteMemory: (s: Settings, id: string) =>
    request<{ ok: boolean }>(s, `/memories/${encodeURIComponent(id)}`, { method: 'DELETE' }, 20000),
  signal: (s: Settings, messageId: string, tipo: 'copiou' | 'ouviu') =>
    request<{ aprendido: boolean }>(s, '/sinais', { method: 'POST', body: JSON.stringify({ message_id: messageId, tipo }) }, 15000),
  markIrrelevant: (s: Settings, messageId: string, memoria: string) =>
    request<{ aprendido: boolean }>(
      s,
      '/memorias/irrelevante',
      { method: 'POST', body: JSON.stringify({ message_id: messageId, memoria }) },
      15000,
    ),
  memoryIndex: (s: Settings) => request<MemoryIndex>(s, '/memorias/indice', {}, 20000),
  tidyMemories: (s: Settings) => request<TidyReport>(s, '/memorias/arrumar', { method: 'POST' }, 180000),
  messages: (s: Settings, conversationId: string) =>
    request<ServerMessage[]>(s, `/conversations/${encodeURIComponent(conversationId)}/messages`, {}, 20000),
  upload: (s: Settings, form: FormData, fetchImpl?: Fetch) =>
    request<UploadedFile>(s, '/upload', { method: 'POST', body: form }, 300000, fetchImpl),
  feedback: (s: Settings, messageId: string, rating: 1 | -1, comment?: string) =>
    request<FeedbackResponse>(
      s,
      '/feedback',
      { method: 'POST', body: JSON.stringify({ message_id: messageId, rating, comment: comment?.trim() || null }) },
      30000,
    ),
  reflect: (s: Settings, conversationId: string) =>
    request<{ status: string }>(s, `/conversations/${encodeURIComponent(conversationId)}/reflect`, { method: 'POST' }, 15000),
};

// Resposta em tempo real: lê o corpo da resposta aos poucos (uma linha JSON por evento).
export async function chatStream(
  settings: Settings,
  body: ChatRequest,
  onEvent: (event: StreamEvent) => void,
  signal: AbortSignal,
): Promise<ChatResponse> {
  let res: Response;
  try {
    // no celular, o fetch do Expo entrega aos pedaços (o padrão do React Native só entregava no fim)
    res = await streamingFetch(normalizeUrl(settings.url) + '/chat/stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${settings.token}` },
      body: JSON.stringify(body),
      signal,
    });
  } catch {
    if (signal.aborted) throw new ApiError(INTERRUPTED, 'Resposta interrompida.');
    throw new ApiError(0, 'Não consegui falar com o servidor. O PC está ligado com o A.RION rodando?');
  }
  if (!res.ok) {
    const detail = await res
      .json()
      .then((d: { detail?: unknown }) => (typeof d?.detail === 'string' ? d.detail : null))
      .catch(() => null);
    throw new ApiError(res.status, detail ?? `O servidor respondeu com erro ${res.status}.`);
  }
  let final: ChatResponse | null = null;
  const handle = (line: string) => {
    if (!line.trim()) return;
    const event = JSON.parse(line) as StreamEvent | { type: 'error'; status: number; detail: string };
    if (event.type === 'error') throw new ApiError(event.status, event.detail);
    if (event.type === 'done') final = event;
    onEvent(event);
  };
  try {
    if (!res.body) {
      (await res.text()).split('\n').forEach(handle); // sem leitura aos poucos: processa tudo no fim
    } else {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let cut: number;
        while ((cut = buffer.indexOf('\n')) >= 0) {
          handle(buffer.slice(0, cut));
          buffer = buffer.slice(cut + 1);
        }
      }
      handle(buffer);
    }
  } catch (e) {
    if (e instanceof ApiError) throw e;
    if (signal.aborted) throw new ApiError(INTERRUPTED, 'Resposta interrompida.');
    throw new ApiError(0, 'A conexão caiu no meio da resposta.');
  }
  if (!final) throw new ApiError(0, 'A resposta não chegou completa.');
  return final;
}

// ---------------- voz ----------------
export type VoiceOption = { id: string; nome: string; descricao: string };
export type VoiceInfo = { ouvir: boolean; falar: boolean; voz: string | null; vozes?: VoiceOption[] };

export const voiceApi = {
  info: (s: Settings) => request<VoiceInfo>(s, '/voice', {}, 20000),
  choose: (s: Settings, voz: string) => request<VoiceInfo>(s, '/voice', { method: 'PUT', body: JSON.stringify({ voz }) }, 20000),
  // contexto = o que o A.RION disse por último (ajuda o Whisper com nomes e assuntos da conversa)
  transcribe: (s: Settings, audio: Blob, filename: string, contexto?: string) => {
    const form = new FormData();
    form.append('file', audio, filename); // no celular, o File da gravação (o fetch do Expo aceita)
    if (contexto) form.append('contexto', contexto.slice(-1500));
    return request<{ text: string; engine: string; duvidosa?: boolean }>(
      s,
      '/transcribe',
      { method: 'POST', body: form },
      60000,
      streamingFetch as unknown as Fetch, // no celular, o fetch do Expo (aceita o File da gravação no FormData)
    );
  },
  // devolve o áudio da frase (MP3 da voz do Edge ou WAV do Piper); voz = ouvir uma voz antes de escolher
  speak: async (s: Settings, text: string, signal?: AbortSignal, voz?: string): Promise<Blob> => {
    const res = await fetch(normalizeUrl(s.url) + '/speak', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${s.token}` },
      body: JSON.stringify({ text, voz }),
      signal,
    });
    if (!res.ok) {
      const detail = await res
        .json()
        .then((d: { detail?: unknown }) => (typeof d?.detail === 'string' ? d.detail : null))
        .catch(() => null);
      throw new ApiError(res.status, detail ?? `O servidor respondeu com erro ${res.status}.`);
    }
    return res.blob();
  },
};

// Foto de tela do navegador do A.RION (miniatura na conversa), baixada com o token.
const shots = new Map<string, Promise<string>>();
export function screenshotUrl(settings: Settings, name: string): Promise<string> {
  const key = `${settings.url}|${name}`;
  let cached = shots.get(key);
  if (!cached) {
    cached = fetch(`${normalizeUrl(settings.url)}/navegador/telas/${encodeURIComponent(name)}`, {
      headers: { Authorization: `Bearer ${settings.token}` },
    }).then(async (res) => {
      if (!res.ok) throw new ApiError(res.status, 'Imagem não encontrada.');
      return URL.createObjectURL(await res.blob());
    });
    cached.catch(() => shots.delete(key));
    shots.set(key, cached);
  }
  return cached;
}

// Arquivo anexado, baixado com o token, como endereço local para mostrar a imagem.
const previews = new Map<string, Promise<string>>();
export function attachmentUrl(settings: Settings, id: string): Promise<string> {
  const key = `${settings.url}|${id}`;
  let cached = previews.get(key);
  if (!cached) {
    cached = fetch(`${normalizeUrl(settings.url)}/attachments/${encodeURIComponent(id)}`, {
      headers: { Authorization: `Bearer ${settings.token}` },
    }).then(async (res) => {
      if (!res.ok) throw new ApiError(res.status, 'Anexo não encontrado.');
      return URL.createObjectURL(await res.blob());
    });
    cached.catch(() => previews.delete(key));
    previews.set(key, cached);
  }
  return cached;
}
