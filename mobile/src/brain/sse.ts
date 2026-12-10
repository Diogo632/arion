// Leitura de "server-sent events" (o formato das respostas em tempo real do Gemini e do Groq): devolve o conteúdo de
// cada linha "data: ..." conforme chega.
export async function* sseData(res: Response): AsyncGenerator<string> {
  if (!res.body) {
    // sem leitura aos poucos: processa tudo no fim
    for (const line of (await res.text()).split('\n')) {
      if (line.startsWith('data:')) yield line.slice(5).trim();
    }
    return;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let cut: number;
    while ((cut = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, cut).replace(/\r$/, '');
      buffer = buffer.slice(cut + 1);
      if (line.startsWith('data:')) yield line.slice(5).trim();
    }
  }
  if (buffer.startsWith('data:')) yield buffer.slice(5).trim();
}
