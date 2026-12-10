// No navegador o app sempre carrega a versão mais nova do servidor do PC: não há atualização para baixar.
export const updatesEnabled = (): boolean => false;

export function checkForAppUpdate(_force = false): Promise<boolean> {
  return Promise.resolve(false);
}

export async function applyAppUpdate(): Promise<void> {}

export function appVersionInfo(): string {
  return 'versão web';
}
