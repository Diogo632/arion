// Áudio da voz no celular: cada frase falada (MP3 do Edge) e cada gravação do microfone viram um arquivo
// temporário no cache do app, apagado depois de tocar ou de transcrever. O "Blob" que circula é o File do
// expo-file-system (que o fetch/FormData do Expo aceita e o tocador abre pela uri).
import { Directory, File, Paths } from 'expo-file-system';

const dir = new Directory(Paths.cache, 'arion-voz');
let counter = 0;
let cleaned = false;

function ensureDir() {
  if (!cleaned) {
    cleaned = true;
    try {
      if (dir.exists) dir.delete(); // sobras de uma sessão anterior
    } catch {
      // segue
    }
  }
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
}

export async function saveAudio(bytes: Uint8Array, ext: string): Promise<Blob> {
  ensureDir();
  const file = new File(dir, `${Date.now()}-${counter++}.${ext}`);
  file.create({ overwrite: true });
  await file.write(bytes);
  return file as unknown as Blob;
}

export function audioUri(blob: Blob): string | null {
  const uri = (blob as unknown as { uri?: unknown }).uri;
  return typeof uri === 'string' ? uri : null;
}

/** Um Blob comum (ex.: o áudio que veio do servidor do PC) vira arquivo para o tocador. */
export async function asAudioFile(blob: Blob, ext = 'mp3'): Promise<Blob> {
  if (audioUri(blob)) return blob;
  const bytes = await new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const data = String(reader.result ?? '');
      const b64 = data.slice(data.indexOf(',') + 1);
      const bin = globalThis.atob(b64);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      resolve(out);
    };
    reader.onerror = () => reject(new Error('não consegui ler o áudio'));
    reader.readAsDataURL(blob);
  });
  return saveAudio(bytes, ext);
}

export function discardAudio(blob: Blob): void {
  const uri = audioUri(blob);
  if (!uri) return;
  try {
    new File(uri).delete();
  } catch {
    // já apagado
  }
}
