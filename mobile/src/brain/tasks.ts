// Tarefas com cobrança no celular: as mesmas regras do PC (server/airon/tasks.py). Horários na hora local.
//   task       {id, titulo, notas, hora: 'HH:MM' | null, dias: [0..6] | null (0 = domingo), data: 'AAAA-MM-DD' | null,
//               cobrar, ativa, criada_em}   (repete nos dias OU acontece numa data só)
//   task_check {id: 'tarefa|AAAA-MM-DD', tarefa_id, titulo, dia, status: 'feito' | 'nao_deu', motivo, em}
// Também os dias da semana dos lembretes que repetem (parseDays, daysText, nextDue).
import { plain } from './util';

export type Task = {
  id: string;
  titulo: string;
  notas: string;
  hora: string | null;
  dias: number[] | null;
  data: string | null;
  cobrar: boolean;
  ativa: boolean;
  criada_em: string;
};
export type TaskView = Task & { quando_texto: string; repete: boolean };
export type TaskStatus = 'feito' | 'nao_deu' | 'pendente';
export type TaskCheck = {
  id: string;
  tarefa_id: string;
  titulo: string;
  dia: string;
  status: 'feito' | 'nao_deu';
  motivo: string;
  em: string;
};
export type TaskDay = {
  tarefa_id: string;
  titulo: string;
  notas: string;
  hora: string | null;
  dia: string;
  status: TaskStatus;
  motivo: string;
  atrasada: boolean;
  cobrar: boolean;
  repete: boolean;
  sequencia?: number; // vezes seguidas feitas (só as que repetem)
};
export type TaskWeekItem = {
  tarefa_id: string;
  titulo: string;
  hora: string | null;
  vezes: number;
  feitas: number;
  nao_deu: number;
  sem_resposta: number;
  motivos: string[];
  sequencia: number;
};
export type TaskWeek = { inicio: string; fim: string; tarefas: TaskWeekItem[]; vezes: number; feitas: number; percentual: number | null };
export type TaskAlert = TaskDay & { tipo: 'hora' | 'cobranca' };
export type TaskInput = {
  titulo: string;
  notas?: string;
  hora?: string | null;
  dias?: number[] | string | null;
  data?: string | null;
  cobrar?: boolean;
  ativa?: boolean;
};

export const MAX_TASKS = 60;
export const FOLLOWUP_MIN = 120; // a cobrança vem 2 h depois da hora, se a tarefa não foi marcada
export const ANYTIME_AT = '20:00'; // tarefa sem hora: cobra às 20h
export const ALERT_WINDOW_MIN = 60;
export const SNOOZE_MIN = 30; // "Adiar 30 min"
export const STREAK_LOOKBACK = 120; // dias olhados para trás na sequência
const SHORT = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
const NAMES = ['domingo', 'segunda', 'terca', 'quarta', 'quinta', 'sexta', 'sabado'];
const pad = (n: number) => String(n).padStart(2, '0');

export class TaskError extends Error {}

export const dayKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const checkId = (taskId: string, day: string) => `${taskId}|${day}`;

export function dateOf(day: string): Date {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function at(day: string, hour: string): Date {
  const d = dateOf(day);
  const [h, m] = hour.split(':').map(Number);
  d.setHours(h, m, 0, 0);
  return d;
}

function dayIndex(word: string): number | null {
  const w = plain(word).trim();
  if (w.length < 3) return null;
  const i = NAMES.findIndex((n) => n.startsWith(w));
  return i >= 0 ? i : null;
}

/** Dias da semana (0 = domingo) de uma lista ou de um texto ("seg a sex", "todos os dias"...). Vazio = null. */
export function parseDays(value: unknown): number[] | null {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) {
    const days = [...new Set(value.map(Number))].sort((a, b) => a - b);
    if (days.some((d) => !Number.isInteger(d) || d < 0 || d > 6))
      throw new TaskError('Dias inválidos: use números de 0 (domingo) a 6 (sábado).');
    return days.length ? days : null;
  }
  const text = plain(String(value)).trim();
  if (!text || ['nao', 'nenhum', 'unica', 'uma vez'].includes(text)) return null;
  if (/\b(todo|todos|diari|sempre)/.test(text)) return [0, 1, 2, 3, 4, 5, 6];
  if (/\b(uteis|util)\b/.test(text)) return [1, 2, 3, 4, 5];
  if (text.includes('fim de semana') || text.includes('fins de semana')) return [0, 6];
  const days = new Set<number>();
  for (const m of text.matchAll(/([a-z]+)(?:-feira)?\s*(?:a|ate|-)\s*([a-z]+)/g)) {
    const a = dayIndex(m[1]);
    const b = dayIndex(m[2]);
    if (a === null || b === null) continue;
    for (let i = a; ; i = (i + 1) % 7) {
      days.add(i);
      if (i === b) break;
    }
  }
  for (const w of text.match(/[a-z]+/g) ?? []) {
    const i = dayIndex(w);
    if (i !== null) days.add(i);
  }
  if (!days.size)
    throw new TaskError(`Não entendi os dias '${String(value)}'. Use, por exemplo: "seg a sex", "todos os dias" ou "seg, qua, sex".`);
  return [...days].sort((a, b) => a - b);
}

