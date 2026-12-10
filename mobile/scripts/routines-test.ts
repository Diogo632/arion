// Teste das rotinas no celular (src/brain/routines.ts e phoneBrain.ts), em Node, com a IA de verdade (chaves do
// server/.env, nunca impressas). Com a URL e o token de um servidor de TESTE, também confere a parceria com o PC.
//   cd mobile; npx tsx scripts/routines-test.ts [url-do-servidor-de-teste token]
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { DocStore, type Backend } from '../src/brain/docstore';
import { PhoneBrain } from '../src/brain/phoneBrain';
import { cleanAgenda, describeAgenda, lastSlot, nextSlot, slotKey, slotsOn } from '../src/brain/routines';

const [url, token] = process.argv.slice(2);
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

const MON = new Date(2026, 10, 23); // segunda
const SAT = new Date(2026, 10, 21); // sábado
const at = (d: Date, h: number, m: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m);

async function main() {
  await step('agenda igual à do PC', () => {
    const daily = cleanAgenda({ tipo: 'dias', hora: '16:00' });
    assert.equal(describeAgenda(daily), 'todo dia às 16:00');
    const weekdays = cleanAgenda({ tipo: 'dias', hora: '8:05', dias: [1, 2, 3, 4, 5] });
    assert.equal(describeAgenda(weekdays), 'de segunda a sexta às 08:05');
    assert.deepEqual(slotsOn(weekdays, SAT), []);
    const every = cleanAgenda({ tipo: 'intervalo', hora: '08:00', horas: 6 });
    assert.deepEqual(slotsOn(every, MON).map(slotKey), ['2026-11-23T08:00', '2026-11-23T14:00', '2026-11-23T20:00']);
    assert.equal(describeAgenda(every), 'todo dia, a cada 6 h a partir das 08:00');
    assert.equal(slotKey(lastSlot(every, at(MON, 15, 30))!), '2026-11-23T14:00');
    assert.equal(slotKey(nextSlot(weekdays, at(SAT, 10, 0))!), '2026-11-23T08:05');
    assert.throws(() => cleanAgenda({ hora: '25:00' }));
    assert.throws(() => cleanAgenda({ hora: '16:00', dias: [] }));
  });

  // celular sem PC: roda no lugar
  const alone = new PhoneBrain({ store: new DocStore(nodeBackend()), keys: async () => keys, pc: null });
  let routineId = '';
  await step('PC desligado: o celular roda no lugar, uma vez só', async () => {
    const now = new Date();
    const slotTime = new Date(now.getTime() - 20 * 60000); // passou há 20 min (o PC teve a vez dele)
    const hora = `${String(slotTime.getHours()).padStart(2, '0')}:${String(slotTime.getMinutes()).padStart(2, '0')}`;
    if (slotTime.getDate() !== now.getDate()) return console.log('     (perto da meia-noite: pulei)');
    const saved = await alone.saveRoutine({ nome: 'Conta', instrucoes: 'Responda só com o resultado de 21 vezes 2.', agenda: { tipo: 'dias', hora, dias: [0, 1, 2, 3, 4, 5, 6] }, projeto: null, ativa: true });
    routineId = saved.id;
    assert.equal(saved.agenda_texto, `todo dia às ${hora}`);
    const ran = await alone.runDueRoutines(now);
    assert.equal(ran.length, 1);
    assert.equal(ran[0].executor, 'celular');
    assert.equal(ran[0].status, 'ok');
    assert.match(ran[0].resultado, /42/);
    console.log(`     resultado: ${ran[0].resultado.slice(0, 80)}`);
    assert.equal((await alone.runDueRoutines(now)).length, 0); // o mesmo horário não roda de novo
    const view = (await alone.routines())[0];
    assert.equal(view.ultima?.id, ran[0].id);
    assert.equal((await alone.routineRunsToday()).length, 1);
    await assert.rejects(alone.saveRoutine({ nome: '', instrucoes: 'x', agenda: { tipo: 'dias', hora: '10:00', dias: [1] }, projeto: null, ativa: true }));
  });

  if (!url || !token) {
    console.log('(sem servidor de teste: pulei a parceria com o PC)');
  } else {
    await step('parceria com o PC: sincroniza, o PC roda e o celular fica sabendo', async () => {
      const store = new DocStore(nodeBackend());
      const phone = new PhoneBrain({ store, keys: async () => keys, pc: { url, token }, device: 'celular-teste' });
      const tag = Math.random().toString(36).slice(2, 6);
      const r = await phone.saveRoutine({ nome: `Teste ${tag}`, instrucoes: 'Responda só: rotina do PC funcionando.', agenda: { tipo: 'dias', hora: '03:00', dias: [0, 1, 2, 3, 4, 5, 6] }, projeto: null, ativa: true });
      const report = await phone.sync();
      assert.ok(report.ok, report.erro ?? '');
      const pcList = (await (await fetch(`${url}/rotinas`, { headers: { Authorization: `Bearer ${token}` } })).json()) as { id: string }[];
      assert.ok(pcList.some((x) => x.id === r.id), 'a rotina do celular devia estar no PC');
      // "Rodar agora" no celular com o PC ligado: quem roda é o PC
      await phone.runRoutineNow(r.id);
      let runs: Awaited<ReturnType<typeof phone.routineRunsSince>> = [];
      for (let i = 0; i < 60 && !runs.some((x) => x.rotina_id === r.id); i++) {
        await new Promise((res) => setTimeout(res, 1000));
        runs = await phone.routineRunsSince('2000-01-01T00:00:00');
      }
      const mine = runs.find((x) => x.rotina_id === r.id);
      assert.ok(mine, 'o resultado do PC devia chegar no celular');
      assert.equal(mine.executor, 'pc');
      console.log(`     o PC respondeu: ${mine.resultado.slice(0, 80)}`);
      // horário que passou sem ninguém rodar, com o PC ligado: o celular pede ao PC
      const missed = await phone.runDueRoutines(new Date(new Date().setHours(23, 59, 0, 0)));
      assert.equal(missed.length, 0, 'com o PC ligado, o celular não devia rodar sozinho');
      await phone.deleteRoutine(r.id);
      await phone.sync();
    });
  }
  if (routineId) await alone.deleteRoutine(routineId);
  console.log(`\n${passed} etapas ok${process.exitCode ? ' (com falhas)' : ''}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
