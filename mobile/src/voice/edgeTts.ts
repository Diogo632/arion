// Vozes neurais do "Ler em voz alta" do Microsoft Edge (Antonio, Francisca, Thalita), direto do celular: o mesmo
// serviço que o PC usa pela biblioteca edge-tts (Python), reescrito aqui. É um uso não oficial: pode parar de
// funcionar um dia; por isso a fila de voz cai para a voz do próprio Android quando ele falha.
//
// O serviço exige um token (Sec-MS-GEC) que muda a cada 5 minutos: um hash próprio da Microsoft (uma variação do
// SHA-256 com estado e constantes trocados, mais o "CS64"), copiado da edge-tts 7.x. O teste
// (scripts/voice-test.ts) compara o resultado com o da biblioteca Python para os mesmos horários.

const TRUSTED_CLIENT_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
const WSS_URL = `wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken=${TRUSTED_CLIENT_TOKEN}`;
const CHROMIUM_FULL = '143.0.3650.75';
const CHROMIUM_MAJOR = CHROMIUM_FULL.split('.')[0];
const SEC_MS_GEC_VERSION = `2-${CHROMIUM_FULL}`;
const WIN_EPOCH = 11644473600;

export const EDGE_HEADERS: Record<string, string> = {
  Pragma: 'no-cache',
  'Cache-Control': 'no-cache',
  Origin: 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
  'User-Agent': `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROMIUM_MAJOR}.0.0.0 Safari/537.36 Edg/${CHROMIUM_MAJOR}.0.0.0`,
  'Accept-Language': 'en-US,en;q=0.9',
};

// ---------------- token (constantes geradas da edge-tts) ----------------
const INITIAL = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
const STATE = [0xfd9fbea2, 0x91243ce7, 0xbe499094, 0xcd2e1e0a, 0x6c006f49, 0x04bd35ab, 0xfeb0a7e4, 0x03effbd2];
const SCHEDULE = [0xeb24bf9e, 0x1558691f, 0xa0c09ee2, 0x0cfa32ba, 0xa622ee8c, 0xd1dd9491, 0xc0dd25a0, 0xf9e70ab6, 0xf0c31573, 0x7058ce4e, 0x7188e606, 0x00e5ab33, 0xd258b060, 0x72766564];
const K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];
const ADJ = 0xc9dc06a7;
const K_BLOCK = [...K.slice(0, 14), ADJ, ...K.slice(15)];
const SIG0_ADJ = 0x059c0b80;
const SIG1_ADJ = 0x000b92c0;
const CS64_COEF = [0xe82e91b1, 0x44de24c6, 0x3beb65bc, 0xc89c5933, 0x8d1ec211, 0x314ef5d5, 0xe92491b1, 0xf0a5b9d5, 0x06064cf3, 0xda79fa60, 0xbed20560, 0x89f9c9f8, 0x35fa38c6, 0xcb49e3c6];
const CS64_OFFSET = [0xb32700d0, 0x88dff51d, 0x29514038, 0xb328cbdf, 0xd405b4d5, 0x26e55f3c, 0x607801c6, 0x82b2c1fb, 0xfa51a3da, 0x207cc464, 0x3c3c74f3, 0xd2d14b61, 0xbb04a2c1, 0xc5626167];
const CS64_FACTOR = 0x82893933;
const CS64_ADJ0 = 0xf2f90b1a;
const CS64_ADJ1 = 0x0b1a0000;

const u = (x: number) => x >>> 0;
const rotr = (x: number, n: number) => u((x >>> n) | (x << (32 - n)));
const rol16 = (x: number) => u((x << 16) | (x >>> 16));
const mul = (a: number, b: number) => u(Math.imul(a, b));
const sigma0 = (v: number) => u(rotr(v, 7) ^ rotr(v, 18) ^ (v >>> 3));
const sigma1 = (v: number) => u(rotr(v, 17) ^ rotr(v, 19) ^ (v >>> 10));

