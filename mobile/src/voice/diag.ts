// No navegador e nos testes não há diagnóstico da voz (o navegador tem o próprio console).
export function addVoiceDiag(_line: string): void {}

export async function loadVoiceDiag(): Promise<string[]> {
  return [];
}

export async function clearVoiceDiag(): Promise<void> {}
