// No navegador o A.RION usa o cérebro do PC (os dados ficam no banco do PC), então não há banco local aqui.
// O banco do celular está em sqlite.native.ts; os testes usam o SQLite embutido do Node (scripts/docstore-test.ts).
import type { DocStore } from './docstore';

export function openDocStore(): Promise<DocStore> {
  return Promise.reject(new Error('O banco local só existe no app do celular; no navegador o A.RION usa o PC.'));
}
