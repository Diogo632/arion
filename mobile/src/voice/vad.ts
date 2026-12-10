// Detector de fala pelo medidor de volume do microfone (celular). Sem dependências do React Native, para ser
// testado em Node.
//
// O medidor do Android dá o pico de volume desde a última leitura (dBFS, de -160 a 0), lido a cada 100 ms.
// - Ruído do ambiente: o percentil 30 das últimas ~2 s de leituras enquanto ninguém fala (o mínimo puro, usado na
//   primeira versão, ficava baixo demais num celular com ganho automático e qualquer ruído virava "fala" que nunca
//   terminava: o "fica ouvindo sem parar" de 21/11/2026).
// - Começo da fala: passa do ruído por uma margem durante minSpeechMs.
// - Fim da fala: o ruído fica "congelado" no começo, e a fala acaba quando o volume fica abaixo do maior entre
//   (ruído + 6 dB) e (pico da sua voz - 24 dB) por redemptionMs. Assim um ambiente barulhento não segura a fala.
// - Segurança: fala de mais de maxSpeechMs termina de qualquer jeito.
export const POLL_MS = 100;

const WINDOW = 20; // ~2 s de leituras para medir o ruído
const CALIBRATION = 4; // leituras antes de poder perceber fala

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)))];
}

export type DetectorStats = { floor: number | null; peak: number; heard: boolean; reason: string };

export class SpeechDetector {
  private window: number[] = [];
  private floor: number | null = null;
  private noiseHigh: number | null = null; // os picos do ruído (percentil 90), congelados no começo da fala
  private loudStreak = 0;
  private loudMs = 0;
  private lastLoud = 0;
  private startedAt = 0;
  private speechPeak = -160;
  private ended = false;
  heard = false;
  peak = -160; // maior volume visto (diagnóstico)
  reason = '';

  constructor(
    private margin: number,
    private minimum: number,
    private minSpeechMs: number,
    private redemptionMs: number,
    private maxSpeechMs = 20000,
  ) {}

  private startThreshold(): number {
    return Math.min(-10, Math.max(this.minimum, (this.floor ?? -60) + this.margin));
  }

  private endThreshold(): number {
    // acima dos picos do ruído (senão um barulho que oscila segura a fala para sempre), mas abaixo da sua voz
    const noise = Math.max((this.floor ?? -60) + 6, (this.noiseHigh ?? -60) + 3);
    return Math.min(Math.max(noise, this.speechPeak - 24), this.speechPeak - 6);
  }

  stats(): DetectorStats {
    return { floor: this.floor, peak: this.peak, heard: this.heard, reason: this.reason };
  }

  /** level em dBFS (-160 = sem leitura). Devolve 'start' quando a fala começa, 'end' quando ela termina. */
  push(level: number, now: number): 'start' | 'end' | null {
    if (this.ended) return null;
    if (!Number.isFinite(level)) level = -160;
    // o Android devolve -160 quando ainda não tem leitura (a primeira, logo ao abrir): não entra na conta
    const valid = level > -100;
    if (valid) this.peak = Math.max(this.peak, level);
    if (!this.heard) {
      if (!valid) {
        this.loudMs = 0;
        return null;
      }
      this.window.push(level);
      if (this.window.length > WINDOW) this.window.shift();
      this.floor = percentile(this.window, 0.3);
      if (this.window.length < CALIBRATION) return null;
      if (level > this.startThreshold()) {
        this.loudMs += POLL_MS;
        if (this.loudMs >= this.minSpeechMs) {
          this.heard = true;
          this.startedAt = now;
          this.lastLoud = now;
          this.speechPeak = level;
          // os picos do ruído, medidos antes da fala (sem as leituras altas que já eram a sua voz)
          const quiet = this.window.slice(0, Math.max(1, this.window.length - Math.round(this.minSpeechMs / POLL_MS)));
          this.noiseHigh = percentile(quiet, 0.9);
          return 'start';
        }
      } else {
        this.loudMs = 0; // barulho curto: não era fala
      }
      return null;
    }
    if (valid) {
      this.speechPeak = Math.max(this.speechPeak, level);
      // fala é volume alto em leituras seguidas; um pico isolado (um estalo, um carro) não segura a fala
      this.loudStreak = level > this.endThreshold() ? this.loudStreak + 1 : 0;
      if (this.loudStreak >= 2) this.lastLoud = now;
    }
    if (now - this.startedAt >= this.maxSpeechMs) {
      this.reason = 'tempo máximo';
    } else if (now - this.lastLoud >= this.redemptionMs) {
      this.reason = 'pausa';
    } else {
      return null;
    }
    this.ended = true;
    return 'end';
  }
}
