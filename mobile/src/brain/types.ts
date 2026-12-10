// O que a tela de conversa precisa de um "cérebro": o local (no celular) ou o do servidor do PC.
import type {
  ChatResponse,
  Conversation,
  FeedbackResponse,
  MemoryItem,
  MemoryKind,
  ServerMessage,
  Stats,
  StreamEvent,
  UploadedFile,
  VoiceInfo,
  Health,
  BackupInfo,
  Profile,
  Reminder,
  Briefing,
  MemoryIndex,
  TidyReport,
  Project,
  RoutineInput,
  RoutineRun,
  RoutineView,
} from '../api';
import type { TaskAlert, TaskCheck, TaskDay, TaskInput, TaskView, TaskWeek } from './tasks';
import type { StudyCard, StudyInput, StudySession } from './study';
import type { AgendaEvent, AgendaStatus, Checkin } from './phoneBrain';

export type MemoryInput = { title: string; text: string; kind: MemoryKind };

export type ChatStreamRequest = {
  message: string;
  conversationId?: string;
  attachmentIds?: string[];
  retryOf?: string;
  viaVoice?: boolean;
  editOf?: string; // id de uma mensagem sua: ela e o que veio depois são trocados pela nova
  project?: string; // projeto de uma conversa nova
  device?: 'celular' | 'pc';
  think?: boolean; // botão 🧠 "Pensar mais": modelo forte e raciocínio alto nesta resposta
  claude?: boolean; // botão 🧠 → Claude: responde pelo Claude Code do PC (só com o cérebro do PC)
};

export type PickedFile = { uri: string; name: string; mimeType?: string | null; size?: number | null; file?: Blob };

export type SyncSummary = { mensagens: number; memorias: number; anexos: number; recebidas: number };

export type SyncStatus = { lastSyncAt?: string; lastSyncError?: string; pending: { mensagens: number; memorias: number; anexos: number } };

export type SyncView = { syncing: boolean; status: SyncStatus | null; run: () => void };

// Texto curto do estado da sincronização (barra lateral e configurações).
export function describeSync(status: SyncStatus | null, now: Date = new Date()): string {
  if (!status) return '';
  const pending = status.pending.mensagens + status.pending.memorias + status.pending.anexos;
  const toSend = pending ? `${pending} ${pending === 1 ? 'item' : 'itens'} para enviar` : 'tudo enviado';
  if (status.lastSyncError) return `A última tentativa falhou · ${toSend}`;
  if (!status.lastSyncAt) return pending ? toSend : 'Nada para enviar ainda';
  const at = new Date(status.lastSyncAt);
  const pad = (n: number) => String(n).padStart(2, '0');
  const hm = `${pad(at.getHours())}:${pad(at.getMinutes())}`;
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diff = Math.round((day(now) - day(at)) / 86400000);
  const when = diff === 0 ? `hoje às ${hm}` : diff === 1 ? `ontem às ${hm}` : `${pad(at.getDate())}/${pad(at.getMonth() + 1)} às ${hm}`;
  return `Última: ${when} · ${toSend}`;
}

export interface Brain {
  readonly kind: 'local' | 'pc';
  chat(message: string, conversationId: string | undefined, attachmentIds: string[]): Promise<ChatResponse>;
  retry(messageId: string): Promise<ChatResponse>;
  feedback(messageId: string, rating: 1 | -1, comment?: string): Promise<FeedbackResponse>;
  conversations(): Promise<Conversation[]>;
  messages(conversationId: string): Promise<ServerMessage[]>;
  reflect(conversationId: string): Promise<void>;
  stats(): Promise<Stats>;
  upload(file: PickedFile): Promise<UploadedFile>;

