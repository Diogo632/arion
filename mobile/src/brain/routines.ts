// Rotinas no celular: a mesma agenda do PC (server/airon/routines.py). Horários na hora local do aparelho.
//   agenda = { tipo: 'dias' | 'intervalo', hora: 'HH:MM', dias: [0..6] (0 = domingo), horas?: N }
// Quem roda: o PC, na hora marcada, se estiver ligado; se não, o celular roda no lugar (sem o navegador), assim que
// o Android deixar. Cada execução tem o ID "rotina|horário" (o mesmo nos dois lados: nunca vira duas).

export type Agenda = { tipo: 'dias' | 'intervalo'; hora: string; dias: number[]; horas?: number };
export type Routine = {
  id: string;
  nome: string;
  instrucoes: string;
  agenda: Agenda;
  projeto: string | null;
  ativa: boolean;
  criada_em: string;
};
export type RoutineRun = {
  id: string;
  rotina_id: string;
  rotina_nome: string;
  instrucoes?: string;
  slot: string;
  executor: 'pc' | 'celular';
  status: 'ok' | 'erro';
  inicio: string;
  fim: string;
  resultado: string;
  fontes: { title: string; url: string }[];
  telas?: string[];
  modelo?: string;
};
export type RoutineView = Routine & { agenda_texto: string; proxima: string | null; ultima: RoutineRun | null };

export const MAX_ROUTINES = 12;
export const GRACE_MIN = 12; // o celular espera o PC ter a chance dele (o PC roda até 10 min depois do horário)
const SHORT = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
const pad = (n: number) => String(n).padStart(2, '0');

export class RoutineError extends Error {}

export function cleanAgenda(a: Partial<Agenda> | null | undefined): Agenda {
  const tipo = a?.tipo === 'intervalo' ? 'intervalo' : 'dias';
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(a?.hora ?? '').trim());
  if (!m) throw new RoutineError('Horário inválido. Use HH:MM (ex.: 16:00).');
  const raw = a?.dias;
  const dias = [...new Set((raw ?? [0, 1, 2, 3, 4, 5, 6]).map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort();
  if (!dias.length) throw new RoutineError('Escolha pelo menos um dia da semana.');
  const out: Agenda = { tipo, hora: `${pad(Number(m[1]))}:${m[2]}`, dias };
  if (tipo === 'intervalo') {
    const horas = Math.round(Number(a?.horas));
    if (!(horas >= 1 && horas <= 12)) throw new RoutineError('O intervalo vai de 1 a 12 horas.');
    out.horas = horas;
  }
  return out;
}

export function slotsOn(a: Agenda, day: Date): Date[] {
  if (!a.dias.includes(day.getDay())) return [];
  const [h, mi] = a.hora.split(':').map(Number);
  const first = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, mi);
  if (a.tipo !== 'intervalo') return [first];
  const out: Date[] = [];
  for (let t = first; t.getDate() === first.getDate(); t = new Date(t.getTime() + (a.horas ?? 1) * 3600000)) out.push(t);
  return out;
}

export function lastSlot(a: Agenda, now: Date = new Date()): Date | null {
  const past = slotsOn(a, now).filter((s) => s <= now);
  return past.length ? past[past.length - 1] : null;
}

export function nextSlot(a: Agenda, now: Date = new Date()): Date | null {
  for (let i = 0; i < 8; i++) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
    const s = slotsOn(a, day).find((x) => x > now);
    if (s) return s;
  }
  return null;
}

export function describeAgenda(a: Agenda): string {
  const d = a.dias;
  let when: string;
  if (d.length === 7) when = 'todo dia';
  else if (d.join() === '1,2,3,4,5') when = 'de segunda a sexta';
  else if (d.join() === '0,6') when = 'nos fins de semana';
  else {
    const names = d.map((x) => SHORT[x]);
    when = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} e ${names[names.length - 1]}`;
  }
  return a.tipo === 'intervalo' ? `${when}, a cada ${a.horas} h a partir das ${a.hora}` : `${when} às ${a.hora}`;
}

export function slotKey(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function runId(routineId: string, slot: string): string {
  return `${routineId}|${slot}`;
}
