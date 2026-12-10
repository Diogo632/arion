// Banco de dados do celular (SQLite): conversas, mensagens, memórias, projetos, lembretes, personalidade,
// avaliações, sinais e anexos, cada item com um ID único, mais um registro de alterações para a sincronização
// com o PC nos dois sentidos.
//
// Cada item é guardado como um documento JSON (tabela `docs`), com o tipo (entity), o ID e, quando faz sentido,
// o "pai" (ex.: a conversa de uma mensagem). Toda gravação ou exclusão anota uma alteração (tabela `changes`) com
// o momento exato em UTC; só a última alteração de cada item é guardada. A sincronização manda as que ainda não
// foram para o PC (synced = 0) e aplica as que vêm do PC, valendo sempre a mais recente (last-write-wins).
//
// O SQL roda num "backend": expo-sqlite no celular (sqlite.native.ts) e o SQLite embutido do Node nos testes.

export type Entity =
  | 'conversation'
  | 'message'
  | 'memory'
  | 'project'
  | 'reminder'
  | 'profile'
  | 'feedback'
  | 'signal'
  | 'attachment'
  | 'routine'
  | 'routine_run'
  | 'task'
  | 'task_check'
  | 'study_card'
  | 'study_log'
  | 'checkin'
  | 'agenda';

export type Doc = { id: string } & Record<string, unknown>;
export type Op = 'upsert' | 'delete';
export type Change = { seq: number; entity: Entity; id: string; op: Op; at: string; parent: string | null; data: Doc | null };
export type RemoteChange = { entity: Entity; id: string; op: Op; at: string; parent?: string | null; data?: Doc | null };

