// Teste com as IAs de verdade (gasta um pouco da cota grátis): Gemini e Groq em tempo real, com ferramenta, e a troca
// automática de modelo. As chaves são lidas do server/.env e nunca aparecem na tela.
//   cd mobile; npx tsx scripts/llm-smoke.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import type { FunctionDeclaration } from '../src/brain/gemini';
import { converse, type Keys } from '../src/brain/llm';

function keysFromEnv(): Keys {
  const env = readFileSync(new URL('../../server/.env', import.meta.url), 'utf8');
  const get = (name: string) => new RegExp(`^${name}=(.*)$`, 'm').exec(env)?.[1].trim() ?? '';
  return { gemini: get('GEMINI_API_KEY'), groq: get('GROQ_API_KEY') };
}

const TOOLS: FunctionDeclaration[] = [
  {
    name: 'consultar_estoque',
    description: 'Diz quantas unidades de um produto há no estoque da loja.',
    parameters: { type: 'OBJECT', properties: { produto: { type: 'STRING', description: 'nome do produto' } }, required: ['produto'] },
  },
];

async function run(label: string, models: string[], keys: Keys) {
  const pieces: string[] = [];
  const calls: string[] = [];
  const started = Date.now();
  const r = await converse({
    keys,
    system: 'Você é um assistente. Responda em português, em uma frase.',
    history: [],
    user: [{ text: 'Quantos guarda-chuvas temos no estoque? Use a ferramenta.' }],
    tools: TOOLS,
    runTool: async (name, args) => {
      calls.push(`${name}(${JSON.stringify(args)})`);
      return 'Há 37 guarda-chuvas no estoque.';
    },
    models,
    onText: (t) => pieces.push(t),
  });
  assert.ok(calls.length >= 1, `${label}: usou a ferramenta`);
  assert.match(r.reply, /37/, `${label}: usou o resultado da ferramenta`);
  console.log(`ok   ${label}: ${r.model} em ${((Date.now() - started) / 1000).toFixed(1)} s, ${pieces.length} pedaços em tempo real, ferramenta ${calls[0]}`);
  console.log(`     "${r.reply.slice(0, 120)}"`);
}

(async () => {
  const keys = keysFromEnv();
  assert.ok(keys.gemini.length > 10 && (keys.groq ?? '').length > 10, 'chaves no server/.env');
  await run('Gemini', ['gemini-3.5-flash-lite'], keys);
  await run('Groq', ['groq:openai/gpt-oss-120b'], keys);
  await run('Troca de modelo (o primeiro não existe)', ['gemini-modelo-que-nao-existe', 'groq:openai/gpt-oss-20b'], keys);
  console.log('\ntudo certo');
})().catch((e) => {
  console.log(`FALHOU\n${e instanceof Error ? e.stack : e}`);
  process.exit(1);
});
