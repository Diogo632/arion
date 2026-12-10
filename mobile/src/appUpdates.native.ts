// Atualizações do app sem APK novo (EAS Update): ao abrir e ao voltar para o app, ele procura uma versão nova do
// código; se achar, baixa em segundo plano e avisa para reiniciar (ou aplica sozinho na próxima vez que abrir).
// Só funciona no APK instalado (no Expo Go e no modo de desenvolvimento não há atualizações).
import * as Updates from 'expo-updates';

const MIN_GAP_MS = 30 * 60 * 1000; // não procura de novo antes de 30 min
let lastCheck = 0;
let checking: Promise<boolean> | null = null;

export const updatesEnabled = (): boolean => Updates.isEnabled && !__DEV__;

/** Procura e baixa uma versão nova. Devolve true se há uma pronta para aplicar (reiniciando). */
export function checkForAppUpdate(force = false): Promise<boolean> {
  if (!updatesEnabled()) return Promise.resolve(false);
  if (!force && Date.now() - lastCheck < MIN_GAP_MS) return Promise.resolve(false);
  if (!checking) {
    lastCheck = Date.now();
    checking = (async () => {
      const check = await Updates.checkForUpdateAsync();
      if (!check.isAvailable) return false;
      const fetched = await Updates.fetchUpdateAsync();
      return fetched.isNew;
    })()
      .catch(() => false)
      .finally(() => {
        checking = null;
      });
  }
  return checking;
}

/** Reinicia o app já com a versão nova. */
export async function applyAppUpdate(): Promise<void> {
  await Updates.reloadAsync();
}

/** Qual versão está rodando (para mostrar nas Configurações). */
export function appVersionInfo(): string {
  if (!updatesEnabled()) return 'versão de desenvolvimento';
  const when = Updates.createdAt ? Updates.createdAt.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
  return Updates.isEmbeddedLaunch ? 'versão do APK' : `atualização de ${when}`;
}
