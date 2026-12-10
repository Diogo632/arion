// Arquivos anexados no celular: uma cópia fica na pasta do app (para reler nas próximas mensagens e
// para mandar ao PC na sincronização).
import { Directory, File, Paths } from 'expo-file-system';

export type Source = { uri: string; file?: Blob };

const dir = new Directory(Paths.document, 'arion', 'anexos');

export async function keepFile(id: string, name: string, source: Source): Promise<string> {
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  const ext = /\.[A-Za-z0-9]{1,10}$/.exec(name)?.[0].toLowerCase() ?? '';
  const dest = new File(dir, id + ext);
  const bytes = await new File(source.uri).bytes();
  if (!dest.exists) dest.create({ intermediates: true });
  await dest.write(bytes);
  return dest.uri;
}

export function fileExists(ref: string): boolean {
  return new File(ref).exists;
}

export async function fileBytes(ref: string): Promise<Uint8Array> {
  return new File(ref).bytes();
}

// O File do expo-file-system pode ir direto num FormData ou como corpo do fetch (documentação do SDK 58).
export function filePart(ref: string): Blob {
  return new File(ref) as unknown as Blob;
}
