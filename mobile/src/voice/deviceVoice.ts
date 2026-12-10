// No navegador não há voz de reserva: se a voz do servidor falhar, aparece o aviso de erro.
export const hasDeviceVoice = false;

export function deviceSpeak(_text: string, _signal: AbortSignal): Promise<void> {
  return Promise.resolve();
}
