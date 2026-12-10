// Ouvir pelo microfone (navegador). A detecção de fala usa o Silero VAD (biblioteca vad-web, carregada da CDN
// só quando você toca no microfone pela primeira vez): ele percebe quando você começa e para de falar e entrega
// o áudio da fala, que vira um WAV e vai para o servidor transcrever. Se o Silero não carregar, cai para uma
// gravação simples: toque no microfone de novo para enviar.
import { Platform } from 'react-native';

const ORT_BASE = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/';
const VAD_BASE = 'https://cdn.jsdelivr.net/npm/@ricky0123/vad-web@0.0.31/dist/';
const NO_SPEECH_MS = 9000; // sem ouvir nada nesse tempo, desiste
const MAX_RECORD_MS = 60000; // gravação simples: no máximo 1 minuto

type MicVAD = { start(): Promise<void>; pause(): Promise<void>; destroy(): Promise<void> };
type VadGlobal = {
  MicVAD: {
    new: (options: {
      model: 'v5';
      baseAssetPath: string;
      onnxWASMBasePath: string;
      positiveSpeechThreshold?: number;
      negativeSpeechThreshold?: number;
      redemptionMs?: number;
      minSpeechMs?: number;
      submitUserSpeechOnPause?: boolean;
      startOnLoad?: boolean;
      getStream?: () => Promise<MediaStream>;
      resumeStream?: () => Promise<MediaStream>;
      onSpeechStart?: () => void;
      onSpeechEnd?: (audio: Float32Array) => void;
      onVADMisfire?: () => void;
    }) => Promise<MicVAD>;
  };
};

export const canListen = (): boolean =>
  Platform.OS === 'web' && typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;

const scripts = new Map<string, Promise<void>>();
function loadScript(src: string): Promise<void> {
  let loading = scripts.get(src);
  if (!loading) {
    loading = new Promise<void>((resolve, reject) => {
      const el = document.createElement('script');
      el.src = src;
      el.async = true;
      el.crossOrigin = 'anonymous';
      el.onload = () => resolve();
      el.onerror = () => reject(new Error(`não carregou ${src}`));
      document.head.appendChild(el);
    });
    loading.catch(() => scripts.delete(src));
    scripts.set(src, loading);
  }
  return loading;
}

async function loadVad(): Promise<VadGlobal | null> {
  try {
    await loadScript(`${ORT_BASE}ort.wasm.min.js`);
    await loadScript(`${VAD_BASE}bundle.min.js`);
    return (globalThis as unknown as { vad?: VadGlobal }).vad ?? null;
  } catch {
    return null;
  }
}

// Áudio do Silero (16 kHz, float) -> WAV de 16 bits, que o Whisper e o Gemini aceitam.
export function encodeWav(samples: Float32Array, sampleRate = 16000): Blob {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const text = (offset: number, s: string) => [...s].forEach((ch, i) => view.setUint8(offset + i, ch.charCodeAt(0)));
  text(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

export type ListenEvents = {
  onReady: (mode: 'vad' | 'manual') => void; // microfone aberto
  onSpeechStart: () => void; // começou a falar
  onAudio: (audio: Blob, filename: string) => void; // terminou de falar: áudio pronto
  onNothing: (reason: 'silence' | 'stopped') => void; // ninguém falou (no prazo, ou você parou antes)
  onError: (message: string) => void;
};

export type Listening = { mode: 'vad' | 'manual'; finish: () => void; cancel: () => void };

function micError(error: unknown): string {
  const name = (error as { name?: string })?.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'O navegador bloqueou o microfone. Libere o acesso no cadeado ao lado do endereço e tente de novo.';
  }
  if (name === 'NotFoundError') return 'Nenhum microfone encontrado.';
  return 'Não consegui abrir o microfone.';
}

export type ListenOptions = {
  noSpeechMs?: number; // quanto tempo esperar alguém começar a falar
  needVad?: boolean; // o modo conversa só funciona com a detecção de fala (sem ela não sabe quando você parou)
  // mais exigente enquanto o A.RION fala (para o eco da voz dele não contar como você falando)
  positiveSpeechThreshold?: number;
  negativeSpeechThreshold?: number;
  minSpeechMs?: number;
  redemptionMs?: number; // pausa que encerra a fala
  echoCancellation?: boolean; // só enquanto o A.RION fala (microfone de interrupção)
};

// Microfone para reconhecimento de fala: a supressão de ruído do navegador "come" consoantes de quem fala
// baixo (o Whisper entendia "Olha aí, tamagintes" no lugar de "E aí, tá me ouvindo") e o próprio Whisper já
// lida bem com ruído; o ganho automático fica ligado para a voz chegar num volume bom. O cancelamento de eco
// só é necessário enquanto o A.RION fala (senão a voz dele volta pelo microfone).
function micStream(echoCancellation: boolean) {
  return () =>
    navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation, noiseSuppression: false, autoGainControl: true },
    });
}

