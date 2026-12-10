// No navegador e no Node (testes) o fetch padrão já entrega a resposta aos pedaços.
export const streamingFetch: typeof fetch = (input, init) => fetch(input, init);
