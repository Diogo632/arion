// Ferramentas calcular e cotacao no celular (iguais a server/airon/calc.py e quotes.py).
// No teste de 28/11/2026 o Flash-Lite errou contas ao pular o raciocínio e chutou o dólar com uma faixa atribuída
// ao Banco Central. Aqui a conta é feita de verdade e a cotação vem de APIs públicas com fonte e horário.

export class CalcError extends Error {}

// sem lookbehind (o motor de JavaScript do celular pode não ter): o caractere de antes vai no grupo 1
const BR_NUMBER = /(^|[^\w.])(\d{1,3}(?:\.\d{3})+(?:,\d+)?|\d+,\d+)(?!\w)/g;

function normalize(expr: string): string {
  let s = expr.trim().replace(/=+$/, '').trim();
  s = s.replace(/[×·]/g, '*').replace(/÷/g, '/').replace(/−/g, '-').replace(/\^/g, '**');
  s = s.replace(/(\d)\s*[xX]\s*(?=[\d(])/g, '$1*');
  s = s.replace(BR_NUMBER, (_m, pre: string, num: string) => pre + num.replace(/\./g, '').replace(',', '.'));
  s = s.replace(/(\d+(?:\.\d+)?)\s*%/g, '($1/100)');
  return s;
}

type Tok = { t: 'num'; v: number } | { t: 'op'; v: string } | { t: 'id'; v: string };

function tokenize(s: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) {
      i++;
    } else if (/[\d.]/.test(c)) {
      const m = /^\d*\.?\d+(?:e[+-]?\d+)?|^\d+\.?/i.exec(s.slice(i));
      if (!m) throw new CalcError('número inválido');
      out.push({ t: 'num', v: Number(m[0]) });
      i += m[0].length;
    } else if (/[a-z_]/i.test(c)) {
      const m = /^[a-z_]+/i.exec(s.slice(i)) as RegExpExecArray;
      out.push({ t: 'id', v: m[0].toLowerCase() });
      i += m[0].length;
    } else if (s.startsWith('**', i) || s.startsWith('//', i)) {
      out.push({ t: 'op', v: s.slice(i, i + 2) });
      i += 2;
    } else if ('+-*/%(),'.includes(c)) {
      out.push({ t: 'op', v: c });
      i++;
    } else {
      throw new CalcError(`símbolo não aceito: ${c}`);
    }
  }
  return out;
}

const FUNCS: Record<string, (...xs: number[]) => number> = {
  round: (x, p = 0) => Math.round(x * 10 ** p + Number.EPSILON * Math.sign(x)) / 10 ** p,
  arredondar: (x, p = 0) => Math.round(x * 10 ** p + Number.EPSILON * Math.sign(x)) / 10 ** p,
  abs: (x) => Math.abs(x),
  sqrt: (x) => Math.sqrt(x),
  raiz: (x) => Math.sqrt(x),
  min: (...xs) => Math.min(...xs),
  max: (...xs) => Math.max(...xs),
};

function parse(tokens: Tok[]): number {
  let pos = 0;
  const peek = () => tokens[pos];
  const isOp = (v: string) => peek()?.t === 'op' && peek().v === v;
  const expect = (v: string) => {
    if (!isOp(v)) throw new CalcError('conta incompleta');
    pos++;
  };
  const expr = (): number => {
    let v = term();
    while (isOp('+') || isOp('-')) v = tokens[pos++].v === '+' ? v + term() : v - term();
    return v;
  };
  const term = (): number => {
    let v = unary();
    while (isOp('*') || isOp('/') || isOp('//') || isOp('%')) {
      const op = tokens[pos++].v;
      const r = unary();
      if ((op === '/' || op === '//' || op === '%') && r === 0) throw new CalcError('divisão por zero');
      v = op === '*' ? v * r : op === '/' ? v / r : op === '//' ? Math.floor(v / r) : v % r;
    }
    return v;
  };
  const unary = (): number => {
    if (isOp('-')) return pos++, -unary();
    if (isOp('+')) return pos++, unary();
    return power();
  };
  const power = (): number => {
    const base = primary();
    if (isOp('**')) {
      pos++;
      const exp = unary();
      if (Math.abs(exp) > 1000) throw new CalcError('expoente grande demais');
      return base ** exp;
    }
    return base;
  };
  const primary = (): number => {
    const tok = peek();
    if (!tok) throw new CalcError('conta incompleta');
    if (tok.t === 'num') return pos++, tok.v;
    if (tok.t === 'op' && tok.v === '(') {
      pos++;
      const v = expr();
      expect(')');
      return v;
    }
    if (tok.t === 'id' && FUNCS[tok.v]) {
      pos++;
      expect('(');
      const args = [expr()];
      while (isOp(',')) {
        pos++;
        args.push(expr());
      }
      expect(')');
      return FUNCS[tok.v](...args);
    }
    throw new CalcError('só aceito números, + - * / ** %, parênteses e round/abs/sqrt/min/max');
  };
  const v = expr();
  if (pos < tokens.length) throw new CalcError('não entendi a conta');
  return v;
}

