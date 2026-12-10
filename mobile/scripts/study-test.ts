// Teste do treino de idiomas no celular (src/brain/study.ts e phoneBrain.ts), em Node, sem IA.
//   cd mobile; npx tsx scripts/study-test.ts
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

import { DocStore, type Backend } from '../src/brain/docstore';
import { PhoneBrain } from '../src/brain/phoneBrain';
import { answerCard, buildSession, gradeAnswer, normAnswer, parseCards, type StudyCard } from '../src/brain/study';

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

const card = (id: string, extra: Partial<StudyCard> = {}): StudyCard => ({
  id, idioma: 'de', frente: `p ${id}`, verso: `Wort ${id}`, dica: '', caixa: 0, proxima: '2026-11-30', acertos: 0, erros: 0, nova: true,
  criada_em: '2026-11-28T10:00:00', ultima: null, ...extra,
});

async function main() {
  await step('correção tolerante igual à do PC', () => {
    assert.equal(normAnswer('Straße!'), 'strasse');
    assert.equal(gradeAnswer('Hund', 'der Hund'), 'certo');
    assert.equal(gradeAnswer('go', 'to go'), 'certo');
    assert.equal(gradeAnswer('Fahrad', 'das Fahrrad'), 'quase');
    assert.equal(gradeAnswer('Katze', 'der Hund'), 'errado');
    assert.equal(gradeAnswer('bicicleta', 'o carro / a bicicleta'), 'certo');
  });

  await step('sessão, caixas e sequência iguais às do PC', () => {
    const cards = Array.from({ length: 8 }, (_, i) => card(String(i)));
    const s = buildSession(cards, [], 'de', '2026-11-30');
    assert.equal(s.cartoes.length, 5);
    const ok = answerCard(cards[0], true, '2026-11-30', '2026-11-30T20:00:00');
    assert.deepEqual([ok.caixa, ok.proxima, ok.estreia, ok.nova], [1, '2026-12-01', '2026-11-30', false]);
    const bad = answerCard(cards[1], false, '2026-11-30', '2026-11-30T20:00:00');
    assert.deepEqual([bad.caixa, bad.proxima], [0, '2026-11-30']);
    const logs = [{ id: 'de|2026-11-29', idioma: 'de' as const, dia: '2026-11-29', revisados: 3, acertos: 2 }];
    const s2 = buildSession([ok, bad, ...cards.slice(2)], logs, 'de', '2026-11-30');
    assert.equal(s2.cartoes.filter((c) => c.nova).length, 3); // 2 novos já vistos hoje
    assert.ok(s2.cartoes.some((c) => c.id === bad.id) && !s2.cartoes.some((c) => c.id === ok.id));
    assert.equal(s2.sequencia, 1); // ontem estudou, hoje ainda não
    assert.equal(parseCards('Claro! ```json\n[{"frente":"gato","verso":"cat"}]```')[0].verso, 'cat');
  });

  await step('celular: anotar, treinar e registrar o dia', async () => {
    const brain = new PhoneBrain({ store: new DocStore(nodeBackend()), keys: async () => ({ gemini: '', groq: '' }), pc: null });
    const added = await brain.studyAdd('de', [{ frente: 'a bicicleta', verso: 'das Fahrrad' }, { frente: 'x', verso: 'DAS fahrrad' }]);
    assert.equal(added.length, 1); // não repete
    const s = await brain.studySession('de'); // sem chaves: não cria cartões da IA, segue com os que tem
    assert.deepEqual(s.cartoes.map((c) => c.verso), ['das Fahrrad']);
    const after = await brain.studyAnswer('de', added[0].id, true);
    assert.equal(after.caixa, 1);
    const s2 = await brain.studySession('de');
    assert.equal(s2.hoje.revisados, 1);
    assert.equal(s2.sequencia, 1);
    const tools = brain as unknown as { runTool: (n: string, a: Record<string, unknown>, c: unknown) => Promise<string> };
    const r = await tools.runTool('adicionar_cartoes', { idioma: 'en', itens: 'dog = cachorro; to run = correr' }, { tools: [], emit: () => undefined, external: false, userMessage: 'anota pra eu estudar' });
    assert.ok(r.startsWith('Anotei 2'), r);
  });

  await step('celular: check-in da noite', async () => {
    const brain = new PhoneBrain({ store: new DocStore(nodeBackend()), keys: async () => ({ gemini: '', groq: '' }), pc: null });
    assert.equal((await brain.checkinToday()).checkin, null);
    const c = await brain.saveCheckin(4, 'treino bom');
    assert.equal(c.humor, 4);
    assert.equal((await brain.checkinToday()).checkin?.nota, 'treino bom');
    await assert.rejects(brain.saveCheckin(7));
    const tools = brain as unknown as { runTool: (n: string, a: Record<string, unknown>, c: unknown) => Promise<string> };
    const r = await tools.runTool(
      'registrar_checkin',
      { humor: 2, nota: 'dormi mal', dia: '2026-11-20' },
      { tools: [], emit: () => undefined, external: false, userMessage: 'ontem foi ruim, dormi mal' },
    );
    assert.ok(r.includes('ruim (2/5)'), r);
  });

  console.log(`\n${passed} passaram${process.exitCode ? ' (com falhas)' : ''}`);
}

void main();
