// Teste de ida e volta da sincronização: um "celular" (o banco e o motor do app, no SQLite do Node) contra um
// servidor do A.RION de verdade (use o servidor de TESTE, nunca o principal).
//   cd mobile; npx tsx scripts/sync-test.ts http://127.0.0.1:8766 <token-do-servidor-de-teste>
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

import { DocStore, type Backend } from '../src/brain/docstore';
import { autoSyncDue, SyncEngine, type AiKeys } from '../src/brain/syncEngine';

const [url, token] = process.argv.slice(2);
if (!url || !token) {
  console.log('Uso: npx tsx scripts/sync-test.ts <url-do-servidor-de-teste> <token>');
  process.exit(2);
}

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

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url.replace(/\/+$/, '') + path, {
    ...init,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${path}: ${res.status} ${text}`);
  return JSON.parse(text) as T;
}

const tag = Math.random().toString(36).slice(2, 8);
const later = (min: number) => new Date(Date.now() + min * 60000).toISOString();

async function main() {
  // ---------- regra das 3h ----------
  const at = (s: string) => new Date(s);
  assert.equal(autoSyncDue(null, at('2026-11-21T10:00:00')), true);
  assert.equal(autoSyncDue('2026-11-21T03:30:00', at('2026-11-21T10:00:00')), false); // já sincronizou hoje depois das 3h
  assert.equal(autoSyncDue('2026-11-21T02:59:00', at('2026-11-21T10:00:00')), true); // a de ontem não conta
  assert.equal(autoSyncDue('2026-11-20T04:00:00', at('2026-11-21T02:00:00')), false); // antes das 3h vale a de ontem
  assert.equal(autoSyncDue('2026-11-19T23:00:00', at('2026-11-21T08:00:00')), true); // PC desligado ontem: continua devida
  console.log('ok   regra das 3h (pendente até dar certo)');

  const store = new DocStore(nodeBackend());
  let keys: AiKeys | null = null;
  const engine = new SyncEngine(store, { url, token }, {
    hasKeys: async () => keys !== null,
    saveKeys: async (k) => {
      keys = k;
    },
  });

  // ---------- celular → PC ----------
  const conv = `c-${tag}`;
  await store.put('conversation', { id: conv, title: `Teste de sincronização ${tag}`, pinned: true, project: null });
  await store.put('message', { id: `u-${tag}`, conversation_id: conv, role: 'user', text: `minha bicicleta é verde ${tag}`, created_at: new Date().toISOString(), meta: {} }, { parent: conv });
  await store.put('message', { id: `a-${tag}`, conversation_id: conv, role: 'assistant', text: 'Anotado!', created_at: new Date().toISOString(), meta: { model: 'gemini' } }, { parent: conv });
  await store.put('memory', { id: `mem-${tag}`, title: `Bicicleta ${tag}`, text: `O usuário tem uma bicicleta verde (${tag}).`, kind: 'fato', date: '2026-11-21' });
  await store.put('reminder', { id: `r-${tag}`, texto: `Calibrar pneu ${tag}`, quando: '2099-12-01T09:00' });
  const first = await engine.run();
  assert.equal(first.ok, true, first.erro ?? "");
  assert.ok(first.enviadas >= 5 && first.recebidas > 0, JSON.stringify(first));
  assert.ok(keys && (keys as AiKeys).gemini.length > 10, 'chaves copiadas do PC');
  assert.equal(await store.pendingCount(), 0);
  const convs = await api<{ id: string; titulo: string; fixada: boolean }[]>('/conversations?limit=200');
  const pcConv = convs.find((c) => c.id === conv);
  assert.ok(pcConv && pcConv.fixada, 'conversa do celular no PC, fixada');
  const pcMemories = await api<{ id: string; title: string; text: string }[]>('/memories/all');
  const pcMemory = pcMemories.find((m) => m.title === `Bicicleta ${tag}`);
  assert.ok(pcMemory, 'memória do celular no Obsidian do PC');
  const reminders = await api<{ id: string }[]>('/lembretes');
  assert.ok(reminders.some((r) => r.id === `r-${tag}`), 'lembrete do celular no PC');
  console.log(`ok   celular → PC (${first.enviadas} enviadas, ${first.recebidas} recebidas do histórico do PC; chaves copiadas)`);

  // reenviar não duplica
  await store.put('memory', { id: `mem-${tag}`, title: `Bicicleta ${tag}`, text: `O usuário tem uma bicicleta verde (${tag}).`, kind: 'fato', date: '2026-11-21' });
  await engine.run();
  await new Promise((r) => setTimeout(r, 1100)); // a edição no PC vem depois (o horário do arquivo tem resolução de segundos)
  assert.equal((await api<{ title: string }[]>('/memories/all')).filter((m) => m.title === `Bicicleta ${tag}`).length, 1);
  console.log('ok   reenviar não duplica');

  // ---------- PC → celular ----------
  const created = await api<{ id: string }>('/memories', {
    method: 'POST',
    body: JSON.stringify({ title: `Feito no PC ${tag}`, text: `Memória criada no PC para o teste ${tag}.`, kind: 'preferencia' }),
  });
  await api(`/memories/${encodeURIComponent(pcMemory!.id)}`, {
    method: 'PUT',
    body: JSON.stringify({ title: `Bicicleta ${tag}`, text: `O usuário tem uma bicicleta azul (${tag}).`, kind: 'fato' }),
  });
  await api(`/lembretes/r-${tag}/concluir`, { method: 'POST' });
  const second = await engine.run();
  assert.equal(second.ok, true, second.erro ?? "");
  const phoneMemories = await store.list('memory');
  assert.ok(phoneMemories.some((m) => m.title === `Feito no PC ${tag}`), 'memória do PC chegou ao celular');
  assert.equal((await store.get('memory', `mem-${tag}`))?.text, `O usuário tem uma bicicleta azul (${tag}).`, 'edição do PC chegou');
  assert.ok((await store.get('reminder', `r-${tag}`))?.concluido_em, 'lembrete concluído no PC chegou');
  console.log(`ok   PC → celular (${second.recebidas} recebidas)`);

  // ---------- vale a mais recente ----------
  await store.put('memory', { id: `mem-${tag}`, title: `Bicicleta ${tag}`, text: `O usuário tem uma bicicleta vermelha (${tag}).`, kind: 'fato', date: '2026-11-21' }, { at: later(5) });
  await engine.run();
  const fresh = (await api<{ title: string; text: string }[]>('/memories/all')).find((m) => m.title === `Bicicleta ${tag}`);
  assert.equal(fresh?.text, `O usuário tem uma bicicleta vermelha (${tag}).`);
  console.log('ok   a edição mais recente (do celular) venceu no PC');

  // ---------- apagar vale nos dois lados ----------
  await store.remove('conversation', conv, { at: later(6) });
  await engine.run();
  assert.ok(!(await api<{ id: string }[]>('/conversations?limit=200')).some((c) => c.id === conv), 'conversa apagada no PC');
  const pcCreated = (await api<{ id: string; title: string }[]>('/memories/all')).find((m) => m.title === `Feito no PC ${tag}`)!;
  await api(`/memories/${encodeURIComponent(pcCreated.id)}`, { method: 'DELETE' });
  await engine.run();
  assert.ok(!(await store.list('memory')).some((m) => m.title === `Feito no PC ${tag}`), 'memória apagada no PC sumiu do celular');
  console.log('ok   apagar vale nos dois lados');

  // limpeza no servidor de teste
  const mine = (await api<{ id: string; title: string }[]>('/memories/all')).find((m) => m.title === `Bicicleta ${tag}`);
  if (mine) await api(`/memories/${encodeURIComponent(mine.id)}`, { method: 'DELETE' });
  await api(`/lembretes/r-${tag}`, { method: 'DELETE' }).catch(() => undefined);
  await engine.run();
  console.log('\ntudo certo');
}

main().catch((e) => {
  console.log(`FALHOU\n${e instanceof Error ? e.stack : e}`);
  process.exit(1);
});
