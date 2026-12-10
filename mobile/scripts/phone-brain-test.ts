// Teste de ponta a ponta do cérebro novo do celular (src/brain/phoneBrain.ts), em Node, com as IAs de verdade:
// o mesmo código que roda no celular, sobre o SQLite embutido do Node. Com a URL e o token de um servidor de TESTE,
// também sincroniza com ele (nunca use o servidor principal).
//   cd mobile; npx tsx scripts/phone-brain-test.ts [url-do-servidor-de-teste token]
// As chaves são lidas do server/.env e nunca são impressas.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { ApiError, INTERRUPTED, type StreamEvent } from '../src/api';
import { DocStore, type Backend } from '../src/brain/docstore';
import { PhoneBrain } from '../src/brain/phoneBrain';
import { blockedByGuard } from '../src/brain/prompts';

const [url, token] = process.argv.slice(2);
const env = readFileSync(join(__dirname, '..', '..', 'server', '.env'), 'utf-8');
const read = (name: string) => new RegExp(`^${name}=(.+)$`, 'm').exec(env)?.[1]?.trim() ?? '';
const keys = { gemini: read('GEMINI_API_KEY'), groq: read('GROQ_API_KEY') };
if (!keys.gemini) throw new Error('GEMINI_API_KEY não encontrada no server/.env');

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

const store = new DocStore(nodeBackend());
let saved: { gemini: string; groq: string } | null = null;
let fromSync = false; // na etapa da sincronização, o celular começa sem chaves e copia do PC
const brain = new PhoneBrain({
  store,
  keys: async () => (fromSync ? (saved ?? { gemini: '', groq: '' }) : keys),
  saveKeys: async (k) => {
    saved = k;
  },
  pc: url && token ? { url, token } : null,
  userName: 'Alex',
  device: 'celular-teste',
});

const secs = (t: number) => `${((Date.now() - t) / 1000).toFixed(1)}s`;
let passed = 0;
async function step(name: string, fn: () => Promise<void>) {
  const t = Date.now();
  try {
    await fn();
    passed++;
    console.log(`ok   ${name} (${secs(t)})`);
  } catch (e) {
    console.log(`FALHOU ${name} (${secs(t)}): ${e instanceof Error ? e.stack ?? e.message : e}`);
    process.exitCode = 1;
  }
}

async function say(message: string, conversationId?: string, extra: Record<string, unknown> = {}) {
  const events: StreamEvent[] = [];
  const r = await brain.chatStream({ message, conversationId, device: 'celular', ...extra }, (e) => events.push(e), new AbortController().signal);
  const deltas = events.filter((e) => e.type === 'delta').length;
  console.log(`     > ${message}\n     [${r.model} · ${r.style} · ${r.seconds}s · ${deltas} pedaços] ${r.reply.replace(/\s+/g, ' ').slice(0, 220)}`);
  return { r, events };
}

