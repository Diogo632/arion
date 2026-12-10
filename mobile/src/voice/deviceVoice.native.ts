// Voz do próprio Android (expo-speech): reserva quando a voz do Edge não responde (sem internet, serviço fora).
import * as Speech from 'expo-speech';

export const hasDeviceVoice = true;

export function deviceSpeak(text: string, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted || !text.trim()) return resolve();
    const stop = () => {
      void Speech.stop();
      resolve();
    };
    signal.addEventListener('abort', stop, { once: true });
    const done = () => {
      signal.removeEventListener('abort', stop);
      resolve();
    };
    Speech.speak(text.slice(0, Speech.maxSpeechInputLength - 1), { language: 'pt-BR', onDone: done, onStopped: done, onError: done });
  });
}
