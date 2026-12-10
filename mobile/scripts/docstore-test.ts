// Testes do banco do celular (src/brain/docstore.ts) com o SQLite embutido do Node, o mesmo SQL do celular.
//   cd mobile; npx tsx scripts/docstore-test.ts
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

import { DocStore, newer, type Backend } from '../src/brain/docstore';

function nodeBackend(): Backend {
  const db = new DatabaseSync(':memory:');
  return {
    exec: async (sql) => {
      db.exec(sql);
    },
    run: async (sql, params = []) => {
      const r = db.prepare(sql).run(...(params as never[]));
      return { changes: Number(r.changes) };
    },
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

const tests: [string, () => Promise<void>][] = [];
const test = (name: string, fn: () => Promise<void>) => tests.push([name, fn]);

test('grava, lê, lista por pai e conta', async () => {
  const s = new DocStore(nodeBackend());
  await s.put('conversation', { id: 'c1', title: 'Viagem' });
  await s.put('message', { id: 'm1', role: 'user', text: 'oi' }, { parent: 'c1' });
  await s.put('message', { id: 'm2', role: 'assistant', text: 'olá' }, { parent: 'c1' });
  await s.put('message', { id: 'm3', role: 'user', text: 'outra' }, { parent: 'c2' });
  assert.equal((await s.get('conversation', 'c1'))?.title, 'Viagem');
  assert.deepEqual((await s.list('message', 'c1')).map((m) => m.id), ['m1', 'm2']);
  assert.equal(await s.count('message'), 3);
  await s.put('conversation', { id: 'c1', title: 'Viagem a Gramado' }); // atualiza, não duplica
  assert.equal(await s.count('conversation'), 1);
});

test('toda alteração fica pendente até o PC confirmar; só a última de cada item', async () => {
  const s = new DocStore(nodeBackend());
  await s.put('memory', { id: 'x', text: 'café' });
  await s.put('memory', { id: 'x', text: 'café sem açúcar' });
  let pending = await s.pendingChanges();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].data?.text, 'café sem açúcar');
  await s.markSynced(pending);
  assert.equal(await s.pendingCount(), 0);
  // mudou de novo depois de mandar: volta a ficar pendente
  await s.put('memory', { id: 'x', text: 'chá' });
  pending = await s.pendingChanges();
  assert.equal(pending.length, 1);
  await s.markSynced([{ seq: pending[0].seq - 1 }]); // confirmação de uma versão velha não conta
  assert.equal(await s.pendingCount(), 1);
});

test('apagar anota a exclusão; apagar a conversa leva as mensagens', async () => {
  const s = new DocStore(nodeBackend());
  await s.put('conversation', { id: 'c1', title: 'x' });
  await s.put('message', { id: 'm1', text: 'oi' }, { parent: 'c1' });
  await s.remove('conversation', 'c1');
  assert.equal(await s.get('conversation', 'c1'), null);
  assert.equal(await s.count('message'), 0);
  const pending = await s.pendingChanges();
  const conv = pending.find((c) => c.entity === 'conversation');
  assert.equal(conv?.op, 'delete');
  assert.equal(conv?.data, null);
});

test('alteração do PC: vale a mais recente e não volta para o PC', async () => {
  const s = new DocStore(nodeBackend());
  const old = '2026-11-21T10:00:00.000+00:00';
  const later = '2026-11-21T10:05:00.000Z';
  assert.equal(await s.applyRemote({ entity: 'memory', id: 'a', op: 'upsert', at: old, data: { id: 'a', text: 'do PC' } }), true);
  assert.equal((await s.get('memory', 'a'))?.text, 'do PC');
  assert.equal(await s.pendingCount(), 0); // veio do PC: não é reenviada
  await s.put('memory', { id: 'a', text: 'editada no celular' }, { at: later });
  // o PC manda uma versão mais antiga que a do celular: ignorada
  assert.equal(await s.applyRemote({ entity: 'memory', id: 'a', op: 'upsert', at: old, data: { id: 'a', text: 'velha' } }), false);
  assert.equal((await s.get('memory', 'a'))?.text, 'editada no celular');
  // exclusão mais nova no PC vence
  assert.equal(await s.applyRemote({ entity: 'memory', id: 'a', op: 'delete', at: '2026-11-21T11:00:00.000+00:00' }), true);
  assert.equal(await s.get('memory', 'a'), null);
  assert.equal(await s.pendingCount(), 0);
});

test('mensagem do PC entra na conversa certa', async () => {
  const s = new DocStore(nodeBackend());
  await s.applyRemote({ entity: 'message', id: 'm9', op: 'upsert', at: '2026-11-21T10:00:00Z', parent: 'c7', data: { id: 'm9', text: 'do PC' } });
  assert.deepEqual((await s.list('message', 'c7')).map((m) => m.id), ['m9']);
});

test('estado e vetores', async () => {
  const s = new DocStore(nodeBackend());
  assert.deepEqual(await s.getState('cursor', { seq: 0 }), { seq: 0 });
  await s.setState('cursor', { seq: 42 });
  assert.deepEqual(await s.getState('cursor', { seq: 0 }), { seq: 42 });
  await s.putVector('h1', [0.5, -1.25, 3]);
  await s.putVector('h2', [1, 2]);
  assert.deepEqual(Array.from((await s.getVector('h1')) ?? []), [0.5, -1.25, 3]);
  assert.equal(await s.deleteVectors(new Set(['h1'])), 1);
  assert.equal(await s.getVector('h2'), null);
});

test('comparação de datas entre formatos do PC e do celular', async () => {
  assert.equal(newer('2026-11-21T10:00:00.001Z', '2026-11-21T10:00:00.000+00:00'), true);
  assert.equal(newer('2026-11-21T07:00:00.000-03:00', '2026-11-21T10:00:00.000Z'), false);
});

(async () => {
  let failed = 0;
  for (const [name, fn] of tests) {
    try {
      await fn();
      console.log(`ok   ${name}`);
    } catch (e) {
      failed++;
      console.log(`FALHOU ${name}\n${e instanceof Error ? e.stack : e}`);
    }
  }
  console.log(`\n${tests.length - failed} de ${tests.length} passaram`);
  process.exit(failed ? 1 : 0);
})();