export function daysText(days: number[] | null | undefined): string {
  if (!days?.length) return '';
  const s = [...new Set(days)].sort((a, b) => a - b).join(',');
  if (s === '0,1,2,3,4,5,6') return 'todo dia';
  if (s === '1,2,3,4,5') return 'seg a sex';
  if (s === '0,6') return 'fim de semana';
  if (s === '1,2,3,4,5,6') return 'seg a sáb';
  return s
    .split(',')
    .map((d) => SHORT[Number(d)])
    .join(', ');
}

export function cleanHour(value: unknown): string | null {
  const text = String(value ?? '')
    .trim()
    .toLowerCase()
    .replace('h', ':')
    .replace(/:$/, '');
  if (!text) return null;
  const m = /^(\d{1,2})(?::(\d{2}))?$/.exec(text);
  if (!m || Number(m[1]) > 23 || Number(m[2] ?? 0) > 59) throw new TaskError(`Hora inválida: '${String(value)}'. Use HH:MM (ex.: 07:30).`);
  return `${pad(Number(m[1]))}:${pad(Number(m[2] ?? 0))}`;
}

export function cleanDate(value: unknown): string | null {
  const text = String(value ?? '').trim();
  if (!text) return null;
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text);
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  throw new TaskError(`Data inválida: '${text}'. Use AAAA-MM-DD.`);
}

/** Cria ou atualiza (campos ausentes mantêm o valor antigo; dias = [] ou '' deixa de repetir). */
export function cleanTask(
  data: Omit<Partial<Task>, 'dias' | 'data'> & { dias?: unknown; data?: unknown },
  old: Task | null,
  id: string,
  now: Date = new Date(),
): Task {
  const merged = { ...(old ?? {}), ...Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined && v !== null)) } as Record<
    string,
    unknown
  >;
  const titulo = String(merged.titulo ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  if (!titulo) throw new TaskError('A tarefa precisa de um título.');
  const rawDays = data.dias;
  const newDays =
    rawDays === undefined || rawDays === null || rawDays === '' || (Array.isArray(rawDays) && !rawDays.length) ? null : parseDays(rawDays);
  const newDate = cleanDate(data.data);
  let dias: number[] | null;
  let dataUnica: string | null;
  if (newDays) [dias, dataUnica] = [newDays, null];
  else if (newDate) [dias, dataUnica] = [null, newDate];
  else if (rawDays === '' || (Array.isArray(rawDays) && !rawDays.length)) [dias, dataUnica] = [null, old?.data ?? dayKey(now)];
  else [dias, dataUnica] = [old?.dias ?? null, old?.data ?? null];
  if (!dias?.length && !dataUnica) dataUnica = dayKey(now);
  return {
    id,
    titulo,
    notas: String(merged.notas ?? '')
      .trim()
      .slice(0, 1000),
    hora: cleanHour(merged.hora),
    dias: dias?.length ? dias : null,
    data: dias?.length ? null : dataUnica,
    cobrar: merged.cobrar === undefined ? true : !!merged.cobrar,
    ativa: merged.ativa === undefined ? true : !!merged.ativa,
    criada_em: old?.criada_em || String(data.criada_em ?? '') || localIso(now),
  };
}

