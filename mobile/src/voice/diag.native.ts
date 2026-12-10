// Diagnóstico da voz no celular: um resumo curto de cada escuta e de cada transcrição (as últimas 12), mostrado nas
// Configurações. O Android deste celular (MIUI) não guarda o registro do app instalado, então é por aqui que dá para
// ver o que o microfone mediu e ajustar o detector de fala. Fica só no aparelho.
import AsyncStorage from '@react-native-async-storage/async-storage';

const KEY = 'arion.vozDiag';
const MAX = 12;
let queue: Promise<void> = Promise.resolve();

export function addVoiceDiag(line: string): void {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  const stamped = `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())} ${line}`;
  console.warn(`[voz] ${stamped}`);
  queue = queue
    .then(async () => {
      const list = JSON.parse((await AsyncStorage.getItem(KEY)) ?? '[]') as string[];
      await AsyncStorage.setItem(KEY, JSON.stringify([stamped, ...list].slice(0, MAX)));
    })
    .catch(() => undefined);
}

export async function loadVoiceDiag(): Promise<string[]> {
  try {
    return JSON.parse((await AsyncStorage.getItem(KEY)) ?? '[]') as string[];
  } catch {
    return [];
  }
}

export async function clearVoiceDiag(): Promise<void> {
  await AsyncStorage.removeItem(KEY).catch(() => undefined);
}
