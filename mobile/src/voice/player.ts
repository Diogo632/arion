// Tocar um trecho de áudio (navegador): <audio> com o endereço do Blob.
export type Clip = { done: Promise<void>; stop: () => void; setVolume: (volume: number) => void };

export const canPlay = (): boolean => typeof Audio !== 'undefined';

export class PlaybackBlocked extends Error {}

/** No navegador não há modo de áudio para preparar (no celular: tocar no silencioso e com o microfone aberto). */
export async function prepareAudioMode(): Promise<void> {}

export function playClip(blob: Blob, volume = 1): Clip {
  const url = URL.createObjectURL(blob);
  const audio = new Audio(url);
  audio.volume = volume;
  let finish: () => void = () => undefined;
  let fail: (e: Error) => void = () => undefined;
  const done = new Promise<void>((resolve, reject) => {
    finish = () => {
      URL.revokeObjectURL(url);
      resolve();
    };
    fail = (e) => {
      URL.revokeObjectURL(url);
      reject(e);
    };
  });
  audio.onended = () => finish();
  audio.onerror = () => finish();
  audio.play().catch((error: unknown) => {
    const blocked = (error as { name?: string })?.name === 'NotAllowedError';
    fail(blocked ? new PlaybackBlocked('O navegador bloqueou o som. Clique na página e tente de novo.') : new Error('Não consegui tocar o áudio.'));
  });
  return {
    done,
    stop: () => {
      audio.pause();
      audio.src = '';
      finish();
    },
    setVolume: (v) => {
      audio.volume = Math.max(0, Math.min(1, v));
    },
  };
}
