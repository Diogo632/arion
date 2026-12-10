// Cérebro no servidor do PC: a tela fala com a API HTTP do PC (memória no Obsidian de lá).
import {
  api,
  attachmentUrl,
  chatStream,
  screenshotUrl,
  voiceApi,
  type RoutineInput,
  type Profile,
  type Settings,
  type StreamEvent,
} from '../api';
import { uploadFile } from '../upload';
import type { StudyInput } from './study';
import type { TaskInput } from './tasks';
import type { Brain, ChatStreamRequest, MemoryInput, PickedFile } from './types';

export class RemoteBrain implements Brain {
  readonly kind = 'pc' as const;
  constructor(private settings: Settings) {}

  chat(message: string, conversationId: string | undefined, attachmentIds: string[]) {
    return api.chat(this.settings, message, conversationId, attachmentIds);
  }
  chatStream(request: ChatStreamRequest, onEvent: (event: StreamEvent) => void, signal: AbortSignal) {
    return chatStream(
      this.settings,
      {
        message: request.message,
        conversation_id: request.conversationId,
        attachment_ids: request.attachmentIds ?? [],
        retry_of: request.retryOf,
        via_voz: request.viaVoice || undefined,
        edit_of: request.editOf,
        projeto: request.project,
        dispositivo: request.device,
        pensar: request.think || undefined,
        claude: request.claude || undefined,
      },
      onEvent,
      signal,
    );
  }
  retry(messageId: string) {
    return api.retry(this.settings, messageId);
  }
  feedback(messageId: string, rating: 1 | -1, comment?: string) {
    return api.feedback(this.settings, messageId, rating, comment);
  }
  conversations() {
    return api.conversations(this.settings);
  }
  searchConversations(query: string) {
    return api.conversations(this.settings, query);
  }
  async renameConversation(conversationId: string, title: string) {
    await api.renameConversation(this.settings, conversationId, title);
  }
  async deleteConversation(conversationId: string) {
    await api.deleteConversation(this.settings, conversationId);
  }
  async organizeConversation(conversationId: string, changes: { fixada?: boolean; projeto?: string }) {
    await api.organizeConversation(this.settings, conversationId, changes);
  }
  exportConversation(conversationId: string) {
    return api.exportConversation(this.settings, conversationId);
  }
  projects() {
    return api.projects(this.settings);
  }
  saveProject(name: string, changes: { instrucoes?: string; novo_nome?: string }) {
    return api.saveProject(this.settings, name, changes);
  }
  async deleteProject(name: string) {
    await api.deleteProject(this.settings, name);
  }
  messages(conversationId: string) {
    return api.messages(this.settings, conversationId);
  }
  async reflect(conversationId: string) {
    await api.reflect(this.settings, conversationId).catch(() => undefined);
  }
  stats() {
    return api.stats(this.settings);
  }
  upload(file: PickedFile) {
    return uploadFile(this.settings, file);
  }
  attachmentUrl(attachmentId: string) {
    return attachmentUrl(this.settings, attachmentId);
  }
  listMemories() {
    return api.memories(this.settings);
  }
  createMemory(memory: MemoryInput) {
    return api.createMemory(this.settings, memory);
  }
  updateMemory(id: string, memory: MemoryInput) {
    return api.updateMemory(this.settings, id, memory);
  }
  async deleteMemory(id: string) {
    await api.deleteMemory(this.settings, id);
  }
  async signal(messageId: string, tipo: 'copiou' | 'ouviu') {
    await api.signal(this.settings, messageId, tipo);
  }
  async markIrrelevant(messageId: string, memoryId: string) {
    await api.markIrrelevant(this.settings, messageId, memoryId);
  }
  memoryIndex() {
    return api.memoryIndex(this.settings);
  }
  tidyMemories() {
    return api.tidyMemories(this.settings);
  }
  voiceInfo() {
    return voiceApi.info(this.settings);
  }
  async transcribe(audio: Blob, filename: string, context?: string) {
    const r = await voiceApi.transcribe(this.settings, audio, filename, context);
    return { text: r.text, uncertain: !!r.duvidosa };
  }
  speak(text: string, signal?: AbortSignal, voice?: string) {
    return voiceApi.speak(this.settings, text, signal, voice);
  }
  chooseVoice(voice: string) {
    return voiceApi.choose(this.settings, voice);
  }
  health() {
    return api.saude(this.settings);
  }
  claudeStatus() {
    return api.claude(this.settings);
  }
  backupNow() {
    return api.backupNow(this.settings);
  }
  getProfile() {
    return api.profile(this.settings);
  }
  saveProfile(profile: Partial<Profile>) {
    return api.saveProfile(this.settings, profile);
  }
  listReminders(all = false) {
    return api.reminders(this.settings, all);
  }
  addReminder(text: string, when: string, repeat?: number[] | null) {
    return api.addReminder(this.settings, text, when, repeat);
  }
  updateReminder(id: string, changes: { texto?: string; quando?: string; repetir?: number[] }) {
    return api.updateReminder(this.settings, id, changes);
  }
  deleteReminders(ids: string[]) {
    return api.deleteReminders(this.settings, ids);
  }
  tasks() {
    return api.tasks(this.settings);
  }
  saveTask(task: TaskInput, id?: string) {
    return id ? api.updateTask(this.settings, id, task) : api.createTask(this.settings, task);
  }
  async deleteTask(id: string) {
    await api.deleteTask(this.settings, id);
  }
  taskDay(day?: string) {
    return api.taskDay(this.settings, day);
  }
  checkTask(id: string, status: 'feito' | 'nao_deu', motivo = '', day?: string) {
    return api.checkTask(this.settings, id, status, motivo, day);
  }
  async uncheckTask(id: string, day?: string) {
    await api.uncheckTask(this.settings, id, day);
  }
  overdueTasks() {
    return api.overdueTasks(this.settings);
  }
  taskAlerts() {
    return api.taskAlerts(this.settings);
  }
  taskHistory(days = 14) {
    return api.taskHistory(this.settings, days);
  }
  agendaStatus() {
    return api.agendaStatus(this.settings);
  }
  setAgendaUrl(url: string) {
    return api.setAgendaUrl(this.settings, url);
  }
  clearAgenda() {
    return api.clearAgenda(this.settings);
  }
  agendaEvents(days = 7) {
    return api.agendaEvents(this.settings, days);
  }
  agendaAlerts() {
    return api.agendaAlerts(this.settings);
  }
  checkinToday() {
    return api.checkinToday(this.settings);
  }
  saveCheckin(humor: number, nota = '', day?: string) {
    return api.saveCheckin(this.settings, humor, nota, day);
  }
  recentCheckins(days = 14) {
    return api.recentCheckins(this.settings, days);
  }
  studySession(lang: string) {
    return api.studySession(this.settings, lang);
  }
  studyAnswer(lang: string, id: string, correct: boolean) {
    return api.studyAnswer(this.settings, lang, id, correct);
  }
  async studyGenerate(lang: string, theme = '') {
    return (await api.studyGenerate(this.settings, lang, theme)).novos;
  }
  async studyAdd(lang: string, items: StudyInput[]) {
    return (await api.studyAdd(this.settings, lang, items)).novos;
  }
  studyCards(lang: string) {
    return api.studyCards(this.settings, lang);
  }
  async studyDelete(id: string) {
    await api.studyDelete(this.settings, id);
  }
  taskWeek(start?: string) {
    return api.taskWeek(this.settings, start);
  }
  async snoozeTask(id: string, day?: string, minutes = 30) {
    return (await api.snoozeTask(this.settings, id, day, minutes)).volta_em;
  }
  completeReminder(id: string) {
    return api.completeReminder(this.settings, id);
  }
  async deleteReminder(id: string) {
    await api.deleteReminder(this.settings, id);
  }
  dueReminders() {
    return api.dueReminders(this.settings);
  }
  briefing(refresh = false) {
    return api.briefing(this.settings, refresh);
  }
  news(refresh = false) {
    return api.news(this.settings, refresh);
  }
  screenshotUrl(name: string) {
    return screenshotUrl(this.settings, name);
  }
  routines() {
    return api.routines(this.settings);
  }
  saveRoutine(routine: RoutineInput, id?: string) {
    return id ? api.updateRoutine(this.settings, id, routine) : api.createRoutine(this.settings, routine);
  }
  async deleteRoutine(id: string) {
    await api.deleteRoutine(this.settings, id);
  }
  routineRuns(id: string) {
    return api.routineRuns(this.settings, id);
  }
  async runRoutineNow(id: string) {
    await api.runRoutine(this.settings, id);
  }
  routineRunsSince(since?: string) {
    return api.routineRunsSince(this.settings, since);
  }
  routineRunsToday() {
    return api.routineRunsToday(this.settings);
  }
}
