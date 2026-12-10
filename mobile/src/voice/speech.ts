// Ler respostas em voz alta: o texto é dividido em frases enquanto chega, cada frase vira áudio (voz do Edge, no PC
// ou no próprio celular) e as frases tocam uma atrás da outra. A próxima já é pedida enquanto a atual toca, então
// a voz começa logo na primeira frase, sem esperar a resposta inteira. No celular, se a voz do Edge falhar, a frase
// é lida pela voz do próprio Android.
import { deviceSpeak, hasDeviceVoice } from './deviceVoice';
import { canPlay, playClip, PlaybackBlocked, type Clip } from './player';

export const canSpeak = (): boolean => canPlay();

const MIN_CHARS = 28; // a 1ª fala: curta, para a voz começar logo (frases como "1." ou "Ok." se juntam com a seguinte)
// as seguintes juntam 2 ou 3 frases num áudio só: cada áudio separado recomeça a entonação e tem uma pausinha
// nas pontas, e frase por frase soava "picotado", robótico
const MIN_NEXT_CHARS = 170;
const MAX_CHARS = 420; // sem pontuação por muito tempo: corta no último espaço

// Divide o texto que chega aos pedaços em frases completas para ler.
export class SentenceSplitter {
  private buffer = '';
  private emitted = 0;

  push(text: string): string[] {
    this.buffer += text;
    const out: string[] = [];
    for (;;) {
      const cut = this.nextCut();
      if (cut <= 0) break;
      const piece = this.buffer.slice(0, cut).trim();
      this.buffer = this.buffer.slice(cut);
      if (piece) {
        out.push(piece);
        this.emitted += 1;
      }
    }
    return out;
  }

  flush(): string[] {
    const rest = this.buffer.trim();
    this.buffer = '';
    return rest ? [rest] : [];
  }

  private nextCut(): number {
    const b = this.buffer;
    const fence = b.indexOf('```');
    if (fence >= 0) {
      // bloco de código vai inteiro (o servidor troca por "trecho de código"); espera ele fechar
      const close = b.indexOf('```', fence + 3);
      if (fence >= MIN_CHARS) return fence; // lê o texto de antes do código
      return close >= 0 ? close + 3 : -1;
    }
    const min = this.emitted ? MIN_NEXT_CHARS : MIN_CHARS;
    // depois da 1ª fala, só corta em fim de frase (. ! ? …) ou parágrafo: ":" e ";" ficam no meio do áudio
    const re = this.emitted ? /[.!?…](?=\s)|\n{2,}/g : /[.!?…:;](?=\s)|\n+/g;
    let match: RegExpExecArray | null;
    while ((match = re.exec(b))) {
      const end = match.index + match[0].length;
      if (b.slice(0, end).trim().length >= min) return end;
    }
    if (b.length > MAX_CHARS) {
      const space = b.lastIndexOf(' ', MAX_CHARS);
      return space > min ? space : MAX_CHARS;
    }
    return -1;
  }
}

export function splitSentences(text: string): string[] {
  const splitter = new SentenceSplitter();
  return [...splitter.push(text), ...splitter.flush()];
}

type Item = { text: string; audio: Promise<Blob | null> };

// Fila de frases para tocar. Cada leitura tem uma "chave" (o id da mensagem): ler outra mensagem para a atual.
export class SpeechQueue {
  private items: Item[] = [];
  private current: Clip | null = null;
  private controller = new AbortController();
  private running = false;
  private finishing = false;
  private key: string | null = null;
  private generation = 0;
  private volume = 1;
  private said: string[] = []; // frases desta leitura (para reconhecer o eco da própria voz no microfone)

  constructor(
    private synth: (text: string, signal: AbortSignal) => Promise<Blob>,
    private onChange: (key: string | null) => void,
    private onError: (message: string) => void,
  ) {}

  get playingKey(): string | null {
    return this.key;
  }

  // Texto que esta leitura já mandou falar.
  get spokenText(): string {
    return this.said.join(' ');
  }

  // Abaixa (ex.: 0.25 enquanto você fala por cima) ou volta (1) o volume, inclusive das próximas frases.
  setVolume(volume: number) {
    this.volume = Math.max(0, Math.min(1, volume));
    this.current?.setVolume(this.volume);
  }

  // Acrescenta frases à leitura da mensagem `key` (se outra estava tocando, ela para).
  enqueue(key: string, sentences: string[]) {
    if (!sentences.length) return;
    if (this.key !== key) {
      this.stop();
      this.key = key;
      this.said = [];
      this.volume = 1;
      this.onChange(key);
    }
    this.said.push(...sentences);
    for (const text of sentences) {
      const signal = this.controller.signal;
      const audio = this.synth(text, signal).catch((error: unknown) => {
        // no celular a frase é lida pela voz do Android (sem aviso); no navegador aparece o erro
        if (!signal.aborted && !hasDeviceVoice) this.onError(error instanceof Error ? error.message : 'Não consegui gerar a voz.');
        return null;
      });
      this.items.push({ text, audio });
    }
    if (!this.running) void this.run(this.generation);
  }

  // A resposta terminou de chegar: quando a fila esvaziar, a leitura acaba.
  end(key: string) {
    if (this.key !== key) return;
    this.finishing = true;
    if (!this.running && !this.items.length) this.finish();
  }

  stop() {
    this.generation += 1;
    this.controller.abort();
    this.controller = new AbortController();
    this.items = [];
    this.finishing = false;
    this.current?.stop();
    this.current = null;
    this.running = false;
    if (this.key !== null) {
      this.key = null;
      this.onChange(null);
    }
  }

  private finish() {
    this.finishing = false;
    if (this.key !== null) {
      this.key = null;
      this.onChange(null);
    }
  }

  private async run(generation: number) {
    this.running = true;
    while (generation === this.generation) {
      const item = this.items.shift();
      if (!item) break;
      const blob = await item.audio;
      if (generation !== this.generation) return;
      if (!blob) {
        if (hasDeviceVoice) await deviceSpeak(item.text, this.controller.signal); // voz do Android de reserva
        continue;
      }
      await this.play(blob, generation);
    }
    if (generation !== this.generation) return;
    this.running = false;
    if (this.finishing && !this.items.length) this.finish();
  }

  private async play(blob: Blob, generation: number): Promise<void> {
    const clip = playClip(blob, this.volume);
    this.current = clip;
    try {
      await clip.done;
    } catch (error) {
      if (generation === this.generation) {
        this.onError(error instanceof PlaybackBlocked ? error.message : 'Não consegui tocar o áudio.');
      }
    } finally {
      if (this.current === clip) this.current = null;
    }
  }
}
