// Sinais sonoros curtos do modo conversa no celular, gerados na hora (WAV de dois bipes) e tocados pelo expo-audio:
// "listen" = dois bipes subindo (pode falar); "end" = dois bipes descendo (modo conversa encerrado).
import { saveAudio } from './audioFile';
import { playClip } from './player';

const RATE = 22050;
const cache = new Map<string, Uint8Array>();

function tones(frequencies: number[]): Uint8Array {
  const note = Math.round(RATE * 0.13);
  const gap = Math.round(RATE * 0.09);
  const samples = new Int16Array(gap * (frequencies.length - 1) + note);
  frequencies.forEach((f, n) => {
    const start = n * gap;
    for (let i = 0; i < note; i++) {
      const t = i / RATE;
      const envelope = Math.min(1, t / 0.015) * Math.exp(-t * 40);
      const v = Math.sin(2 * Math.PI * f * t) * envelope * 0.25 * 32767;
      samples[start + i] = Math.max(-32768, Math.min(32767, samples[start + i] + v));
    }
  });
  const bytes = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const text = (o: number, s: string) => [...s].forEach((ch, i) => view.setUint8(o + i, ch.charCodeAt(0)));
  text(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, RATE, true);
  view.setUint32(28, RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((s, i) => view.setInt16(44 + i * 2, s, true));
  return bytes;
}

export function earcon(kind: 'listen' | 'end'): void {
  let wav = cache.get(kind);
  if (!wav) {
    wav = tones(kind === 'listen' ? [660, 880] : [660, 440]);
    cache.set(kind, wav);
  }
  saveAudio(wav, 'wav')
    .then((file) => playClip(file, 0.6).done)
    .catch(() => undefined); // sem som não atrapalha a conversa
}
