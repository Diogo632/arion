// Sinais sonoros curtos do modo conversa, gerados na hora (sem arquivos de áudio):
// "listen" = dois bipes subindo (pode falar); "end" = dois bipes descendo (modo conversa encerrado).
import { Platform } from 'react-native';

let context: AudioContext | null = null;

export function earcon(kind: 'listen' | 'end'): void {
  if (Platform.OS !== 'web' || typeof AudioContext === 'undefined') return;
  try {
    context ??= new AudioContext();
    const ctx = context;
    if (ctx.state === 'suspended') void ctx.resume();
    const start = ctx.currentTime + 0.01;
    const notes = kind === 'listen' ? [660, 880] : [660, 440];
    notes.forEach((frequency, i) => {
      const oscillator = ctx.createOscillator();
      const gain = ctx.createGain();
      const t = start + i * 0.09;
      oscillator.type = 'sine';
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(0.07, t + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.13);
      oscillator.connect(gain).connect(ctx.destination);
      oscillator.start(t);
      oscillator.stop(t + 0.14);
    });
  } catch {
    // sem som não atrapalha a conversa
  }
}