  // Recursos que por enquanto só o cérebro do PC tem (a tela esconde o que não existir)
  chatStream?(request: ChatStreamRequest, onEvent: (event: StreamEvent) => void, signal: AbortSignal): Promise<ChatResponse>;
  searchConversations?(query: string): Promise<Conversation[]>;
  renameConversation?(conversationId: string, title: string): Promise<void>;
  deleteConversation?(conversationId: string): Promise<void>;
  attachmentUrl?(attachmentId: string): Promise<string>;
  screenshotUrl?(name: string): Promise<string>; // foto de tela do navegador (servidor do PC)
  listMemories?(): Promise<MemoryItem[]>;
  createMemory?(memory: MemoryInput): Promise<MemoryItem>;
  updateMemory?(id: string, memory: MemoryInput): Promise<MemoryItem>;
  deleteMemory?(id: string): Promise<void>;
  // organizar conversas (servidor do PC): fixar, projetos e exportar
  organizeConversation?(conversationId: string, changes: { fixada?: boolean; projeto?: string }): Promise<void>;
  exportConversation?(conversationId: string): Promise<{ filename: string; text: string }>;
  projects?(): Promise<Project[]>;
  saveProject?(name: string, changes: { instrucoes?: string; novo_nome?: string }): Promise<Project>;
  deleteProject?(name: string): Promise<void>;
  // aprendizado: sinais automáticos (copiou, mandou ler) e "não tem a ver" numa memória consultada
  signal?(messageId: string, tipo: 'copiou' | 'ouviu'): Promise<void>;
  markIrrelevant?(messageId: string, memoryId: string): Promise<void>;
  memoryIndex?(): Promise<MemoryIndex>; // o que já está na busca (memórias, notas, PDFs, conversas)
  tidyMemories?(): Promise<TidyReport>; // junta repetidas e refaz o Sobre mim agora
  // voz (servidor do PC): transcrever o que você fala e ler as respostas em voz alta
  voiceInfo?(): Promise<VoiceInfo>;
  // uncertain = o Whisper não teve certeza (o app pede para repetir ou para você conferir antes de enviar)
  transcribe?(audio: Blob, filename: string, context?: string): Promise<{ text: string; uncertain: boolean }>;
  speak?(text: string, signal?: AbortSignal, voice?: string): Promise<Blob>;
  chooseVoice?(voice: string): Promise<VoiceInfo>;
  // painel de saúde e backup (servidor do PC)
  health?(): Promise<Health>;
  claudeStatus?(): Promise<{ disponivel: boolean; erro: string | null }>; // modo Claude (só o cérebro do PC)
  backupNow?(): Promise<BackupInfo>;
  // personalidade, lembretes e resumo do dia (servidor do PC)
  getProfile?(): Promise<Profile>;
  saveProfile?(profile: Partial<Profile>): Promise<Profile>;
  listReminders?(all?: boolean): Promise<Reminder[]>;
  addReminder?(text: string, when: string, repeat?: number[] | null): Promise<Reminder>;
  updateReminder?(id: string, changes: { texto?: string; quando?: string; repetir?: number[] }): Promise<Reminder>;
  deleteReminders?(ids: string[]): Promise<unknown>;
  completeReminder?(id: string): Promise<Reminder>;
  deleteReminder?(id: string): Promise<void>;
  dueReminders?(): Promise<Reminder[]>;
  briefing?(refresh?: boolean): Promise<Briefing>; // saudação, clima e lembretes (sem notícias)
  // rotinas: tarefas em horários marcados (PC na hora; celular se o PC estiver desligado)
  routines?(): Promise<RoutineView[]>;
  saveRoutine?(routine: RoutineInput, id?: string): Promise<RoutineView>;
  deleteRoutine?(id: string): Promise<void>;
  routineRuns?(id: string): Promise<RoutineRun[]>;
  runRoutineNow?(id: string): Promise<void>;
  routineRunsSince?(since?: string): Promise<RoutineRun[]>; // terminaram depois de `since` (avisos)
  routineRunsToday?(): Promise<RoutineRun[]>; // para o resumo do dia
  news?(refresh?: boolean): Promise<Briefing>; // notícias de hoje, só quando você toca no botão
  // tarefas com cobrança: o usuário marca "feito" ou "não deu" em cada dia
  tasks?(): Promise<TaskView[]>;
  saveTask?(task: TaskInput, id?: string): Promise<TaskView>;
  deleteTask?(id: string): Promise<void>;
  taskDay?(day?: string): Promise<TaskDay[]>;
  checkTask?(id: string, status: 'feito' | 'nao_deu', motivo?: string, day?: string): Promise<TaskCheck>;
  uncheckTask?(id: string, day?: string): Promise<void>;
  overdueTasks?(): Promise<TaskDay[]>; // as de ontem e as de hoje que passaram da hora, sem resposta
  taskAlerts?(): Promise<TaskAlert[]>; // avisos na tela (na hora e a cobrança), cada um uma vez
  taskHistory?(days?: number): Promise<TaskCheck[]>;
  taskWeek?(start?: string): Promise<TaskWeek>; // como está a semana (segunda a domingo)
  snoozeTask?(id: string, day?: string, minutes?: number): Promise<string>; // "Adiar 30 min"
  // treino de idiomas (alemão "de" e inglês "en"): cartões com revisão espaçada
  studySession?(lang: string): Promise<StudySession>;
  studyAnswer?(lang: string, id: string, correct: boolean): Promise<StudyCard>;
  studyGenerate?(lang: string, theme?: string): Promise<StudyCard[]>;
  studyAdd?(lang: string, items: StudyInput[]): Promise<StudyCard[]>;
  studyCards?(lang: string): Promise<StudyCard[]>;
  studyDelete?(id: string): Promise<void>;
  // check-in da noite (humor do dia, de 1 a 5)
  checkinToday?(): Promise<{ checkin: Checkin | null; hora: string }>;
  saveCheckin?(humor: number, nota?: string, day?: string): Promise<Checkin>;
  recentCheckins?(days?: number): Promise<Checkin[]>;
  // agenda do Google (só leitura, pelo endereço iCal secreto, que fica no PC)
  agendaStatus?(): Promise<AgendaStatus>;
  setAgendaUrl?(url: string): Promise<AgendaStatus>;
  clearAgenda?(): Promise<AgendaStatus>;
  agendaEvents?(days?: number): Promise<AgendaEvent[]>;
  agendaAlerts?(): Promise<AgendaEvent[]>;
}
