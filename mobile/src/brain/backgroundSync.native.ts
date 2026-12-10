// Tarefa em segundo plano (Android), a cada ~15 min quando o sistema deixa (bateria e rede ok):
// - sincronização diária com o PC depois das 3h (se a de hoje ainda não deu certo; PC desligado = tenta de novo depois);
// - rotinas: se um horário passou e o PC não rodou (estava desligado), o celular roda no lugar;
// - avisa quando uma rotina termina (as que o celular rodou e as que o PC rodou);
// - tarefas e lembretes: reagenda os avisos dos próximos dias (cérebro no celular) ou, com o cérebro do PC, mostra
//   os avisos e cobranças de tarefas que o PC tem para mostrar.
import * as BackgroundTask from 'expo-background-task';
import * as TaskManager from 'expo-task-manager';

import { RemoteBrain } from './remote';
import { loadPrefs, loadSettings } from '../storage';
import { markRoutinesSeen, routineSummary, routinesSeenUntil } from '../routineSeen';
import { makePhoneBrain } from './makePhoneBrain';
import { notifyNow } from './notify';
import { pushTasksWidget } from '../widgets/snapshot';
import type { Brain } from './types';

const TASK = 'arion-sincronizacao-diaria';

async function announceRoutines(brain: Brain): Promise<void> {
  if (!brain.routineRunsSince) return;
  const since = await routinesSeenUntil();
  const fresh = (await brain.routineRunsSince(since).catch(() => [])).filter((r) => r.fim > since);
  for (const r of fresh.slice(0, 5)) {
    await notifyNow(
      `Rotina: ${r.rotina_nome}`,
      r.status === 'ok' ? routineSummary(r.resultado) || 'Terminou.' : 'Não terminou. Veja no app.',
    );
  }
  if (fresh.length) await markRoutinesSeen(fresh.reduce((m, r) => (r.fim > m ? r.fim : m), since));
}

async function announceTasks(brain: Brain): Promise<void> {
  if (!brain.taskAlerts) return;
  for (const a of (await brain.taskAlerts().catch(() => [])).slice(0, 5)) {
    await notifyNow(
      a.tipo === 'hora' ? 'A.RION · tarefa' : 'A.RION · cobrança',
      a.tipo === 'hora' ? `Hora de: ${a.titulo}${a.hora ? ` (${a.hora})` : ''}` : `Você fez "${a.titulo}"? Abra o app para marcar.`,
    );
  }
}

// precisa ficar no escopo do módulo: com o app fechado, nenhuma tela é montada
TaskManager.defineTask(TASK, async () => {
  try {
    const settings = await loadSettings();
    if (!settings) return BackgroundTask.BackgroundTaskResult.Success;
    if (settings.mode === 'pc') {
      const remote = new RemoteBrain({ url: settings.url, token: settings.token });
      await announceRoutines(remote);
      await announceTasks(remote);
      await pushTasksWidget(remote);
      return BackgroundTask.BackgroundTaskResult.Success;
    }
    const brain = await makePhoneBrain(settings, (await loadPrefs()).name);
    let failed = false;
    if (settings.url && settings.token) {
      const report = await brain.syncIfDue().catch(() => null);
      failed = !!report && !report.ok;
    }
    await brain.runDueRoutines().catch(() => []);
    await brain.syncNotifications().catch(() => undefined); // avisos das tarefas e lembretes dos próximos 7 dias
    await pushTasksWidget(brain); // widget da tela inicial
    await announceRoutines(brain);
    return failed ? BackgroundTask.BackgroundTaskResult.Failed : BackgroundTask.BackgroundTaskResult.Success;
  } catch {
    return BackgroundTask.BackgroundTaskResult.Failed;
  }
});

export async function registerDailySync(): Promise<void> {
  try {
    if (!(await TaskManager.isTaskRegisteredAsync(TASK))) {
      await BackgroundTask.registerTaskAsync(TASK, { minimumInterval: 15 });
    }
  } catch {
    // no Expo Go a tarefa em segundo plano não existe; no app instalado (APK) funciona
  }
}
