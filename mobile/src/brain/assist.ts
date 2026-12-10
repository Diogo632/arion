// Partes pequenas do agente, iguais às do servidor do PC: clima (Open-Meteo), datas dos lembretes, personalidade
// (tom e tamanho) e a escolha de modelo para perguntas simples.
import { plain } from './util';

// ---------------- perguntas simples (vão primeiro para os modelos rápidos) ----------------
const HEAVY =
  /\b(pesquis\w*|procur\w*|busc\w*|noticia\w*|compar\w*|analis\w*|explic\w*|resum\w*|planej\w*|escrev\w*|redij\w*|redacao|traduz\w*|codigo\w*|program\w*|script|erro\w*|bug\w*|python|sql|javascript|calcul\w*|lista\w*|passo a passo|crie|cria|criar|monte|montar|relatorio\w*|historia\w*|detalh\w*|por que|porque|como funciona|ensin\w*|estrateg\w*|dica\w*|sugest\w*|ideia\w*|receita\w*|previsao|cotacao|preco\w*|site|link|pagina|https?|lembr\w*|agend\w*|agenda\w*|horari\w*|rotina\w*|tarefa\w*|apag\w*|exclu\w*|remov\w*|cancel\w*|edit\w*|alter\w*|mud\w*|troc\w*|marc\w*|fiz|feito|conclu\w*|\d{1,2} ?h\d{0,2}|\d{1,2}:\d{2}|(?:as|ate|das) \d{1,2})\b/;

export function isSimple(message: string, hasFiles: boolean): boolean {
  const text = message.trim();
  if (hasFiles || !text || text.length > 120 || text.split(/\s+/).length > 14) return false;
  return !HEAVY.test(plain(text));
}

// ---------------- personalidade ----------------
export type Profile = { como_chamar: string; tom: string; tamanho: string; cidade: string; instrucoes: string };
export const DEFAULT_PROFILE: Profile = { como_chamar: '', tom: 'amigavel', tamanho: 'auto', cidade: '', instrucoes: '' };
export const TONES: Record<string, string> = {
  amigavel:
    'Fale com naturalidade, simpatia e leveza, sem enrolar. Seja paciente: mesmo quando o usuário repete algo, testa você ou só chama seu nome, responda com gentileza, nunca de forma ríspida ou irônica.',
  direto: 'Seja direto e objetivo: vá ao ponto, sem rodeios nem floreios, mas sempre educado e paciente.',
  divertido: 'Seja descontraído e bem-humorado, com leveza e uma piada de vez em quando, sem perder a utilidade nem ser inconveniente.',
  formal: 'Use um tom profissional e cordial, com linguagem cuidada, sem gírias.',
};
export const SIZES: Record<string, string> = {
  curta: 'Respostas curtas: no máximo 2 ou 3 frases, a não ser que o usuário peça detalhes.',
  media: 'Respostas de tamanho médio: completas, mas sem se estender.',
  longa: 'Respostas detalhadas e completas, com exemplos quando ajudar.',
};

export function cleanProfile(p: Partial<Profile> | null | undefined): Profile {
  const out = { ...DEFAULT_PROFILE };
  for (const k of Object.keys(DEFAULT_PROFILE) as (keyof Profile)[]) {
    const v = p?.[k];
    if (typeof v === 'string') out[k] = v.trim().slice(0, 2000);
  }
  if (!TONES[out.tom]) out.tom = 'amigavel';
  if (!SIZES[out.tamanho] && out.tamanho !== 'auto') out.tamanho = 'auto';
  return out;
}

// ---------------- datas dos lembretes ----------------
const WEEKDAYS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
const pad = (n: number) => String(n).padStart(2, '0');

export function localStamp(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Aceita "2026-11-21T15:00", "2026-11-21 15:00", "21/11/2026 15:00", "21/11 15:00" ou só a data (vira 9h). */
export function parseWhen(value: string, now: Date = new Date()): Date {
  const t = value.trim().replace(/h/g, ':').replace(/:$/, '').replace(/\s+/g, ' ');
  let m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{1,2}):(\d{2})(?::\d{2})?)?$/.exec(t);
  if (m) return new Date(+m[1], +m[2] - 1, +m[3], m[4] ? +m[4] : 9, m[5] ? +m[5] : 0);
  m = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))? (\d{1,2}):(\d{2})$/.exec(t);
  if (m) return new Date(m[3] ? +m[3] : now.getFullYear(), +m[2] - 1, +m[1], +m[4], +m[5]);
  throw new Error(`Data/hora inválida: '${value}'. Use o formato AAAA-MM-DDTHH:MM.`);
}