export function evaluate(expr: string): number {
  if (expr.length > 500) throw new CalcError('conta longa demais');
  const v = parse(tokenize(normalize(expr)));
  if (!Number.isFinite(v)) throw new CalcError('resultado inválido');
  return Math.round(v * 1e10) / 1e10; // tira o ruído do ponto flutuante (0,1 + 0,2 = 0,3)
}

export function formatBr(v: number): string {
  const [whole, frac] = Math.abs(v).toFixed(10).replace(/0+$/, '').replace(/\.$/, '').split('.');
  return (v < 0 ? '-' : '') + whole.replace(/\B(?=(\d{3})+(?!\d))/g, '.') + (frac ? ',' + frac : '');
}

export function calculate(expressions: string): string {
  const items = (expressions || '')
    .split(/[;\n]+/)
    .map((e) => e.trim())
    .filter(Boolean)
    .slice(0, 20);
  if (!items.length) return 'Nenhuma conta informada.';
  return items
    .map((item) => {
      try {
        return `${item} = ${formatBr(evaluate(item))}`;
      } catch (e) {
        return `${item} → erro: ${e instanceof CalcError ? e.message : 'não entendi a conta'}`;
      }
    })
    .join('\n');
}

// ---------------- cotação ----------------
const AWESOME = 'https://economia.awesomeapi.com.br/json';
const PTAX =
  'https://olinda.bcb.gov.br/olinda/servico/PTAX/versao/v1/odata/CotacaoMoedaPeriodo(moeda=@moeda,dataInicial=@dataInicial,dataFinalCotacao=@dataFinalCotacao)';
const ALIASES: Record<string, string> = {
  DOLAR: 'USD', DÓLAR: 'USD', DOLLAR: 'USD', EURO: 'EUR', LIBRA: 'GBP', IENE: 'JPY', PESO: 'ARS', BITCOIN: 'BTC', FRANCO: 'CHF',
};
const PTAX_CODES = new Set(['USD', 'EUR', 'GBP', 'JPY', 'CHF', 'CAD', 'AUD', 'DKK', 'NOK', 'SEK']);
const cache = new Map<string, { at: number; text: string }>();

