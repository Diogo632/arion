// No navegador e nos testes em Node, o áudio da voz fica na memória como Blob comum.
export async function saveAudio(bytes: Uint8Array, ext: string): Promise<Blob> {
  return new Blob([new Uint8Array(bytes)], { type: ext === 'mp3' ? 'audio/mpeg' : ext === 'wav' ? 'audio/wav' : 'audio/mp4' });
}

export function audioUri(_blob: Blob): string | null {
  return null;
}

export async function asAudioFile(blob: Blob): Promise<Blob> {
  return blob;
}

export function discardAudio(_blob: Blob): void {}
