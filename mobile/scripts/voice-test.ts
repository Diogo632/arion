// Teste da voz do celular em Node, com os serviços de verdade (as chaves vêm do server/.env e nunca são impressas):
// token da Microsoft igual ao da biblioteca Python, limpeza do texto, julgamento do Whisper, detector de fala e a ida e
// volta completa: o A.RION fala uma frase com a voz do Edge e o Whisper do Groq transcreve esse áudio.
//   cd mobile; npx tsx scripts/voice-test.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { DocStore, type Backend } from '../src/brain/docstore';
import { PhoneBrain } from '../src/brain/phoneBrain';
import { secMsGec, type SocketFactory } from '../src/voice/edgeTts';
import { POLL_MS, SpeechDetector } from '../src/voice/vad';
import { cleanForSpeech, cleanTranscript, judge } from '../src/voice/voiceText';

const env = readFileSync(join(__dirname, '..', '..', 'server', '.env'), 'utf-8');
const read = (name: string) => new RegExp(`^${name}=(.+)$`, 'm').exec(env)?.[1]?.trim() ?? '';
const keys = { gemini: read('GEMINI_API_KEY'), groq: read('GROQ_API_KEY') };

function nodeBackend(): Backend {
  const db = new DatabaseSync(':memory:');
  return {
    exec: async (sql) => void db.exec(sql),
    run: async (sql, params = []) => ({ changes: Number(db.prepare(sql).run(...(params as never[])).changes) }),
    all: async <T,>(sql: string, params: unknown[] = []) => db.prepare(sql).all(...(params as never[])) as T[],
    transaction: async (task) => {
      db.exec('BEGIN');
      try {
        await task();
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
  };
}

// o WebSocket do Node (undici) recebe os cabeçalhos no segundo argumento; o do celular, no terceiro
const nodeSocket: SocketFactory = (url, headers) => new (WebSocket as unknown as new (u: string, o: object) => WebSocket)(url, { headers });

const brain = new PhoneBrain({ store: new DocStore(nodeBackend()), keys: async () => keys, edgeSocket: nodeSocket });

let passed = 0;
async function step(name: string, fn: () => Promise<void> | void) {
  const t = Date.now();
  try {
    await fn();
    passed++;
    console.log(`ok   ${name} (${((Date.now() - t) / 1000).toFixed(1)}s)`);
  } catch (e) {
    console.log(`FALHOU ${name}: ${e instanceof Error ? e.stack ?? e.message : e}`);
    process.exitCode = 1;
  }
}

const words = (t: string) => t.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').match(/[a-z0-9]+/g) ?? [];

async function main() {
  await step('token da Microsoft igual ao da edge-tts (Python)', () => {
    // valores gerados por edge_tts.drm.generate_sec_ms_gec_v2 (edge-tts 7.x) em 21/11/2026
    assert.equal(secMsGec(1763740000), 'DB7FDE8551276D86-B89B5A2E530E80155C40136EA773DE1F18F530E05DCCCF3E2076C183BD8EC7E5');
    assert.equal(secMsGec(1763740123.456), 'DB7FDE8551276D86-B89B5A2E530E80155C40136EA773DE1F18F530E05DCCCF3E2076C183BD8EC7E5');
    assert.equal(secMsGec(1700000000), '2CD23A2CA0B2595A-F3C846C370E05F9CC83ACC5F995C5F5D87A4D0F14CE8936A0F902E64099E38A2');
    assert.equal(secMsGec(1800000299.9), '99E54519B490BE5C-E162DB0977FBDCB9B86DD8148BF1BCDC3C0303176CE39852A42B415935C20654');
  });

  await step('texto limpo para falar (igual ao PC)', () => {
    assert.equal(cleanForSpeech('**Oi**, eu sou o A.RION! 😀'), 'Oi, eu sou o Arion!');
    assert.equal(cleanForSpeech('Veja:\n```py\nprint(1)\n```\n- item um\n- item dois'), 'Veja: (trecho de código). item um, item dois.');
    assert.equal(cleanForSpeech('[Site](https://x.com) e https://y.com aqui'), 'Site e aqui.'); // o PC devolve o mesmo
    assert.equal(
      cleanForSpeech('Hoje:\n- Academia às 5h\n- Alemão às 18h30 (id ab12cd)\n\nTudo certo — ex.: me lembra às 17h. Ex.: amanhã.'),
      'Hoje: Academia às 5 horas, Alemão às 18:30. Tudo certo, por exemplo, me lembra às 17 horas. Por exemplo, amanhã.',
    );
  });

  await step('julgamento do Whisper (fala, dúvida, ruído)', () => {
    assert.equal(cleanTranscript('Legendas pela comunidade Amara.org'), '');
    assert.equal(cleanTranscript('A.RION.'), '');
    assert.equal(cleanTranscript('Obrigado. Obrigado. Obrigado.'), 'Obrigado.');
    const good = [{ start: 0, end: 2, avg_logprob: -0.2, no_speech_prob: 0.01 }];
    assert.deepEqual(judge('Qual é a previsão do tempo amanhã?', good), { text: 'Qual é a previsão do tempo amanhã?', uncertain: false });
    const doubt = [{ start: 0, end: 2, avg_logprob: -0.8, no_speech_prob: 0.1 }];
    assert.equal(judge('Qual é a previsão do tempo amanhã?', doubt).uncertain, true);
    const noise = [{ start: 0, end: 1, avg_logprob: -0.4, no_speech_prob: 0.09 }];
    assert.equal(judge('E aí', noise).text, ''); // "E aí" inventado no barulho
  });

  await step('detector de fala: celular com ganho automático (o caso real de 21/11/2026)', () => {
    // ruído oscilando entre -45 e -33 dB (o pico de 100 ms sobe e desce), com uma leitura vazia no começo
    const noise = (n: number, seed = 1) => Array.from({ length: n }, (_, i) => -39 + 6 * Math.sin(i * 1.7 + seed));
    const voice = (n: number) => Array.from({ length: n }, (_, i) => -14 + 4 * Math.sin(i * 2.3));
    const run = (levels: number[]) => {
      const d = new SpeechDetector(12, -50, 300, 1200);
      const events: string[] = [];
      levels.forEach((l, i) => {
        const e = d.push(l, i * POLL_MS);
        if (e) events.push(e);
      });
      return events;
    };
    assert.deepEqual(run([-160, ...noise(80)]), []); // 8 s de barulho: não é fala
    assert.deepEqual(run([-160, ...noise(15), ...voice(25), ...noise(20, 3)]), ['start', 'end']); // fala e termina
    // fala longa sem pausa: termina pelo tempo máximo (20 s)
    assert.deepEqual(run([...noise(10), ...voice(230)]), ['start', 'end']);
  });

  await step('detector de fala pelo volume do microfone', () => {
    const run = (levels: number[], strict = false) => {
      const d = new SpeechDetector(strict ? 20 : 12, strict ? -35 : -50, 300, 1200);
      const events: string[] = [];
      levels.forEach((l, i) => {
        const e = d.push(l, i * POLL_MS);
        if (e) events.push(`${e}@${i * POLL_MS}`);
      });
      return events;
    };
    const quiet = new Array(10).fill(-55);
    const speech = new Array(20).fill(-25);
    const pause = new Array(15).fill(-54);
    assert.deepEqual(run([...quiet, ...speech, ...pause]), ['start@1200', 'end@4100']);
    // sala barulhenta (-42 dB) com a primeira leitura vazia (-160): o barulho não pode contar como fala
    assert.deepEqual(run([-160, ...new Array(30).fill(-42)]), []);
    assert.deepEqual(run([-160, ...new Array(10).fill(-42), ...new Array(10).fill(-20), ...new Array(15).fill(-42)]), ['start@1300', 'end@3200']);
    assert.deepEqual(run([...quiet, -25, -25, ...quiet]), []); // estalo curto não é fala
    assert.deepEqual(run([...quiet, ...new Array(10).fill(-40), ...quiet], true), []); // eco baixo da própria voz, no modo exigente
    // uma pausa curta para pensar (0,8 s) não encerra a fala
    assert.deepEqual(run([...quiet, ...speech, ...new Array(8).fill(-54), ...speech, ...pause]), ['start@1200', 'end@6900']);
  });

  let mp3: Blob | null = null;
  const phrase = 'Amanhã às nove horas eu preciso pagar a conta de luz e levar o carro na oficina.';
  await step('voz do Edge no celular (cada voz)', async () => {
    const info = await brain.voiceInfo();
    assert.equal(info.ouvir, true);
    assert.equal(info.vozes?.length, 3);
    for (const v of info.vozes ?? []) {
      const t = Date.now();
      const audio = await brain.speak(`Olá, eu sou a voz ${v.nome}.`, undefined, v.id);
      const head = new Uint8Array(await audio.slice(0, 2).arrayBuffer());
      assert.ok(audio.size > 5000 && head[0] === 0xff, `${v.nome}: não é MP3`);
      console.log(`     ${v.nome}: ${audio.size} bytes em ${Date.now() - t} ms`);
    }
    mp3 = await brain.speak(phrase);
    await assert.rejects(brain.chooseVoice('pt-BR-Inexistente'));
    assert.equal((await brain.chooseVoice('pt-BR-FranciscaNeural')).voz, 'pt-BR-FranciscaNeural');
  });

  await step('ida e volta: o Whisper entende a voz do Edge', async () => {
    assert.ok(mp3, 'sem áudio da etapa anterior');
    const heard = await brain.transcribe(mp3 as Blob, 'fala.mp3', 'Posso te ajudar com seus lembretes.');
    console.log(`     ouviu: "${heard.text}" (dúvida: ${heard.uncertain})`);
    const want = new Set(words(phrase));
    const got = words(heard.text);
    const hit = got.filter((w) => want.has(w)).length / want.size;
    assert.ok(hit >= 0.8, `entendeu só ${Math.round(hit * 100)}% das palavras`);
    assert.equal(heard.uncertain, false);
  });

  await step('silêncio não vira texto', async () => {
    // 1,5 s de silêncio em WAV
    const n = 24000;
    const wav = new Uint8Array(44 + n * 2);
    const v = new DataView(wav.buffer);
    const s = (o: number, t: string) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
    s(0, 'RIFF');
    v.setUint32(4, 36 + n * 2, true);
    s(8, 'WAVEfmt ');
    v.setUint32(16, 16, true);
    v.setUint16(20, 1, true);
    v.setUint16(22, 1, true);
    v.setUint32(24, 16000, true);
    v.setUint32(28, 32000, true);
    v.setUint16(32, 2, true);
    v.setUint16(34, 16, true);
    s(36, 'data');
    v.setUint32(40, n * 2, true);
    const heard = await brain.transcribe(new Blob([wav], { type: 'audio/wav' }), 'fala.wav');
    assert.equal(heard.text, '', `inventou: "${heard.text}"`);
  });

  console.log(`\n${passed} etapas ok${process.exitCode ? ' (com falhas)' : ''}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
