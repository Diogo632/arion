// Falar por cima: enquanto o A.RION fala, o microfone continua ligado. Sem fone de ouvido, um pouco da voz
// dele pode voltar pelo microfone (eco). Aqui se decide, pelo texto transcrito, se quem falou foi você.
const STOPWORDS = new Set(
  'que para com uma uns umas por mais mas como isso essa esse esta este aqui ali voce voces nao sim tem ter ser sao era foi pelo pela dos das nos nas aos sua seu suas seus muito bem ele ela eles elas meu minha tambem entao ainda sobre quando onde qual quais'.split(
    ' ',
  ),
);

function words(text: string): string[] {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w));
}

// Pedidos curtos para ele parar de falar ("para", "espera", "chega"): valem mesmo que a palavra apareça na fala dele.
const STOP_PHRASE = /^(?:(?:ei|ok|opa|tá|ta) )?(?:para|pare|parar|espera|espere|calma|chega|silencio|cala a boca|fica quieto|um minuto|peraí|perai|pera)\b/;

export function isStopRequest(heard: string): boolean {
  const t = heard
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return t.length <= 30 && STOP_PHRASE.test(t);
}

// true = o que o microfone pegou é (quase todo) a própria voz do A.RION, não você.
export function isEcho(heard: string, spoken: string): boolean {
  if (isStopRequest(heard)) return false;
  const h = words(heard);
  if (!h.length) return true; // nada aproveitável: trata como eco
  const said = new Set(words(spoken));
  const novel = h.filter((w) => !said.has(w)).length;
  return novel / h.length < 0.5;
}