export function localIso(d: Date): string {
  return `${dayKey(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function occursOn(task: Task, day: string): boolean {
  if (!task.ativa) return false;
  if (task.data) return task.data === day;
  const created = String(task.criada_em || '');
  const start = created.slice(0, 10);
  if (!task.dias?.includes(dateOf(day).getDay()) || (start && day < start)) return false;
  // no dia em que foi criada, só vale se a hora (ou a cobrança das 20h) ainda não tinha passado (igual ao PC)
  return !(day === start && created.slice(11, 16) > (task.hora ?? ANYTIME_AT));
}

export function whenText(task: Task, now: Date = new Date()): string {
  let day: string;
  if (task.data) {
    const delta = Math.round((dateOf(task.data).getTime() - dateOf(dayKey(now)).getTime()) / 86400000);
    day = delta === 0 ? 'hoje' : delta === 1 ? 'amanhã' : delta === -1 ? 'ontem' : `${task.data.slice(8, 10)}/${task.data.slice(5, 7)}`;
  } else day = daysText(task.dias);
  return task.hora ? `${day} às ${task.hora}` : day;
}

export function taskView(task: Task, now: Date = new Date()): TaskView {
  return { ...task, quando_texto: whenText(task, now), repete: !!task.dias?.length };
}

export function sortTasks<T extends Task>(items: T[]): T[] {
  return [...items].sort(
    (a, b) => Number(!a.ativa) - Number(!b.ativa) || (a.hora ?? '99').localeCompare(b.hora ?? '99') || a.titulo.localeCompare(b.titulo),
  );
}

/** As tarefas de um dia, com a resposta e se já passou da hora. */
export function dayView(tasks: Task[], checks: TaskCheck[], day: string, now: Date = new Date(), history: TaskCheck[] = checks): TaskDay[] {
  const byTask = new Map(checks.filter((c) => c.dia === day).map((c) => [c.tarefa_id, c]));
  const hist = historyByTask(history);
  return tasks
    .filter((t) => occursOn(t, day))
    .map((t) => {
      const c = byTask.get(t.id);
      const due = at(day, t.hora ?? ANYTIME_AT);
      return {
        tarefa_id: t.id,
        titulo: t.titulo,
        notas: t.notas,
        hora: t.hora,
        dia: day,
        status: (c?.status ?? 'pendente') as TaskStatus,
        motivo: c?.motivo ?? '',
        atrasada: !c && now >= due,
        cobrar: t.cobrar,
        repete: !!t.dias?.length,
        sequencia: streakOf(t, hist.get(t.id) ?? new Map(), now),
      };
    })
    .sort((a, b) => (a.hora ?? '99').localeCompare(b.hora ?? '99'));
}

function historyByTask(checks: TaskCheck[]): Map<string, Map<string, string>> {
  const out = new Map<string, Map<string, string>>();
  for (const c of checks) {
    if (!out.has(c.tarefa_id)) out.set(c.tarefa_id, new Map());
    out.get(c.tarefa_id)!.set(c.dia, c.status);
  }
  return out;
}

/** Vezes seguidas feitas, de hoje para trás (igual ao PC): a de hoje ainda no prazo não quebra; "não deu" ou dia
 * sem resposta quebra. */
export function streakOf(task: Task, byDay: Map<string, string>, now: Date = new Date()): number {
  if (!task.dias?.length) return 0;
  let count = 0;
  for (let back = 0; back < STREAK_LOOKBACK; back++) {
    const d = new Date(now);
    d.setDate(now.getDate() - back);
    const day = dayKey(d);
    if (!occursOn(task, day)) continue;
    const status = byDay.get(day);
    if (status === 'feito') {
      count++;
      continue;
    }
    if (back === 0 && !status && now.getTime() < at(day, task.hora ?? ANYTIME_AT).getTime() + FOLLOWUP_MIN * 60000) continue;
    break;
  }
  return count;
}

export function weekStart(d: Date): Date {
  const out = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  out.setDate(out.getDate() - ((out.getDay() + 6) % 7)); // segunda-feira
  return out;
}

/** Como foi a semana (segunda a domingo), igual ao PC. */
export function weekStats(tasks: Task[], history: TaskCheck[], start: Date, now: Date = new Date()): TaskWeek {
  const hist = historyByTask(history);
  const startKey = dayKey(start);
  const endDate = new Date(start);
  endDate.setDate(start.getDate() + 6);
  const endKey = dayKey(endDate);
  const today = dayKey(now);
  const items: TaskWeekItem[] = [];
  for (const t of tasks.filter((x) => x.ativa)) {
    const byDay = hist.get(t.id) ?? new Map<string, string>();
    let vezes = 0;
    let feitas = 0;
    let naoDeu = 0;
    let semResposta = 0;
    for (let i = 0; i < 7; i++) {
      const d = new Date(start);
      d.setDate(start.getDate() + i);
      const day = dayKey(d);
      if (day > today || !occursOn(t, day)) continue;
      const status = byDay.get(day);
      if (day === today && !status && now < at(day, t.hora ?? ANYTIME_AT)) continue;
      vezes++;
      if (status === 'feito') feitas++;
      else if (status === 'nao_deu') naoDeu++;
      else semResposta++;
    }
    if (!vezes) continue;
    const motivos = history.filter((c) => c.tarefa_id === t.id && c.status === 'nao_deu' && c.motivo && c.dia >= startKey && c.dia <= endKey).map((c) => c.motivo);
    items.push({ tarefa_id: t.id, titulo: t.titulo, hora: t.hora, vezes, feitas, nao_deu: naoDeu, sem_resposta: semResposta, motivos, sequencia: streakOf(t, byDay, now) });
  }
  items.sort((a, b) => (a.hora ?? '99').localeCompare(b.hora ?? '99') || a.titulo.localeCompare(b.titulo));
  const vezes = items.reduce((n, i) => n + i.vezes, 0);
  const feitas = items.reduce((n, i) => n + i.feitas, 0);
  return { inicio: startKey, fim: endKey, tarefas: items, vezes, feitas, percentual: vezes ? Math.round((100 * feitas) / vezes) : null };
}

export function weekText(w: TaskWeek): string {
  const dm = (k: string) => `${k.slice(8, 10)}/${k.slice(5, 7)}`;
  const lines = [`Semana de ${dm(w.inicio)} a ${dm(w.fim)}: ${w.feitas} de ${w.vezes} feitas${w.percentual !== null ? ` (${w.percentual}%)` : ''}`];
  for (const i of w.tarefas) {
    const extra: string[] = [];
    if (i.nao_deu) extra.push(`${i.nao_deu} não deu`);
    if (i.sem_resposta) extra.push(`${i.sem_resposta} sem resposta`);
    if (i.sequencia >= 2) extra.push(`sequência de ${i.sequencia}`);
    if (i.motivos.length) extra.push(`motivos: ${i.motivos.slice(0, 4).join('; ')}`);
    lines.push(`- ${i.titulo}: ${i.feitas}/${i.vezes}${extra.length ? ` (${extra.join(', ')})` : ''}`);
  }
  return lines.join('\n');
}

/** Para as instruções da IA: tarefas de hoje e as de ontem sem resposta. */
export function promptBlock(tasks: Task[], checks: TaskCheck[], now: Date = new Date()): string {
  const today = dayView(tasks, checks, dayKey(now), now);
  const y = new Date(now);
  y.setDate(y.getDate() - 1);
  const yesterday = dayView(tasks, checks, dayKey(y), now).filter((t) => t.status === 'pendente');
  if (!today.length && !yesterday.length) return '';
  const label: Record<TaskStatus, string> = { feito: 'feito', nao_deu: 'não deu', pendente: 'pendente' };
  const line = (t: TaskDay) =>
    `- ${t.titulo}${t.hora ? ' às ' + t.hora : ''}: ${label[t.status]}${t.atrasada ? ' (passou da hora, sem resposta)' : ''}${t.motivo ? ' — motivo: ' + t.motivo : ''} (id ${t.tarefa_id})`;
  const parts = ['Tarefas de hoje:', ...(today.length ? today.map(line) : ['(nenhuma)'])];
  if (yesterday.length) parts.push(`Tarefas de ontem sem resposta (dia ${yesterday[0].dia}):`, ...yesterday.map(line));
  return parts.join('\n');
}

/** Os avisos de uma ocorrência: na hora e a cobrança (2 h depois; sem hora: às 20h). */
export function alertTimes(task: Task, day: string): { tipo: 'hora' | 'cobranca'; when: Date }[] {
  if (!task.cobrar) return [];
  if (!task.hora) return [{ tipo: 'cobranca', when: at(day, ANYTIME_AT) }];
  const first = at(day, task.hora);
  return [
    { tipo: 'hora', when: first },
    { tipo: 'cobranca', when: new Date(first.getTime() + FOLLOWUP_MIN * 60000) },
  ];
}

/** Próxima vez de um lembrete que repete (mesma hora, num dos dias), depois de `after` e nunca antes de `due`. */
export function nextDue(due: Date, days: number[], after: Date): Date {
  const start = new Date(Math.max(due.getTime(), after.getTime()));
  start.setHours(0, 0, 0, 0);
  for (let i = 0; i < 8; i++) {
    const cand = new Date(start);
    cand.setDate(start.getDate() + i);
    cand.setHours(due.getHours(), due.getMinutes(), 0, 0);
    if (days.includes(cand.getDay()) && cand > after && cand >= due) return cand;
  }
  return new Date(due.getTime() + 7 * 86400000);
}