export function describeWhen(when: Date, now: Date = new Date()): string {
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diff = Math.round((day(when) - day(now)) / 86400000);
  const label =
    diff === 0
      ? 'hoje'
      : diff === 1
        ? 'amanhã'
        : diff === -1
          ? 'ontem'
          : diff > 1 && diff < 7
            ? `${WEEKDAYS[when.getDay()]} (${pad(when.getDate())}/${pad(when.getMonth() + 1)})`
            : `${pad(when.getDate())}/${pad(when.getMonth() + 1)}/${when.getFullYear()}`;
  return `${label} às ${pad(when.getHours())}:${pad(when.getMinutes())}`;
}

// ---------------- clima (Open-Meteo, grátis, sem chave) ----------------
const WMO: Record<number, string> = {
  0: 'céu limpo',
  1: 'predominantemente limpo',
  2: 'parcialmente nublado',
  3: 'nublado',
  45: 'neblina',
  48: 'neblina com geada',
  51: 'garoa fraca',
  53: 'garoa',
  55: 'garoa forte',
  56: 'garoa congelante',
  57: 'garoa congelante forte',
  61: 'chuva fraca',
  63: 'chuva',
  65: 'chuva forte',
  66: 'chuva congelante',
  67: 'chuva congelante forte',
  71: 'neve fraca',
  73: 'neve',
  75: 'neve forte',
  77: 'grãos de neve',
  80: 'pancadas de chuva fracas',
  81: 'pancadas de chuva',
  82: 'pancadas de chuva fortes',
  85: 'pancadas de neve',
  86: 'pancadas de neve fortes',
  95: 'trovoadas',
  96: 'trovoadas com granizo',
  99: 'trovoadas com granizo forte',
};
const DAY_NAMES = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
const weatherCache = new Map<string, { at: number; text: string }>();

type Place = { name: string; admin1?: string; country?: string; country_code?: string; latitude: number; longitude: number };

export async function forecast(city: string, days = 2, fetchImpl: typeof fetch = fetch): Promise<string> {
  days = Math.max(1, Math.min(7, Math.round(days) || 2));
  const key = `${city.trim().toLowerCase()}|${days}`;
  const cached = weatherCache.get(key);
  if (cached && Date.now() - cached.at < 900000) return cached.text;
  const name = city.split(',')[0].trim();
  const geo = await fetchImpl(
    `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=5&language=pt&format=json`,
  );
  const results = ((await geo.json())?.results ?? []) as Place[];
  if (!results.length) throw new Error(`Não encontrei a cidade '${city}'.`);
  const hint = city.toLowerCase();
  const p =
    (city.includes(',') && results.find((r) => [r.admin1, r.country].some((v) => v && hint.includes(v.toLowerCase())))) ||
    results.find((r) => r.country_code === 'BR') ||
    results[0];
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${p.latitude}&longitude=${p.longitude}` +
    '&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m' +
    '&daily=weather_code,temperature_2m_min,temperature_2m_max,precipitation_probability_max,precipitation_sum' +
    `&timezone=auto&forecast_days=${days}`;
  const data = await (await fetchImpl(url)).json();
  const where = [p.name, p.admin1, p.country].filter(Boolean).join(', ');
  const cur = data.current ?? {};
  const lines = [
    `${where} — agora: ${cur.temperature_2m} °C (sensação ${cur.apparent_temperature} °C), ${WMO[cur.weather_code] ?? 'tempo indefinido'}, umidade ${cur.relative_humidity_2m}%, vento ${cur.wind_speed_10m} km/h.`,
  ];
  const daily = data.daily ?? {};
  (daily.time ?? []).forEach((day: string, i: number) => {
    const label = i === 0 ? 'Hoje' : i === 1 ? 'Amanhã' : DAY_NAMES[new Date(`${day}T12:00:00`).getDay()];
    lines.push(
      `${label} (${day.slice(8, 10)}/${day.slice(5, 7)}): ${WMO[daily.weather_code[i]] ?? 'tempo indefinido'}, mín ${daily.temperature_2m_min[i]} °C, máx ${daily.temperature_2m_max[i]} °C, chance de chuva ${daily.precipitation_probability_max[i]}% (${daily.precipitation_sum[i]} mm).`,
    );
  });
  const text = lines.join('\n');
  weatherCache.set(key, { at: Date.now(), text });
  return text;
}
