// Sincronização do celular com o PC, nos dois sentidos, sobre o banco do celular (docstore.ts).
//
// Uma rodada:
// 1. sobe os arquivos dos anexos novos (um por vez, /sync/attachments);
// 2. manda as alterações pendentes do celular em lotes (/sync/v2) e, na mesma resposta, recebe as do PC depois do
//    cursor; aplica cada uma valendo a mais recente; marca as enviadas como sincronizadas; guarda o cursor;
// 3. repete até não sobrar nada pendente e o PC dizer que não há mais páginas.
// Na primeira vez também copia as chaves das IAs do PC (/sync/chaves), que ficam no cofre seguro do celular.
//
// Se o PC estiver desligado, nada se perde: o que é pendente continua pendente e vai na próxima tentativa.
// A rodada automática diária acontece depois das 3h (autoSyncDue); o Android acorda o app a cada ~30 min e,
// enquanto a do dia não der certo, ela fica pendente e é tentada de novo.
import type { Change, DocStore, Entity, RemoteChange } from './docstore';

export type PcLink = { url: string; token: string };
export type SyncReport = {
  quando: string;
  ok: boolean;
  enviadas: number;
  recebidas: number;
  ignoradas: number;
  anexos: number;
  erro?: string;
};
export type AiKeys = { gemini: string; groq: string };

type Fetch = typeof fetch;
type ExchangeOut = { cursor: number; mais: boolean; alteracoes: RemoteChange[]; aplicadas: number; ignoradas: number };

export type SyncHooks = {
  /** Sobe o arquivo de um anexo para o PC (true se subiu ou já estava lá). Sem isso, anexos ficam pendentes. */
  uploadAttachment?: (attachmentId: string) => Promise<boolean>;
  /** Guarda as chaves das IAs no cofre seguro do celular. */
  saveKeys?: (keys: AiKeys) => Promise<void>;
  /** Já tem as chaves? (se não, pede ao PC) */
  hasKeys?: () => Promise<boolean>;
};

const BATCH = 300;
const TIMEOUT_MS = 60000;
const DAILY_HOUR = 3;

function base(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

/** Já passou das 3h e a sincronização de hoje ainda não deu certo? (se o PC estava desligado, continua devida) */
export function autoSyncDue(lastSuccess: string | null | undefined, now: Date = new Date()): boolean {
  const slot = new Date(now);
  slot.setHours(DAILY_HOUR, 0, 0, 0);
  if (now < slot) slot.setDate(slot.getDate() - 1); // antes das 3h vale a das 3h de ontem
  return !lastSuccess || new Date(lastSuccess) < slot;
}

export class SyncEngine {
  constructor(
    private store: DocStore,
    private pc: PcLink,
    private hooks: SyncHooks = {},
    private device = 'celular',
    private fetchImpl: Fetch = fetch,
  ) {}

  private async call<T>(path: string, init: RequestInit = {}): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const res = await this.fetchImpl(base(this.pc.url) + path, {
        ...init,
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.pc.token}`, ...(init.headers ?? {}) },
      });
      const text = await res.text();
      if (!res.ok) {
        let detail = `O PC respondeu com erro ${res.status}.`;
        try {
          const body = JSON.parse(text) as { detail?: unknown };
          if (typeof body.detail === 'string') detail = body.detail;
        } catch {
          // resposta sem JSON
        }
        throw new Error(res.status === 401 ? 'O token não confere com o do PC.' : detail);
      }
      return JSON.parse(text) as T;
    } catch (e) {
      if (e instanceof Error && e.name === 'AbortError') throw new Error('O PC demorou demais para responder.');
      if (e instanceof TypeError)
        throw new Error('Não consegui falar com o PC (ele está ligado, com o A.RION aberto e o Tailscale ativo?).');
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Uma rodada completa. Nunca lança erro: o resultado diz se deu certo (e fica guardado em "sync:ultimo"). */
  async run(): Promise<SyncReport> {
    const report: SyncReport = { quando: new Date().toISOString(), ok: false, enviadas: 0, recebidas: 0, ignoradas: 0, anexos: 0 };
    try {
      if (this.hooks.saveKeys && !(await this.hooks.hasKeys?.())) {
        await this.hooks.saveKeys(await this.call<AiKeys>('/sync/chaves'));
      }
      let cursor = await this.store.getState<number>('sync:cursor', 0);
      const blocked = new Set<number>(); // anexos cujo arquivo não subiu: ficam para a próxima
      for (let round = 0; round < 1000; round++) {
        const pending = (await this.store.pendingChanges(BATCH + blocked.size)).filter((c) => !blocked.has(c.seq)).slice(0, BATCH);
        const ready: Change[] = [];
        for (const c of pending) {
          if (c.entity === 'attachment' && c.op === 'upsert') {
            const up = this.hooks.uploadAttachment ? await this.hooks.uploadAttachment(c.id).catch(() => false) : false;
            if (!up) {
              blocked.add(c.seq);
              continue;
            }
            report.anexos++;
          }
          ready.push(c);
        }
        const out = await this.call<ExchangeOut>('/sync/v2', {
          method: 'POST',
          body: JSON.stringify({
            device: this.device,
            since: cursor,
            changes: ready.map((c) => ({ entity: c.entity, id: c.id, op: c.op, at: c.at, parent: c.parent, data: c.data })),
          }),
        });
        await this.store.markSynced(ready);
        report.enviadas += ready.length;
        for (const change of out.alteracoes) {
          const parent = change.parent ?? (change.data?.conversation_id as string | undefined) ?? null;
          if (await this.store.applyRemote({ ...change, entity: change.entity as Entity, parent })) report.recebidas++;
          else report.ignoradas++;
        }
        cursor = out.cursor;
        await this.store.setState('sync:cursor', cursor);
        const left = (await this.store.pendingChanges(BATCH + blocked.size)).filter((c) => !blocked.has(c.seq)).length;
        if (!out.mais && left === 0) break;
      }
      report.ok = blocked.size === 0;
      if (!report.ok) report.erro = `${blocked.size} anexo(s) não subiram; vão na próxima.`;
    } catch (e) {
      report.erro = e instanceof Error ? e.message : String(e);
    }
    await this.store.setState('sync:ultimo', report);
    if (report.ok) await this.store.setState('sync:ultimo_ok', report.quando);
    return report;
  }

  /** Para a tarefa diária: roda só se já passou das 3h e a de hoje ainda não deu certo. */
  async runIfDue(now: Date = new Date()): Promise<SyncReport | null> {
    const last = await this.store.getState<string | null>('sync:ultimo_ok', null);
    return autoSyncDue(last, now) ? this.run() : null;
  }
}
