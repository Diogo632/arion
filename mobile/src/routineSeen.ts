// Até quando você já foi avisado das rotinas (o app aberto e a tarefa em segundo plano usam o mesmo marcador, para
// a mesma execução não avisar duas vezes). Na primeira vez marca "agora": não avisa o histórico antigo.
import AsyncStorage from '@react-native-async-storage/async-storage';

const KEY = 'arion.rotinasVistas';

const pad = (n: number) => String(n).padStart(2, '0');
export function localNowIso(d: Date = new Date()): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export async function routinesSeenUntil(): Promise<string> {
  try {
    const saved = await AsyncStorage.getItem(KEY);
    if (saved) return saved;
    const now = localNowIso();
    await AsyncStorage.setItem(KEY, now);
    return now;
  } catch {
    return localNowIso();
  }
}

export async function markRoutinesSeen(until: string): Promise<void> {
  try {
    const saved = await AsyncStorage.getItem(KEY);
    if (!saved || until > saved) await AsyncStorage.setItem(KEY, until);
  } catch {
    // só um marcador
  }
}

/** A primeira linha útil do resultado (para o aviso). */
export function routineSummary(text: string): string {
  const line = text
    .split('\n')
    .map((l) => l.replace(/^[\s>#*•-]+/, '').replace(/\*\*/g, '').trim())
    .find((l) => l.length > 0);
  return (line ?? '').slice(0, 160);
}