function rounds(state: number[], words: number[], first = 0): number[] {
  let [a, b, c, d, e, f, g, h] = state;
  const k = first === 14 ? K_BLOCK : K;
  for (let i = first; i < 64; i++) {
    const t1 = u(h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + u(g ^ (e & (f ^ g))) + k[i] + words[i]);
    const t2 = u((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + u((a & b) | (c & (a | b))));
    h = g;
    g = f;
    f = e;
    e = u(d + t1);
    d = c;
    c = b;
    b = a;
    a = u(t1 + t2);
  }
  return [a, b, c, d, e, f, g, h];
}

function expand(words: number[], first = 16) {
  for (let i = first; i < 64; i++) words.push(u(sigma1(words[i - 2]) + words[i - 7] + sigma0(words[i - 15]) + words[i - 16]));
}

const be = (bytes: Uint8Array, start: number, end: number) => {
  let v = 0;
  for (let i = start; i < end; i++) v = v * 256 + bytes[i];
  return v;
};

function shaInit(data: Uint8Array): number[] {
  const words = [...new Array(14).fill(0), be(data, 0, 3), be(data, 3, 7)];
  for (let i = 16; i < 30; i++) {
    let v = SCHEDULE[i - 16];
    if (i - 2 >= 14) v += i === 16 ? u(sigma1(words[i - 2]) ^ SIG1_ADJ) : sigma1(words[i - 2]);
    if (i - 7 >= 14) v += words[i - 7];
    if (i - 15 >= 14) v += i === 29 ? u(sigma0(words[i - 15]) ^ SIG0_ADJ) : sigma0(words[i - 15]);
    words.push(u(v));
  }
  words.push(u(sigma1(words[28]) + words[23] + sigma0(words[15]) + words[14] + ADJ - K[14]));
  expand(words, 31);
  const working = rounds(STATE, words, 14);
  return INITIAL.map((x, i) => u(x + working[i]));
}

function shaDigest(data: Uint8Array): Uint8Array {
  const length = 57 + data.length;
  const zeros = (((55 - length) % 64) + 64) % 64;
  const rest = data.subarray(7);
  const padded = new Uint8Array(rest.length + 1 + zeros + 8);
  padded.set(rest);
  padded[rest.length] = 0x80;
  const bits = length * 8;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(bits / 2 ** 32));
  view.setUint32(padded.length - 4, bits >>> 0);
  let state = shaInit(data.subarray(0, 7));
  for (let off = 0; off < padded.length; off += 64) {
    const words: number[] = [];
    for (let i = 0; i < 16; i++) words.push(view.getUint32(off + i * 4));
    expand(words);
    const working = rounds(state, words);
    state = state.map((x, i) => u(x + working[i]));
  }
  const out = new Uint8Array(32);
  const ov = new DataView(out.buffer);
  state.forEach((x, i) => ov.setUint32(i * 4, x));
  return out;
}

function cs64(data: Uint8Array, digest: Uint8Array): [number, number] {
  const dv = new DataView(digest.buffer, digest.byteOffset, digest.byteLength);
  const keyA = u(dv.getUint32(0, true) | 1);
  const keyB = u(dv.getUint32(4, true) | 1);
  const factors = [mul(keyA, CS64_FACTOR), mul(keyB, CS64_FACTOR)];
  const terms = CS64_COEF.map((c, i) => mul(c, factors[i % 2]));
  const offsets = [...CS64_OFFSET];
  // palavras de 32 bits (little-endian) de "\0" + dados, completadas com zeros até um número par
  const src = new Uint8Array(1 + data.length);
  src.set(data, 1);
  const padded = new Uint8Array(Math.ceil(src.length / 4) * 4);
  padded.set(src);
  const pv = new DataView(padded.buffer);
  const words: number[] = [];
  for (let i = 0; i < padded.length; i += 4) words.push(pv.getUint32(i, true));
  if (words.length % 2) words.push(0);
  words.forEach((word, i) => {
    let term = mul(word, i % 2 === 0 ? keyA : keyB);
    let offset = mul(rol16(word), i % 2 === 0 ? 0xef0569fb : 0xc31713db);
    if (i === 0) {
      term = u(term + mul(CS64_ADJ0, factors[0]));
      offset = u(offset + CS64_ADJ1);
    }
    terms.push(term);
    offsets.push(offset);
  });
  let swapAcc = 0;
  let swapLast = 0;
  let state = 0;
  let acc = 0;
  for (let i = 0; i < terms.length; i += 2) {
    const x = terms[i];
    const y = terms[i + 1];
    let t = rol16(u(offsets[i] + x));
    let q = mul(t, 0x76f50f34);
    swapAcc = u(swapAcc + u(mul(rol16(q), 0xc3efea97) + q));
    t = rol16(u(offsets[i + 1] + y));
    q = mul(t, 0x1881ce3c);
    swapLast = u(mul(rol16(q), 0x35bd1ec9) + q);
    swapAcc = u(swapAcc + swapLast);
    state = u(mul(state, keyA) + x);
    state = mul(rol16(state), 0xcf98b111);
    state = mul(rol16(state), 0x87085b9f);
    state = mul(rol16(state), 0x12ceb96d);
    state = mul(rol16(state), 0x257e1d83);
    acc = u(acc + state);
    t = u(mul(state, keyB) + y);
    t = mul(rol16(t), 0xa27416f5);
    t = mul(rol16(t), 0xd38396ff);
    state = mul(rol16(mul(rol16(t), 0x7c932b89)), 0xbfa49f69);
    acc = u(acc + state);
  }
  return [u(swapLast ^ state), u(swapAcc ^ acc)];
}

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();

