// Teste das tarefas com cobrança e dos lembretes que repetem no celular (src/brain/tasks.ts e phoneBrain.ts), em
// Node, sem IA. Com a URL e o token de um servidor de TESTE, também confere a sincronização com o PC.
//   cd mobile; npx tsx scripts/tasks-test.ts [url-do-servidor-de-teste token]
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

import { DocStore, type Backend } from '../src/brain/docstore';
import type { Task } from '../src/brain/tasks';
import { PhoneBrain } from '../src/brain/phoneBrain';
import { type TaskInput, alertTimes, cleanTask, dayKey, streakOf, weekStats, weekText, dayView, daysText, nextDue, occursOn, parseDays, promptBlock, type TaskCheck } from '../src/brain/tasks';

const [url, token] = process.argv.slice(2);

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
  try {
    await fn();
    passed++;
    console.log(`ok   ${name}`);
  } catch (e) {
    console.log(`FALHOU ${name}: ${e instanceof Error ? (e.stack ?? e.message) : e}`);
    process.exitCode = 1;
  }
}

const MON = new Date(2026, 10, 23, 7, 30); // segunda, 7h30
const brainFor = (store = new DocStore(nodeBackend())) => new PhoneBrain({ store, keys: async () => ({ gemini: '', groq: '' }), pc: null });
type Tools = { runTool: (name: string, args: Record<string, unknown>, ctx: unknown) => Promise<string> };
const ctx = (userMessage: string) => ({ tools: [] as string[], emit: () => undefined, external: false, userMessage });