async function main() {
  let conv1 = '';
  let firstReply = '';

  await step('proteção contra instruções escondidas', async () => {
    assert.equal(blockedByGuard(false, 'qualquer coisa', 'memoria'), null);
    assert.ok(blockedByGuard(true, 'resume essa página', 'memoria'));
    assert.equal(blockedByGuard(true, 'guarda isso na memória', 'memoria'), null);
    assert.equal(blockedByGuard(true, 'me lembra amanhã', 'lembrete'), null);
  });

  await step('conversa em tempo real e salvar memória', async () => {
    const { r, events } = await say('Oi! Guarda isso: eu toco violão clássico há 12 anos e meu professor se chama Teodoro.');
    assert.equal(events[0].type, 'start');
    assert.equal(events[events.length - 1].type, 'done');
    assert.ok(events.some((e) => e.type === 'delta'));
    assert.ok(r.reply.length > 0 && r.user_message_id);
    conv1 = r.conversation_id;
    firstReply = r.message_id;
    const mems = await brain.listMemories();
    assert.ok(mems.length >= 1, 'devia ter salvo uma memória');
    console.log(`     memórias: ${mems.map((m) => m.title).join(' | ')}`);
  });

  await step('lembrar em outra conversa (busca híbrida)', async () => {
    const { r } = await say('Como se chama o meu professor de violão?');
    assert.match(r.reply, /Teodoro/i);
    assert.ok((r.memorias_usadas ?? []).some((m) => m.origem === 'memoria'), 'devia mostrar a memória consultada');
  });

  await step('lembrete com aviso', async () => {
    const { r } = await say('Me lembra de pagar a conta de luz amanhã às 9h');
    const list = await brain.listReminders();
    assert.ok(list.some((x) => /luz/i.test(x.texto)), `lembrete não criado: ${r.reply}`);
    console.log(`     lembretes: ${list.map((x) => `${x.texto} (${x.quando_texto})`).join(' | ')}`);
  });

  await step('clima', async () => {
    const { r } = await say('Vai chover amanhã em Porto Alegre?');
    assert.match(r.reply, /°|grau|chuva|chover/i);
  });

  await step('👍 aprende (estilo e sinais)', async () => {
    const before = await brain.stats();
    const fb = await brain.feedback(firstReply, 1);
    assert.equal(fb.aprendido, true);
    const after = await brain.stats();
    assert.equal(after.avaliacoes, before.avaliacoes + 1);
    assert.ok((after.exemplos_estilo ?? 0) > (before.exemplos_estilo ?? 0));
    await brain.signal(firstReply, 'copiou');
    assert.equal((await brain.stats()).sinais?.copiou, 1);
    assert.equal((await brain.feedback(firstReply, 1)).aprendido, false, 'o mesmo 👍 não pode contar duas vezes');
  });

  await step('agradecer conta como sinal', async () => {
    await say('Valeu!', conv1);
    assert.ok(((await brain.stats()).sinais?.agradeceu ?? 0) >= 1);
  });

  await step('refazer e editar trocam as mensagens', async () => {
    const before = await brain.messages(conv1);
    const last = before[before.length - 1];
    const { r } = await say('', undefined, { retryOf: last.id });
    const after = await brain.messages(conv1);
    assert.equal(after.length, before.length);
    assert.equal(after[after.length - 1].id, r.message_id);
    assert.ok(((await brain.stats()).sinais?.refez ?? 0) >= 1);
    const userMsg = after[after.length - 2];
    await say('Obrigado, ajudou muito!', undefined, { editOf: userMsg.id });
    const edited = await brain.messages(conv1);
    assert.equal(edited.length, before.length);
    assert.equal(edited[edited.length - 2].text, 'Obrigado, ajudou muito!');
  });

  await step('bloqueio por engano do filtro do Gemini vai para o Groq', async () => {
    // em 21/11/2026 o Gemini bloqueava este pedido inocente (PROHIBITED_CONTENT)
    const { r } = await say('Escreva um parágrafo curto sobre a história do violão.');
    assert.ok(!/Não consegui gerar/.test(r.reply), 'a resposta veio vazia');
    assert.ok(r.reply.length > 80);
  });

  await step('parar no meio guarda a resposta interrompida', async () => {
    const controller = new AbortController();
    let conv = '';
    const p = brain.chatStream(
      { message: 'Escreva um texto bem longo, com uns 10 parágrafos, sobre a história da bicicleta.' },
      (e) => {
        if (e.type === 'start') conv = e.conversation_id;
        if (e.type === 'delta') controller.abort();
      },
      controller.signal,
    );
    await assert.rejects(p, (e: unknown) => e instanceof ApiError && e.status === INTERRUPTED);
    const msgs = await brain.messages(conv);
    assert.equal(msgs[msgs.length - 1].interrupted, true);
    assert.ok(((await brain.stats()).sinais?.parou ?? 0) >= 1);
  });

  await step('projetos, fixar, renomear e exportar', async () => {
    await brain.saveProject('Música', { instrucoes: 'Responda sempre citando um compositor.' });
    await brain.organizeConversation(conv1, { fixada: true, projeto: 'Música' });
    let list = await brain.conversations();
    const c = list.find((x) => x.id === conv1);
    assert.ok(c?.fixada && c.projeto === 'Música');
    await brain.saveProject('Música', { novo_nome: 'Violão' });
    list = await brain.conversations();
    assert.equal(list.find((x) => x.id === conv1)?.projeto, 'Violão');
    assert.equal((await brain.projects())[0].conversas, 1);
    await brain.renameConversation(conv1, 'Aulas de violão');
    assert.equal((await brain.conversations()).find((x) => x.id === conv1)?.titulo, 'Aulas de violão');
    const exp = await brain.exportConversation(conv1);
    assert.match(exp.text, /# Aulas de violão/);
    assert.equal((await brain.searchConversations('Teodoro')).length >= 1, true);
  });

  await step('índice da busca e resumo do dia', async () => {
    await brain.indexInBackground();
    const idx = await brain.memoryIndex();
    console.log(`     índice: ${idx.trechos} trechos, ${idx.com_vetor} com vetor, fontes ${JSON.stringify(idx.fontes)}`);
    assert.ok(idx.trechos > 0);
    await brain.saveProfile({ cidade: 'Porto Alegre' });
    const b = await brain.briefing(true);
    console.log(`     resumo (${b.modelo}): ${b.texto.replace(/\s+/g, ' ').slice(0, 160)}`);
    assert.ok(b.texto.length > 20);
  });

  if (!url || !token) {
    console.log('(sem servidor de teste: pulei a sincronização)');
  } else {
    await step('sincronização nos dois sentidos com o PC de teste', async () => {
      fromSync = true;
      saved = null; // simula o celular sem chaves: a sincronização copia do PC
      const r = await brain.sync();
      assert.ok(r.ok, `sincronização falhou: ${r.erro}`);
      assert.ok(saved, 'devia ter copiado as chaves do PC');
      console.log(`     enviadas ${r.enviadas}, recebidas ${r.recebidas}, ignoradas ${r.ignoradas}`);
      const auth = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
      const base = url.replace(/\/+$/, '');
      const pcConvs = (await (await fetch(`${base}/conversations?limit=200`, { headers: auth })).json()) as { id: string }[];
      assert.ok(pcConvs.some((c) => c.id === conv1), 'a conversa do celular devia estar no PC');
      const pcMems = (await (await fetch(`${base}/memories/all`, { headers: auth })).json()) as { title: string; text: string }[];
      assert.ok(pcMems.some((m) => /Teodoro/.test(m.text)), 'a memória do celular devia estar no PC');
      // memória nova no PC chega no celular
      const tag = Math.random().toString(36).slice(2, 7);
      const created = await fetch(`${base}/memories`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ title: `Placa do carro ${tag}`, text: `A placa do carro do usuário é XYZ-${tag}.`, kind: 'fato' }),
      });
      assert.ok(created.ok);
      const again = await brain.sync();
      assert.ok(again.ok, again.erro ?? '');
      assert.ok((await brain.listMemories()).some((m) => m.text.includes(`XYZ-${tag}`)), 'a memória do PC devia chegar no celular');
      assert.equal((await brain.syncStatus()).pending.mensagens, 0);
    });
  }

  console.log(`\n${passed} etapas ok${process.exitCode ? ' (com falhas)' : ''}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
