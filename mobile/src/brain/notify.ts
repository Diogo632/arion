// No navegador e nos testes não há notificação agendada: o aviso aparece na tela (o app confere a cada 30 s).
export async function scheduleReminder(_text: string, _when: Date, _previous?: string | null): Promise<string | null> {
  return null;
}

export async function cancelReminder(_notificationId: string | null | undefined): Promise<void> {}

export async function notifyNow(_title: string, _body: string): Promise<void> {}

export type Notice = {
  title: string;
  body: string;
  when: Date;
  channel: 'lembretes' | 'tarefas';
  task?: { tarefa_id: string; dia: string; titulo?: string };
  checkin?: string; // aviso do check-in da noite (o dia)
};
export type TaskResponse = { tarefa_id: string; dia: string; titulo: string; acao: 'feito' | 'nao_deu' | 'adiar' | 'abrir' | 'checkin' };

export async function scheduleNotice(_n: Notice): Promise<string | null> {
  return null;
}

export function onTaskResponse(_handler: (r: TaskResponse) => void): () => void {
  return () => undefined;
}
