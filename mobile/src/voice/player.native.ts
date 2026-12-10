// Tocar um trecho de áudio no celular (expo-audio): abre o arquivo pela uri, avisa quando termina e apaga o arquivo.
import { createAudioPlayer, setAudioModeAsync } from 'expo-audio';

import { asAudioFile, audioUri, discardAudio } from './audioFile';

export type Clip = { done: Promise<void>; stop: () => void; setVolume: (volume: number) => void };

export const canPlay = (): boolean => true;

export class PlaybackBlocked extends Error {}

let modeSet: Promise<void> | null = null;
/** Toca mesmo no modo silencioso e deixa o microfone aberto ao mesmo tempo (para você poder falar por cima). */
export function prepareAudioMode(): Promise<void> {
  modeSet ??= setAudioModeAsync({ playsInSilentMode: true, allowsRecording: true, interruptionMode: 'duckOthers', shouldPlayInBackground: false }).catch(
    () => undefined,
  );
  return modeSet;
}

export function playClip(source: Blob, volume = 1): Clip {
  let stopped = false;
  let player: ReturnType<typeof createAudioPlayer> | null = null;
  let level = volume;
  let finish: () => void = () => undefined;
  const done = new Promise<void>((resolve) => {
    let ended = false;
    finish = () => {
      if (ended) return;
      ended = true;
      try {
        player?.remove();
      } catch {
        // já liberado
      }
      player = null;
      resolve();
    };
  });
  void (async () => {
    try {
      await prepareAudioMode();
      const file = await asAudioFile(source);
      if (stopped) return finish();
      const uri = audioUri(file);
      if (!uri) return finish();
      player = createAudioPlayer({ uri });
      player.volume = level;
      const sub = player.addListener('playbackStatusUpdate', (status) => {
        if (status.didJustFinish) {
          sub.remove();
          finish();
        }
      });
      player.play();
      void done.then(() => discardAudio(file));
    } catch {
      finish();
    }
  })();
  return {
    done,
    stop: () => {
      stopped = true;
      try {
        player?.pause();
      } catch {
        // segue
      }
      finish();
    },
    setVolume: (v) => {
      level = Math.max(0, Math.min(1, v));
      if (player) player.volume = level;
    },
  };
}
