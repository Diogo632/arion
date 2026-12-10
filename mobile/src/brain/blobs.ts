// Arquivos anexados, no navegador e em Node: ficam na memória enquanto a página estiver aberta
// (o navegador é só para teste). No celular o Metro usa blobs.native.ts, que guarda no aparelho.
const kept = new Map<string, Blob>();

export type Source = { uri: string; file?: Blob };

export async function keepFile(id: string, _name: string, source: Source): Promise<string> {
  const blob = source.file ?? (await (await fetch(source.uri)).blob());
  kept.set(id, blob);
  return `mem:${id}`;
}

function blobOf(ref: string): Blob {
  const blob = kept.get(ref.replace(/^mem:/, ''));
  if (!blob) throw new Error('arquivo não está mais disponível');
  return blob;
}

export function fileExists(ref: string): boolean {
  return kept.has(ref.replace(/^mem:/, ''));
}

export async function fileBytes(ref: string): Promise<Uint8Array> {
  return new Uint8Array(await blobOf(ref).arrayBuffer());
}

export function filePart(ref: string): Blob {
  return blobOf(ref);
}
