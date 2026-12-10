// Ouvir pelo microfone no celular (expo-audio). A gravação sai em AAC (.m4a, que o Whisper aceita) e o medidor de
// volume é lido a cada 100 ms para perceber sozinho quando você começa e para de falar (o mesmo papel do Silero VAD
// do navegador): o ruído do ambiente é medido no começo, fala é o que passa dele por uma margem, e uma pausa de
// ~1,2 s encerra. Enquanto o A.RION fala ("falar por cima"), a margem é maior e a gravação usa o modo de chamada
// do Android, que cancela o eco da própria voz.
import { AudioModule, getRecordingPermissionsAsync, RecordingPresets, requestRecordingPermissionsAsync, type RecordingOptions } from 'expo-audio';
import { File } from 'expo-file-system';

import { addVoiceDiag } from './diag';
import { prepareAudioMode } from './player';
import { POLL_MS, SpeechDetector } from './vad';

const NO_SPEECH_MS = 9000;
const MAX_RECORD_MS = 60000;
const NO_METER_MS = 8000; // sem medidor de volume: envia depois desse tempo
const DEFAULT_REDEMPTION_MS = 1200;
let counter = 0;

export const canListen = (): boolean => true;

export type ListenEvents = {
  onReady: (mode: 'vad' | 'manual') => void;
  onSpeechStart: () => void;
  onAudio: (audio: Blob, filename: string) => void;
  onNothing: (reason: 'silence' | 'stopped') => void;
  onError: (message: string) => void;
};

export type Listening = { mode: 'vad' | 'manual'; finish: () => void; cancel: () => void };

export type ListenOptions = {
  noSpeechMs?: number;
  needVad?: boolean;
  positiveSpeechThreshold?: number; // 0,5 normal; 0,75 enquanto o A.RION fala (mais exigente)
  negativeSpeechThreshold?: number;
  minSpeechMs?: number;
  redemptionMs?: number;
  echoCancellation?: boolean;
};

async function permission(): Promise<boolean> {
  const now = await getRecordingPermissionsAsync().catch(() => null);
  if (now?.granted) return true;
  return (await requestRecordingPermissionsAsync().catch(() => null))?.granted ?? false;
}

export async function startListening(events: ListenEvents, options: ListenOptions = {}): Promise<Listening | null> {
  if (!(await permission())) {
    events.onError('Permita o uso do microfone para o A.RION (configurações do Android → Apps → A.RION → Permissões).');
    return null;
  }
  await prepareAudioMode();
  const strict = (options.positiveSpeechThreshold ?? 0.5) >= 0.7;
  const android = {
    outputFormat: 'mpeg4',
    audioEncoder: 'aac',
    audioSource: options.echoCancellation ? 'voice_communication' : 'mic',
  } as const;
  const recording: RecordingOptions = {
    extension: '.m4a',
    sampleRate: 16000,
    numberOfChannels: 1,
    bitRate: 64000,
    isMeteringEnabled: true,
    fileName: `fala-${counter++ % 8}`, // poucas gravações no cache: cada nova sobrescreve uma antiga
    android,
    ios: RecordingPresets.HIGH_QUALITY.ios, // o app é só Android hoje; no iPhone usaria o padrão do Expo
    web: {},
  };
  // As opções vão já na criação, "achatadas" como o useAudioRecorder faz: no Android o medidor de volume só liga se
  // isMeteringEnabled vier no construtor (o prepareToRecordAsync com opções não liga). Sem medidor, o app nunca
  // percebia a fala (era o "não me escuta" de 21/11/2026).
  const { android: _a, ios: _i, web: _w, ...common } = recording;
  // AudioModule é o módulo nativo (objeto), não um namespace; é assim que o próprio useAudioRecorder cria o gravador
  // eslint-disable-next-line import/namespace
  const recorder = new AudioModule.AudioRecorder({ ...common, ...android } as unknown as RecordingOptions);
  try {
    await recorder.prepareToRecordAsync(); // usa as opções do construtor
    recorder.record();
  } catch {
    try {
      recorder.release();
    } catch {
      // segue
    }
    events.onError('Não consegui abrir o microfone (outro app pode estar usando).');
    return null;
  }

  const detector = new SpeechDetector(
    strict ? 20 : 12,
    strict ? -35 : -50,
    options.minSpeechMs ?? 300,
    options.redemptionMs ?? DEFAULT_REDEMPTION_MS,
  );
  const started = Date.now();
  let done = false;

  const close = async (outcome: string): Promise<string | null> => {
    done = true;
    clearInterval(timer);
    const s = detector.stats();
    const db = (v: number | null) => (v === null || v <= -159 ? '-' : `${v.toFixed(0)}dB`);
    addVoiceDiag(
      `${options.echoCancellation ? 'por cima' : 'ouvir'}: ${outcome} em ${((Date.now() - started) / 1000).toFixed(1)}s · ` +
        `medidor ${meter} · ruído ${db(s.floor)} (mín ${db(quietest)}) · pico ${db(peak)} · fala ${s.heard ? `sim${s.reason ? ` (fim: ${s.reason})` : ''}` : 'não'}`,
    );
    try {
      await recorder.stop();
    } catch {
      // já parado
    }
    const uri = recorder.uri;
    try {
      recorder.release();
    } catch {
      // segue
    }
    return uri;
  };

  const send = async (outcome = 'enviou') => {
    if (done) return;
    const uri = await close(outcome);
    if (!uri) return events.onNothing('stopped');
    events.onAudio(new File(uri) as unknown as Blob, 'fala.m4a');
  };

  // Segurança: se o medidor não responder (aparelho que não informa o volume), grava sem detector: tocar no microfone
  // envia, e no modo conversa a fala vai depois de alguns segundos. O Whisper descarta o que for só barulho.
  let meter: 'waiting' | 'ok' | 'none' = 'waiting';
  let peak = -160;
  let quietest = -160;
  const timer = setInterval(() => {
    if (done) return;
    const now = Date.now();
    let level: number | undefined;
    try {
      level = recorder.getStatus().metering;
    } catch {
      level = undefined;
    }
    if (level !== undefined && level > -159) {
      meter = 'ok';
      peak = Math.max(peak, level);
      quietest = quietest <= -159 ? level : Math.min(quietest, level);
    }
    if (meter === 'waiting' && now - started > 1500) {
      meter = 'none';
      events.onSpeechStart();
    }
    if (meter === 'none') {
      if (now - started > NO_METER_MS) void send('enviou sem medidor');
      return;
    }
    const event = detector.push(level ?? -160, now);
    if (event === 'start') events.onSpeechStart();
    else if (event === 'end' || (detector.heard && now - started > MAX_RECORD_MS)) void send();
    else if (!detector.heard && now - started > (options.noSpeechMs ?? NO_SPEECH_MS)) {
      void close('sem fala no prazo').then(() => events.onNothing('silence'));
    }
  }, POLL_MS);

  events.onReady('vad');
  return {
    mode: 'vad',
    finish: () => {
      if (done) return;
      // tocar no microfone envia o que foi gravado: se o detector não percebeu a fala, o Whisper decide
      void send(detector.heard ? 'enviou (toque)' : 'enviou (toque, sem perceber fala)');
    },
    cancel: () => {
      if (!done) void close('cancelou');
    },
  };
}
