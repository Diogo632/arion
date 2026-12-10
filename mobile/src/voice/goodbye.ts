// Modo conversa: frases curtas de despedida ("tchau", "pode encerrar", "obrigado, tchau A.RION") encerram a
// conversa em vez de virar uma pergunta. Frases longas nunca contam ("tchau" no meio de uma pergunta é pergunta).
export function isGoodbye(text: string): boolean {
  const t = text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!t || t.length > 40) return false;
  const name = '(?: (?:a )?(?:arion|a rion|ariom|aryon))?';
  return new RegExp(
    `^(?:(?:ok|obrigad[oa]|valeu|beleza) )?(?:tchau|ate mais|ate logo|ate depois|encerra|encerrar|encerre|pode encerrar|pode parar|parar|pare|sair|chega por hoje|fim da conversa)${name}$`,
  ).test(t);
}