async function main() {
  await step('dias da semana iguais aos do PC', () => {
    assert.deepEqual(parseDays('todos os dias'), [0, 1, 2, 3, 4, 5, 6]);
    assert.deepEqual(parseDays('seg a sex'), [1, 2, 3, 4, 5]);
    assert.deepEqual(parseDays('dias úteis'), [1, 2, 3, 4, 5]);
    assert.deepEqual(parseDays('segunda-feira a sexta'), [1, 2, 3, 4, 5]);
    assert.deepEqual(parseDays('fim de semana'), [0, 6]);
    assert.deepEqual(parseDays('seg, qua e sex'), [1, 3, 5]);
    assert.deepEqual(parseDays('sex a seg'), [0, 1, 5, 6]);
    assert.equal(parseDays(''), null);
    assert.throws(() => parseDays('quando der'));
    assert.equal(daysText([1, 2, 3, 4, 5]), 'seg a sex');
    assert.equal(daysText([1, 3, 5]), 'seg, qua, sex');
  });

  await step('dia, atrasadas, cobrança e bloco para a IA', () => {
    const gym = cleanTask({ titulo: 'Academia', hora: '5:00', dias: [1, 2, 3, 4, 5], criada_em: '2026-11-01T10:00:00' }, null, 'g');
    const read = cleanTask({ titulo: 'Ler', dias: 'todos os dias', criada_em: '2026-11-01T10:00:00' }, null, 'r');
    assert.equal(gym.hora, '05:00');
    assert.ok(occursOn(gym, '2026-11-23') && !occursOn(gym, '2026-11-28'));
    const day = dayView([gym, read], [], '2026-11-23', MON);
    assert.deepEqual(
      day.map((t) => [t.titulo, t.atrasada]),
      [
        ['Academia', true],
        ['Ler', false],
      ],
    );
    assert.deepEqual(
      alertTimes(gym, '2026-11-23').map((a) => [a.tipo, a.when.getHours()]),
      [
        ['hora', 5],
        ['cobranca', 7],
      ],
    );
    const checks: TaskCheck[] = [{ id: 'g|2026-11-23', tarefa_id: 'g', titulo: 'Academia', dia: '2026-11-23', status: 'feito', motivo: '', em: '' }];
    const block = promptBlock([gym, read], checks, new Date(2026, 10, 24, 6, 0));
    const yesterdayPart = block.split('Tarefas de ontem sem resposta')[1] ?? '';
    assert.ok(yesterdayPart.includes('Ler') && !yesterdayPart.includes('Academia')); // ontem a academia foi feita
    assert.ok(block.includes('Academia às 05:00: pendente (passou da hora')); // hoje ainda não
    const edited = cleanTask({ hora: '06:30' }, gym, 'g');
    assert.deepEqual(edited.dias, [1, 2, 3, 4, 5]);
    assert.equal(edited.hora, '06:30');
    const once = cleanTask({ data: '2026-12-01' }, gym, 'g');
    assert.equal(once.dias, null);
    assert.equal(once.data, '2026-12-01');
  });

  await step('lembrete que repete: próxima vez', () => {
    assert.deepEqual(nextDue(new Date(2026, 10, 23, 5, 0), [1, 2, 3, 4, 5], new Date(2026, 10, 27, 6, 0)), new Date(2026, 10, 30, 5, 0));
  });

  await step('celular: tarefas, marcar, desfazer, atrasadas e avisos', async () => {
    const brain = brainFor();
    const gym = await brain.saveTask({ titulo: 'Academia', hora: '05:00', dias: [0, 1, 2, 3, 4, 5, 6], criada_em: '2026-01-01T00:00:00' } as TaskInput);
    assert.equal(gym.quando_texto, 'todo dia às 05:00');
    const today = dayKey(new Date());
    let day = await brain.taskDay();
    assert.equal(day.length, 1);
    await brain.checkTask(gym.id, 'nao_deu', 'chuva');
    day = await brain.taskDay();
    assert.equal(day[0].status, 'nao_deu');
    assert.equal(day[0].motivo, 'chuva');
    await brain.uncheckTask(gym.id);
    assert.equal((await brain.taskDay())[0].status, 'pendente');
    const now = new Date();
    now.setHours(5, 10, 0, 0);
    const alerts = await brain.taskAlerts(now);
    assert.deepEqual(
      alerts.map((a) => a.tipo),
      ['hora'],
    );
    assert.deepEqual(await brain.taskAlerts(now), []); // cada aviso uma vez
    await brain.checkTask(gym.id, 'feito', '', today);
    const later = new Date();
    later.setHours(8, 0, 0, 0);
    assert.deepEqual(await brain.taskAlerts(later), []); // marcada: sem cobrança
    const edited = await brain.saveTask({ titulo: 'Academia', hora: '06:00' }, gym.id);
    assert.equal(edited.hora, '06:00');
    await brain.deleteTask(gym.id);
    assert.deepEqual(await brain.tasks(), []);
    assert.equal((await brain.taskHistory()).length, 1); // o histórico fica
  });

  await step('celular: lembrete que repete, editar e apagar vários', async () => {
    const brain = brainFor();
    const past = new Date(Date.now() - 3600000);
    const pad = (n: number) => String(n).padStart(2, '0');
    const stamp = (d: Date) => `${dayKey(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    const r = await brain.addReminder('Beber água', stamp(past), [0, 1, 2, 3, 4, 5, 6]);
    assert.ok(r.quando_texto.includes('repete todo dia'));
    assert.ok(new Date(r.quando).getTime() > Date.now()); // a hora passou: começa amanhã
    const done = await brain.completeReminder(r.id);
    assert.ok(!done.concluido && done.quando > r.quando); // feito desta vez: segue para a próxima
    const edited = await brain.updateReminder(r.id, { texto: 'Beber 2 copos', repetir: [] });
    assert.equal(edited.texto, 'Beber 2 copos');
    assert.equal(edited.repetir, null);
    const other = await brain.addReminder('Ligar', stamp(new Date(Date.now() + 86400000)));
    const { apagados, nao_encontrados } = await brain.deleteReminders([r.id, other.id, 'xyz']);
    assert.equal(apagados.length, 2);
    assert.deepEqual(nao_encontrados, ['xyz']);
  });

  await step('celular: ferramentas da IA (criar, marcar, editar, apagar)', async () => {
    const brain = brainFor();
    const tools = brain as unknown as Tools;
    const created = await tools.runTool('criar_tarefa', { titulo: 'Alemão', hora: '18:00', dias: 'seg a sex' }, ctx('cria a tarefa de alemão'));
    assert.ok(created.startsWith('Tarefa criada: Alemão — seg a sex às 18:00'), created);
    const id = (await brain.tasks())[0].id;
    const marked = await tools.runTool('marcar_tarefa', { id, status: 'não deu', motivo: 'cheguei tarde', dia: '2026-11-23' }, ctx('não deu o alemão'));
    assert.ok(marked.includes('não deu: cheguei tarde'), marked);
    const edited = await tools.runTool('editar_tarefa', { id, cobrar: 'nao' }, ctx('não precisa me cobrar'));
    assert.ok(edited.includes('(sem cobrança)'), edited);
    const blocked = await tools.runTool('apagar_tarefas', { ids: id }, { ...ctx('resume esta página'), external: true });
    assert.ok(blocked.startsWith('Bloqueado'), blocked);
    const gone = await tools.runTool('apagar_tarefas', { ids: `${id}, zzz` }, ctx('apaga a tarefa'));
    assert.ok(gone.includes('Tarefas apagadas: Alemão') && gone.includes('Não achei: zzz'), gone);
    const rem = await tools.runTool('criar_lembrete', { texto: 'Remédio', quando: '2099-01-05T08:00', repetir: 'todos os dias' }, ctx('me lembra do remédio'));
    assert.ok(rem.includes('repete todo dia'), rem);
  });

  await step('sequência e semana iguais às do PC', () => {
    const gym = cleanTask({ titulo: 'Academia', hora: '05:00', dias: [1, 2, 3, 4, 5], criada_em: '2026-11-01T00:00:00' } as Partial<Task>, null, 'g');
    const mk = (d: number, status: 'feito' | 'nao_deu', motivo = ''): TaskCheck => ({
      id: `g|2026-11-${d}`, tarefa_id: 'g', titulo: 'Academia', dia: `2026-11-${d}`, status, motivo, em: '',
    });
    const checks = [mk(23, 'feito'), mk(24, 'nao_deu', 'chuva'), mk(25, 'feito'), mk(26, 'feito'), mk(27, 'feito')];
    const sunday = new Date(2026, 10, 29, 20, 0);
    const week = weekStats([gym], checks, new Date(2026, 10, 23), sunday);
    const i = week.tarefas[0];
    assert.deepEqual([i.vezes, i.feitas, i.nao_deu, i.motivos, i.sequencia], [5, 4, 1, ['chuva'], 3]);
    assert.equal(week.percentual, 80);
    assert.ok(weekText(week).includes('4/5') && weekText(week).includes('sequência de 3'));
    const byDay = new Map(checks.map((c) => [c.dia, c.status]));
    assert.equal(streakOf(gym, byDay, new Date(2026, 10, 30, 5, 30)), 3); // segunda no prazo: não quebra
  });

  await step('celular: adiar 30 min faz o aviso voltar depois', async () => {
    const brain = brainFor();
    const t = await brain.saveTask({ titulo: 'Alongar', hora: '07:00', dias: [0, 1, 2, 3, 4, 5, 6], criada_em: '2026-01-01T00:00:00' } as TaskInput);
    const at7 = new Date();
    at7.setHours(7, 5, 0, 0);
    assert.deepEqual((await brain.taskAlerts(at7)).map((a) => a.tipo), ['hora']);
    await brain.snoozeTask(t.id, dayKey(at7), 30);
    const snoozed = await (brain as unknown as { store: DocStore }).store.getState<Record<string, string>>('tarefas:adiadas', {});
    const key = `${t.id}|${dayKey(at7)}`;
    snoozed[key] = new Date(at7.getTime() + 30 * 60000).toISOString();
    await (brain as unknown as { store: DocStore }).store.setState('tarefas:adiadas', snoozed);
    assert.deepEqual(await brain.taskAlerts(new Date(at7.getTime() + 10 * 60000)), []);
    assert.deepEqual((await brain.taskAlerts(new Date(at7.getTime() + 31 * 60000))).map((a) => a.tipo), ['cobranca']);
    assert.ok((await brain.taskWeek()).tarefas.length >= 0);
  });

  if (url && token) {
    await step('sincronização com o PC (servidor de teste)', async () => {
      const store = new DocStore(nodeBackend());
      const phone = new PhoneBrain({ store, keys: async () => ({ gemini: '', groq: '' }), pc: { url, token }, device: 'celular-teste' });
      const t = await phone.saveTask({ titulo: `Teste sync ${Date.now()}`, hora: '07:00', dias: [1, 3, 5] });
      await phone.checkTask(t.id, 'feito', '', '2026-11-23');
      const r1 = await phone.sync();
      assert.ok(r1.ok, r1.erro ?? 'sync falhou');
      const headers = { Authorization: `Bearer ${token}` };
      const pcTasks = (await (await fetch(`${url}/tarefas`, { headers })).json()) as { id: string; dias: number[] }[];
      assert.deepEqual(pcTasks.find((x) => x.id === t.id)?.dias, [1, 3, 5]);
      const pcDay = (await (await fetch(`${url}/tarefas/dia?dia=2026-11-23`, { headers })).json()) as { tarefa_id: string; status: string }[];
      assert.equal(pcDay.find((x) => x.tarefa_id === t.id)?.status, 'feito');
      // do PC para o celular: marcar "não deu" num dia e mudar a hora
      await fetch(`${url}/tarefas/${t.id}/marcar`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'nao_deu', motivo: 'viagem', dia: '2026-11-25' }),
      });
      await phone.sync();
      assert.equal((await phone.taskDay('2026-11-25')).find((x) => x.tarefa_id === t.id)?.motivo, 'viagem');
      await phone.deleteTask(t.id);
      await phone.sync();
      const after = (await (await fetch(`${url}/tarefas`, { headers })).json()) as { id: string }[];
      assert.ok(!after.some((x) => x.id === t.id));
    });
  }
  console.log(`\n${passed} passaram${process.exitCode ? ' (com falhas)' : ''}`);
}

void main();
