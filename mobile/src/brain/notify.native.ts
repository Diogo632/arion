// Avisos dos lembretes e das tarefas no celular: cada um vira uma notificação agendada no Android, que aparece na
// hora certa mesmo com o app fechado. Concluir, marcar ou apagar cancela; a sincronização reagenda o que vier do PC.
// As de tarefa têm os botões "Feito" e "Não deu" (abrem o app, que marca e, no "não deu", pergunta o motivo).
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

let prepared: Promise<boolean> | null = null;
const TASK_CATEGORY = 'tarefa';

export type Notice = {
  title: string;
  body: string;
  when: Date;
  channel: 'lembretes' | 'tarefas';
  task?: { tarefa_id: string; dia: string; titulo?: string };
  checkin?: string; // aviso do check-in da noite (o dia) // aviso de tarefa: com os botões Feito / Não deu
};
export type TaskResponse = { tarefa_id: string; dia: string; titulo: string; acao: 'feito' | 'nao_deu' | 'adiar' | 'abrir' | 'checkin' };

function prepare(): Promise<boolean> {
  if (!prepared) {
    prepared = (async () => {
      Notifications.setNotificationHandler({
        handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
      });
      if (Platform.OS === 'android') {
        await Notifications.setNotificationChannelAsync('lembretes', {
          name: 'Lembretes do A.RION',
          // exportado por "export *" no pacote; o plugin de importação do lint não enxerga
          // eslint-disable-next-line import/namespace
          importance: Notifications.AndroidImportance.HIGH,
          sound: 'default',
          vibrationPattern: [0, 250, 150, 250],
        });
        await Notifications.setNotificationChannelAsync('tarefas', {
          name: 'Tarefas e cobranças do A.RION',
          // eslint-disable-next-line import/namespace
          importance: Notifications.AndroidImportance.HIGH,
          sound: 'default',
          vibrationPattern: [0, 200, 120, 200, 120, 200],
        });
        await Notifications.setNotificationChannelAsync('rotinas', {
          name: 'Rotinas do A.RION',
          // eslint-disable-next-line import/namespace
          importance: Notifications.AndroidImportance.DEFAULT,
          sound: 'default',
        });
      }
      await Notifications.setNotificationCategoryAsync(TASK_CATEGORY, [
        { identifier: 'feito', buttonTitle: 'Feito ✓', options: { opensAppToForeground: true } },
        { identifier: 'nao_deu', buttonTitle: 'Não deu', options: { opensAppToForeground: true } },
        { identifier: 'adiar', buttonTitle: 'Adiar 30 min', options: { opensAppToForeground: true } },
      ]).catch(() => undefined);
      const current = await Notifications.getPermissionsAsync();
      if (current.granted) return true;
      return (await Notifications.requestPermissionsAsync()).granted;
    })().catch(() => false);
  }
  return prepared;
}

/** Agenda (ou reagenda) o aviso de um lembrete. Devolve o id da notificação, ou null se não deu (passado, sem permissão). */
export async function scheduleReminder(text: string, when: Date, previous?: string | null): Promise<string | null> {
  if (previous) await cancelReminder(previous);
  if (when.getTime() <= Date.now() || !(await prepare())) return null;
  // com "Alarmes e lembretes" liberado nas configurações do Android, avisa no minuto exato (como um despertador);
  // sem isso, o Android 14+ entrega em hora aproximada (alguns minutos depois)
  const exact = Platform.OS === 'android' && (await Notifications.getExactAlarmPermissionsAsync().catch(() => null))?.granted;
  return Notifications.scheduleNotificationAsync({
    content: { title: 'A.RION · lembrete', body: text, sound: 'default' },
    trigger: {
      type: Notifications.SchedulableTriggerInputTypes.DATE,
      date: when,
      channelId: 'lembretes',
      delivery: exact ? 'alarmClock' : 'bestEffort',
    },
  });
}

/** Agenda um aviso (lembrete ou tarefa). Devolve o id da notificação, ou null se não deu (passado, sem permissão). */
export async function scheduleNotice(n: Notice): Promise<string | null> {
  if (n.when.getTime() <= Date.now() || !(await prepare())) return null;
  const exact = Platform.OS === 'android' && (await Notifications.getExactAlarmPermissionsAsync().catch(() => null))?.granted;
  return Notifications.scheduleNotificationAsync({
    content: {
      title: n.title,
      body: n.body,
      sound: 'default',
      ...(n.task ? { categoryIdentifier: TASK_CATEGORY, data: { tarefa: n.task } } : {}),
      ...(n.checkin ? { data: { checkin: n.checkin } } : {}),
    },
    trigger: {
      type: Notifications.SchedulableTriggerInputTypes.DATE,
      date: n.when,
      channelId: n.channel,
      delivery: exact ? 'alarmClock' : 'bestEffort',
    },
  });
}

function toTaskResponse(r: Notifications.NotificationResponse | null): TaskResponse | null {
  const checkin = r?.notification.request.content.data?.checkin as string | undefined;
  if (checkin) return { tarefa_id: '', dia: checkin, titulo: '', acao: 'checkin' };
  const t = r?.notification.request.content.data?.tarefa as { tarefa_id?: string; dia?: string; titulo?: string } | undefined;
  if (!t?.tarefa_id || !t.dia) return null;
  const id = r!.actionIdentifier;
  const acao = id === 'feito' ? 'feito' : id === 'nao_deu' ? 'nao_deu' : id === 'adiar' ? 'adiar' : 'abrir';
  return { tarefa_id: t.tarefa_id, dia: t.dia, titulo: t.titulo ?? '', acao };
}

/** Toques nos avisos de tarefa (inclusive o que abriu o app). Devolve a função para parar de ouvir. */
export function onTaskResponse(handler: (r: TaskResponse) => void): () => void {
  const seen = new Set<string>();
  const handle = (r: Notifications.NotificationResponse | null) => {
    const t = toTaskResponse(r);
    if (!t || !r) return;
    const key = `${r.notification.request.identifier}|${r.actionIdentifier}`;
    if (seen.has(key)) return;
    seen.add(key);
    handler(t);
    Notifications.dismissNotificationAsync(r.notification.request.identifier).catch(() => undefined);
    // senão, ao abrir o app de novo, o mesmo toque voltaria (é "a última resposta")
    Promise.resolve(Notifications.clearLastNotificationResponseAsync?.()).catch(() => undefined);
  };
  Notifications.getLastNotificationResponseAsync()
    .then(handle)
    .catch(() => undefined);
  const sub = Notifications.addNotificationResponseReceivedListener(handle);
  return () => sub.remove();
}

/** Aviso imediato (ex.: uma rotina terminou), no canal "Rotinas do A.RION". */
export async function notifyNow(title: string, body: string): Promise<void> {
  if (!(await prepare())) return;
  await Notifications.scheduleNotificationAsync({
    content: { title, body: body.slice(0, 240), sound: 'default' },
    trigger: Platform.OS === 'android' ? { channelId: 'rotinas' } : null,
  }).catch(() => undefined);
}

export async function cancelReminder(notificationId: string | null | undefined): Promise<void> {
  if (!notificationId) return;
  await Notifications.cancelScheduledNotificationAsync(notificationId).catch(() => undefined);
}