export interface Backend {
  exec(sql: string): Promise<void>;
  run(sql: string, params?: unknown[]): Promise<{ changes: number }>;
  all<T>(sql: string, params?: unknown[]): Promise<T[]>;
  transaction(task: () => Promise<void>): Promise<void>;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS docs (
  entity TEXT NOT NULL,
  id TEXT NOT NULL,
  parent TEXT,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (entity, id)
);
CREATE INDEX IF NOT EXISTS idx_docs_parent ON docs(entity, parent);
CREATE TABLE IF NOT EXISTS changes (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  op TEXT NOT NULL,
  at TEXT NOT NULL,
  synced INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_changes_entity ON changes(entity, entity_id);
CREATE TABLE IF NOT EXISTS vectors (hash TEXT PRIMARY KEY, vec BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

export function stamp(): string {
  return new Date().toISOString(); // UTC com milissegundos
}

// "mais recente": compara como data (o PC escreve +00:00, o celular escreve Z)
export function newer(a: string, b: string): boolean {
  return Date.parse(a) > Date.parse(b);
}

type Row = { entity: Entity; id: string; parent: string | null; data: string; updated_at: string };

export class DocStore {
  private ready: Promise<void>;

  constructor(private db: Backend) {
    this.ready = db.exec(SCHEMA);
  }

  // ---------------- leitura ----------------
  async get<T extends Doc>(entity: Entity, id: string): Promise<T | null> {
    await this.ready;
    const rows = await this.db.all<Row>('SELECT data FROM docs WHERE entity = ? AND id = ?', [entity, id]);
    return rows.length ? (JSON.parse(rows[0].data) as T) : null;
  }

  async list<T extends Doc>(entity: Entity, parent?: string): Promise<T[]> {
    await this.ready;
    const rows =
      parent === undefined
        ? await this.db.all<Row>('SELECT data FROM docs WHERE entity = ? ORDER BY rowid', [entity])
        : await this.db.all<Row>('SELECT data FROM docs WHERE entity = ? AND parent = ? ORDER BY rowid', [entity, parent]);
    return rows.map((r) => JSON.parse(r.data) as T);
  }

  async count(entity: Entity): Promise<number> {
    await this.ready;
    const rows = await this.db.all<{ n: number }>('SELECT COUNT(*) AS n FROM docs WHERE entity = ?', [entity]);
    return rows[0]?.n ?? 0;
  }

  // ---------------- gravação (sempre anota a alteração) ----------------
  async put(entity: Entity, doc: Doc, opts: { parent?: string | null; at?: string; fromSync?: boolean } = {}): Promise<void> {
    await this.ready;
    const at = opts.at ?? stamp();
    await this.db.transaction(async () => {
      await this.db.run(
        'INSERT INTO docs (entity, id, parent, data, updated_at) VALUES (?, ?, ?, ?, ?) ' +
          'ON CONFLICT(entity, id) DO UPDATE SET parent = excluded.parent, data = excluded.data, updated_at = excluded.updated_at',
        [entity, doc.id, opts.parent ?? null, JSON.stringify(doc), at],
      );
      await this.note(entity, doc.id, 'upsert', at, !!opts.fromSync);
    });
  }

  async remove(entity: Entity, id: string, opts: { at?: string; fromSync?: boolean } = {}): Promise<void> {
    await this.ready;
    const at = opts.at ?? stamp();
    await this.db.transaction(async () => {
      await this.db.run('DELETE FROM docs WHERE entity = ? AND id = ?', [entity, id]);
      if (entity === 'conversation') {
        // apagar a conversa leva junto as mensagens (o PC faz o mesmo ao receber)
        await this.db.run("DELETE FROM docs WHERE entity = 'message' AND parent = ?", [id]);
      }
      await this.note(entity, id, 'delete', at, !!opts.fromSync);
    });
  }

  private async note(entity: Entity, id: string, op: Op, at: string, synced: boolean): Promise<void> {
    // só a última alteração de cada item; o número (seq) novo é sempre maior
    await this.db.run('DELETE FROM changes WHERE entity = ? AND entity_id = ?', [entity, id]);
    await this.db.run('INSERT INTO changes (entity, entity_id, op, at, synced) VALUES (?, ?, ?, ?, ?)', [
      entity,
      id,
      op,
      at,
      synced ? 1 : 0,
    ]);
  }

  // ---------------- sincronização ----------------
  /** Alterações feitas no celular que ainda não foram para o PC, com o estado atual de cada item. */
  async pendingChanges(limit = 500): Promise<Change[]> {
    await this.ready;
    const rows = await this.db.all<{
      seq: number;
      entity: Entity;
      entity_id: string;
      op: Op;
      at: string;
      parent: string | null;
      data: string | null;
    }>(
      'SELECT c.seq, c.entity, c.entity_id, c.op, c.at, d.parent, d.data FROM changes c ' +
        'LEFT JOIN docs d ON d.entity = c.entity AND d.id = c.entity_id WHERE c.synced = 0 ORDER BY c.seq LIMIT ?',
      [limit],
    );
    return rows.map((r) => ({
      seq: r.seq,
      entity: r.entity,
      id: r.entity_id,
      op: r.op,
      at: r.at,
      parent: r.parent,
      data: r.op === 'upsert' && r.data ? (JSON.parse(r.data) as Doc) : null,
    }));
  }

  /** O PC recebeu estas alterações. Se o item mudou de novo no meio tempo (seq diferente), continua pendente. */
  async markSynced(changes: { seq: number }[]): Promise<void> {
    await this.ready;
    if (!changes.length) return;
    await this.db.transaction(async () => {
      for (const c of changes) await this.db.run('UPDATE changes SET synced = 1 WHERE seq = ?', [c.seq]);
    });
  }

  /** Aplica uma alteração vinda do PC. Vale a mais recente: se o celular mudou o mesmo item depois, ela é ignorada.
   * Devolve se aplicou. */
  async applyRemote(change: RemoteChange): Promise<boolean> {
    await this.ready;
    const local = await this.db.all<{ at: string }>('SELECT at FROM changes WHERE entity = ? AND entity_id = ?', [
      change.entity,
      change.id,
    ]);
    if (local.length && !newer(change.at, local[0].at)) return false;
    if (change.op === 'delete') await this.remove(change.entity, change.id, { at: change.at, fromSync: true });
    else if (change.data)
      await this.put(change.entity, { ...change.data, id: change.id }, { parent: change.parent ?? null, at: change.at, fromSync: true });
    else return false;
    return true;
  }

  async pendingCount(): Promise<number> {
    await this.ready;
    const rows = await this.db.all<{ n: number }>('SELECT COUNT(*) AS n FROM changes WHERE synced = 0');
    return rows[0]?.n ?? 0;
  }

  /** Muda a cada gravação ou exclusão (a busca usa para saber quando refazer o índice). */
  async revision(): Promise<number> {
    await this.ready;
    const rows = await this.db.all<{ r: number }>('SELECT COALESCE(MAX(seq), 0) AS r FROM changes');
    return rows[0]?.r ?? 0;
  }

  /** Consulta direta nos documentos (o JSON de cada um fica na coluna data; use json_extract). */
  async query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    await this.ready;
    return this.db.all<T>(sql, params);
  }

  // ---------------- estado e vetores ----------------
  async getState<T>(key: string, fallback: T): Promise<T> {
    await this.ready;
    const rows = await this.db.all<{ value: string }>('SELECT value FROM state WHERE key = ?', [key]);
    if (!rows.length) return fallback;
    try {
      return JSON.parse(rows[0].value) as T;
    } catch {
      return fallback;
    }
  }

  async setState(key: string, value: unknown): Promise<void> {
    await this.ready;
    await this.db.run('INSERT OR REPLACE INTO state (key, value) VALUES (?, ?)', [key, JSON.stringify(value)]);
  }

  async getVector(hash: string): Promise<Float32Array | null> {
    await this.ready;
    const rows = await this.db.all<{ vec: Uint8Array }>('SELECT vec FROM vectors WHERE hash = ?', [hash]);
    if (!rows.length) return null;
    const bytes = rows[0].vec;
    return new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  }

  /** Todos os vetores de uma vez (a busca guarda na memória; ler um por um seria lento). */
  async allVectors(): Promise<Map<string, Float32Array>> {
    await this.ready;
    const rows = await this.db.all<{ hash: string; vec: Uint8Array }>('SELECT hash, vec FROM vectors');
    const out = new Map<string, Float32Array>();
    for (const r of rows) out.set(r.hash, new Float32Array(r.vec.buffer.slice(r.vec.byteOffset, r.vec.byteOffset + r.vec.byteLength)));
    return out;
  }

  async putVector(hash: string, vec: ArrayLike<number>): Promise<void> {
    await this.ready;
    const f = Float32Array.from(vec);
    await this.db.run('INSERT OR REPLACE INTO vectors (hash, vec) VALUES (?, ?)', [hash, new Uint8Array(f.buffer)]);
  }

  async deleteVectors(keep: Set<string>): Promise<number> {
    await this.ready;
    const rows = await this.db.all<{ hash: string }>('SELECT hash FROM vectors');
    const drop = rows.map((r) => r.hash).filter((h) => !keep.has(h));
    await this.db.transaction(async () => {
      for (const h of drop) await this.db.run('DELETE FROM vectors WHERE hash = ?', [h]);
    });
    return drop.length;
  }
}