/** O token Sec-MS-GEC (versão 2) para um horário em segundos desde 1970. */
export function secMsGec(unixSeconds: number = Date.now() / 1000): string {
  let ticks = unixSeconds + WIN_EPOCH;
  ticks -= ticks % 300;
  ticks *= 1e9 / 100;
  const text = `${BigInt(ticks)}${TRUSTED_CLIENT_TOKEN}`; // igual ao f"{ticks:.0f}" do Python
  const data = new Uint8Array([...text].map((ch) => ch.charCodeAt(0)));
  const digest = shaDigest(data);
  const [a, b] = cs64(data, digest);
  const pair = new Uint8Array(8);
  const pv = new DataView(pair.buffer);
  pv.setUint32(0, a, true);
  pv.setUint32(4, b, true);
  return `${hex(pair)}-${hex(digest)}`;
}

// ---------------- síntese ----------------
export type SocketFactory = (url: string, headers: Record<string, string>) => WebSocket;

function randomHex(n: number): string {
  let s = '';
  for (let i = 0; i < n; i++) s += Math.floor(Math.random() * 16).toString(16);
  return s;
}

function dateString(d = new Date()): string {
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const p = (n: number) => String(n).padStart(2, '0');
  return `${days[d.getUTCDay()]} ${months[d.getUTCMonth()]} ${p(d.getUTCDate())} ${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} GMT+0000 (Coordinated Universal Time)`;
}

function escapeXml(text: string): string {
  return text
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ') // caracteres que o serviço recusa
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

const defaultSocket: SocketFactory = (url, headers) =>
  // no celular o WebSocket do React Native aceita cabeçalhos no terceiro argumento
  new (WebSocket as unknown as new (u: string, p: string[] | undefined, o: { headers: Record<string, string> }) => WebSocket)(url, undefined, { headers });

export type EdgeOptions = { rate?: string; timeoutMs?: number; signal?: AbortSignal; makeSocket?: SocketFactory };

/** Texto (já limpo, curto: uma ou poucas frases) -> MP3 (24 kHz, mono). */
export function edgeSpeak(text: string, voice: string, o: EdgeOptions = {}): Promise<Uint8Array> {
  const url = `${WSS_URL}&ConnectionId=${randomHex(32)}&Sec-MS-GEC=${secMsGec()}&Sec-MS-GEC-Version=${SEC_MS_GEC_VERSION}`;
  const headers = { ...EDGE_HEADERS, Cookie: `muid=${randomHex(32).toUpperCase()};` };
  return new Promise<Uint8Array>((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    let settled = false;
    let ws: WebSocket;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      o.signal?.removeEventListener('abort', onAbort);
      try {
        ws.close();
      } catch {
        // já fechado
      }
      if (error) return reject(error);
      const total = chunks.reduce((n, c) => n + c.length, 0);
      if (!total) return reject(new Error('O Edge não devolveu áudio.'));
      const out = new Uint8Array(total);
      let pos = 0;
      for (const c of chunks) {
        out.set(c, pos);
        pos += c.length;
      }
      resolve(out);
    };
    const onAbort = () => finish(new Error('cancelado'));
    const timer = setTimeout(() => finish(new Error('O Edge demorou demais para responder.')), o.timeoutMs ?? 15000);
    if (o.signal?.aborted) return finish(new Error('cancelado'));
    o.signal?.addEventListener('abort', onAbort);
    try {
      ws = (o.makeSocket ?? defaultSocket)(url, headers);
    } catch (e) {
      return finish(e instanceof Error ? e : new Error('Não consegui abrir a conexão com o Edge.'));
    }
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => {
      ws.send(
        `X-Timestamp:${dateString()}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n` +
          '{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"true","wordBoundaryEnabled":"false"},' +
          '"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}\r\n',
      );
      const ssml =
        "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'>" +
        `<voice name='${voice}'><prosody pitch='+0Hz' rate='${o.rate ?? '+0%'}' volume='+0%'>${escapeXml(text)}</prosody></voice></speak>`;
      ws.send(`X-RequestId:${randomHex(32)}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${dateString()}Z\r\nPath:ssml\r\n\r\n${ssml}`);
    };
    ws.onmessage = (event: MessageEvent) => {
      const data = event.data as unknown;
      if (typeof data === 'string') {
        if (/Path:turn\.end/.test(data.slice(0, data.indexOf('\r\n\r\n') + 1 || data.length))) finish();
        return;
      }
      const bytes = new Uint8Array(data as ArrayBuffer);
      if (bytes.length < 2) return;
      const headerLength = (bytes[0] << 8) | bytes[1];
      const header = String.fromCharCode(...bytes.subarray(2, 2 + headerLength));
      if (!/Path:audio/.test(header) || !/Content-Type:audio\/mpeg/.test(header)) return;
      const audio = bytes.subarray(2 + headerLength);
      if (audio.length) chunks.push(audio.slice());
    };
    ws.onerror = () => finish(new Error('A conexão com a voz do Edge falhou.'));
    ws.onclose = () => {
      if (!settled) finish(chunks.length ? undefined : new Error('O Edge fechou a conexão sem áudio.'));
    };
  });
}