// Ajusta o volume da fala antes de mandar para transcrever: fala baixa sobe (até 8x), sem estourar.
export function normalizeVolume(samples: Float32Array): Float32Array {
  let peak = 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = Math.abs(samples[i]);
    if (v > peak) peak = v;
    sum += samples[i] * samples[i];
  }
  const rms = Math.sqrt(sum / Math.max(1, samples.length));
  if (!rms || !peak) return samples;
  const gain = Math.min(8, 0.1 / rms, 0.95 / peak); // alvo ~ -20 dBFS de média, pico abaixo de 0,95
  if (gain <= 1.05) return samples;
  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = samples[i] * gain;
  return out;
}

// Pausa (ms) que encerra a sua fala. Com 0,9 s, quem parava para pensar no meio da frase tinha a frase
// cortada ao meio (e o A.RION respondia à metade); 1,2 s dá folga sem demorar demais para responder.
const DEFAULT_REDEMPTION_MS = 1200;

export async function startListening(events: ListenEvents, options: ListenOptions = {}): Promise<Listening | null> {
  if (!canListen()) {
    events.onError('Este navegador não dá acesso ao microfone.');
    return null;
  }
  const vad = await loadVad();
  if (!vad && options.needVad) {
    events.onError('A detecção de fala não carregou (sem internet?). O modo conversa precisa dela.');
    return null;
  }
  if (vad) {
    let done = false;
    let heard = false;
    let instance: MicVAD | null = null;
    const close = () => {
      done = true;
      clearTimeout(silence);
      instance?.destroy().catch(() => undefined);
    };
    const silence = setTimeout(() => {
      if (!heard && !done) {
        close();
        events.onNothing('silence');
      }
    }, options.noSpeechMs ?? NO_SPEECH_MS);
    try {
      instance = await vad.MicVAD.new({
        model: 'v5',
        baseAssetPath: VAD_BASE,
        onnxWASMBasePath: ORT_BASE,
        positiveSpeechThreshold: options.positiveSpeechThreshold ?? 0.5,
        negativeSpeechThreshold: options.negativeSpeechThreshold ?? 0.35,
        redemptionMs: options.redemptionMs ?? DEFAULT_REDEMPTION_MS,
        minSpeechMs: options.minSpeechMs ?? 300,
        submitUserSpeechOnPause: true, // tocar no microfone no meio da fala envia o que já foi dito
        startOnLoad: false,
        getStream: micStream(!!options.echoCancellation),
        resumeStream: micStream(!!options.echoCancellation),
        onSpeechStart: () => {
          heard = true;
          if (!done) events.onSpeechStart();
        },
        onSpeechEnd: (audio) => {
          if (done) return;
          close();
          events.onAudio(encodeWav(normalizeVolume(audio)), 'fala.wav');
        },
        onVADMisfire: () => {
          heard = false; // ruído curto: continua ouvindo
        },
      });
      if (done) {
        instance.destroy().catch(() => undefined);
        return null;
      }
      await instance.start();
    } catch (error) {
      close();
      events.onError(micError(error));
      return null;
    }
    events.onReady('vad');
    const finish = async () => {
      if (done || !instance) return;
      if (heard) await instance.pause().catch(() => undefined); // dispara onSpeechEnd com o que já foi dito
      if (!done) {
        close();
        events.onNothing('stopped');
      }
    };
    return { mode: 'vad', finish: () => void finish(), cancel: close };
  }

  // Sem o Silero: grava até você tocar no microfone de novo.
  let stream: MediaStream;
  try {
    stream = await micStream(false)();
  } catch (error) {
    events.onError(micError(error));
    return null;
  }
  const type = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4'].find((t) => MediaRecorder.isTypeSupported(t));
  const recorder = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
  const chunks: Blob[] = [];
  let send = true;
  recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  recorder.onstop = () => {
    stream.getTracks().forEach((t) => t.stop());
    clearTimeout(limit);
    if (!send) return;
    const mime = recorder.mimeType || 'audio/webm';
    const ext = mime.includes('ogg') ? 'ogg' : mime.includes('mp4') ? 'm4a' : 'webm';
    if (chunks.length) events.onAudio(new Blob(chunks, { type: mime.split(';')[0] }), `fala.${ext}`);
    else events.onNothing('stopped');
  };
  const limit = setTimeout(() => recorder.state === 'recording' && recorder.stop(), MAX_RECORD_MS);
  recorder.start();
  events.onReady('manual');
  events.onSpeechStart();
  return {
    mode: 'manual',
    finish: () => recorder.state === 'recording' && recorder.stop(),
    cancel: () => {
      send = false;
      if (recorder.state === 'recording') recorder.stop();
    },
  };
}
