// Atualiza o widget "Tarefas de hoje" da tela inicial com o estado atual (tarefas de hoje + próximo compromisso).
// Chamado ao abrir o app, quando as tarefas mudam e na tarefa de fundo (a cada ~15 min, quando o Android deixa).
import type { Brain } from '../brain/types';

const MAX_LINES = 5;

export async function pushTasksWidget(brain: Brain): Promise<void> {
  try {
    const { default: TarefasHoje } = await import('./TarefasHoje');
    const day = (await brain.taskDay?.().catch(() => [])) ?? [];
    const done = day.filter((t) => t.status === 'feito').length;
    const linhas = day.slice(0, MAX_LINES).map((t) => {
      const mark = t.status === 'feito' ? '✓' : t.status === 'nao_deu' ? '✗' : t.atrasada ? '!' : '○';
      return `${mark} ${t.hora ? `${t.hora} ` : ''}${t.titulo}`;
    });
    if (day.length > MAX_LINES) linhas.push(`+ ${day.length - MAX_LINES} tarefas`);
    const events = (await brain.agendaEvents?.(2).catch(() => [])) ?? [];
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
    const next = events.find((e) => !e.dia_todo && e.inicio >= stamp);
    const rodape = next
      ? `📅 ${next.inicio.slice(0, 10) === stamp.slice(0, 10) ? 'Hoje' : 'Amanhã'} ${next.inicio.slice(11, 16)} · ${next.titulo}`
      : day.length && done === day.length
        ? 'Tudo feito hoje! 🏆'
        : '';
    TarefasHoje.updateSnapshot({
      titulo: day.length ? `Hoje · ${done} de ${day.length} feitas` : 'Nenhuma tarefa hoje',
      linhas: linhas.length ? linhas : ['Toque em Tarefas no A.RION para criar'],
      rodape,
    });
  } catch {
    // sem o widget (APK antigo, ou não está na tela inicial): segue sem ele
  }
}