const pad = (n: number) => String(n).padStart(2, '0');
const dayMonth = (d: Date) => `${pad(d.getDate())}/${pad(d.getMonth() + 1)}`;
const stamp = (d: Date) => `${dayMonth(d)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
const mdY = (d: Date) => `${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${d.getFullYear()}`;

export function money(v: number, places?: number): string {
  const p = places ?? (v >= 100 ? 2 : 4);
  const [whole, frac] = v.toFixed(p).split('.');
  return `R$ ${whole.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${frac}`;
}

export function currencyCodes(text: string): string[] {
  const out: string[] = [];
  for (const raw of (text || 'USD').split(/[,;/ ]+/)) {
    const word = raw.trim().toUpperCase();
    if (!word) continue;
    const code = (ALIASES[word] ?? word).split('-')[0].slice(0, 4);
    if (/^[A-Z]{3,4}$/.test(code) && !out.includes(code)) out.push(code);
  }
  return out.slice(0, 4).length ? out.slice(0, 4) : ['USD'];
}

type Daily = { name?: string; bid: string; ask?: string; high?: string; low?: string; pctChange?: string; timestamp: string };
type PtaxRow = { cotacaoCompra: number; cotacaoVenda: number; dataHoraCotacao: string; tipoBoletim: string };
const ptaxDate = (s: string) => new Date(s.slice(0, 19).replace(' ', 'T'));

async function awesome(code: string, fetchImpl: typeof fetch): Promise<string[]> {
  const res = await fetchImpl(`${AWESOME}/daily/${code}-BRL/6`);
  if (res.status === 404) return [`${code}: moeda não encontrada na AwesomeAPI.`];
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const days = (await res.json()) as Daily[];
  if (!days.length) return [];
  const last = days[0];
  const pct = `${Number(last.pctChange ?? 0) >= 0 ? '+' : ''}${Number(last.pctChange ?? 0).toFixed(2)}%`.replace('.', ',');
  const lines = [
    `${last.name || code}: mercado (AwesomeAPI), última atualização ${stamp(new Date(Number(last.timestamp) * 1000))} (horário de Brasília): ` +
      `compra ${money(Number(last.bid))}, venda ${money(Number(last.ask))}; máxima do dia ${money(Number(last.high))}, ` +
      `mínima ${money(Number(last.low))}, variação ${pct}.`,
  ];
  const closes = days.slice(1).map((d) => `${dayMonth(new Date(Number(d.timestamp) * 1000))}: ${money(Number(d.bid))}`);
  if (closes.length) lines.push(`Últimos valores diários (compra, AwesomeAPI): ${closes.join('; ')}.`);
  return lines;
}

async function ptax(code: string, today: Date, fetchImpl: typeof fetch): Promise<string[]> {
  const start = new Date(today.getTime() - 7 * 86400000);
  const q = `?@moeda='${code}'&@dataInicial='${mdY(start)}'&@dataFinalCotacao='${mdY(today)}'&$format=json`;
  const res = await fetchImpl(PTAX + encodeURI(q));
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const rows = ((await res.json()) as { value?: PtaxRow[] }).value ?? [];
  const closes = rows.filter((x) => x.tipoBoletim === 'Fechamento');
  const lines: string[] = [];
  const when = (x: PtaxRow) => {
    const d = ptaxDate(x.dataHoraCotacao);
    return `${dayMonth(d)}/${d.getFullYear()} às ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };
  if (closes.length) {
    const last = closes[closes.length - 1];
    lines.push(
      `PTAX ${code} oficial do Banco Central (fechamento de ${when(last)}): compra ${money(last.cotacaoCompra)}, venda ${money(last.cotacaoVenda)}.`,
    );
    const older = closes.slice(-6, -1).map((x) => `${dayMonth(ptaxDate(x.dataHoraCotacao))}: ${money(x.cotacaoVenda)}`);
    if (older.length) lines.push(`PTAX ${code} venda nos dias anteriores: ${older.join('; ')}.`);
  }
  const latest = rows[rows.length - 1];
  if (latest && latest.tipoBoletim !== 'Fechamento') {
    lines.push(`Boletim PTAX mais recente (${latest.tipoBoletim.toLowerCase()}, ${when(latest)}): venda ${money(latest.cotacaoVenda)}.`);
  }
  return lines;
}

export async function quote(moedas = 'USD', fetchImpl: typeof fetch = fetch, now = new Date()): Promise<string> {
  const parts: string[] = [];
  for (const code of currencyCodes(moedas)) {
    const hit = cache.get(code);
    if (hit && Date.now() - hit.at < 60000) {
      parts.push(hit.text);
      continue;
    }
    const lines: string[] = [];
    try {
      lines.push(...(await awesome(code, fetchImpl)));
    } catch {
      lines.push(`${code}: AwesomeAPI fora do ar agora.`);
    }
    if (PTAX_CODES.has(code)) {
      try {
        lines.push(...(await ptax(code, now, fetchImpl)));
      } catch {
        lines.push(`PTAX ${code}: Banco Central fora do ar agora.`);
      }
    }
    const text = lines.join('\n');
    cache.set(code, { at: Date.now(), text });
    parts.push(text);
  }
  return (
    `Consultado em ${stamp(now)}.\n${parts.join('\n\n')}\n\nResponda com o valor exato, a fonte e a data/hora acima (sem faixa de valores). ` +
    'Fim de semana e feriado não têm cotação nova: o último valor é o do último dia útil.'
  );
}
