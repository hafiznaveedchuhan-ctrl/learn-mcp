import { DurableObject, exports } from "cloudflare:workers";
import { edit, week, type Draft } from "./rules";
import type { TenantContext } from "./tenant";

export function privateState(t: TenantContext) {
  const ns = exports.UserState;
  return ns.get(
    ns.idFromName(
      "org:" +
        encodeURIComponent(t.orgId) +
        ":user:" +
        encodeURIComponent(t.userId),
    ),
  );
}
export class UserState extends DurableObject<Env> {
  private save(d: Draft) {
    this.ctx.storage.kv.put("draft", d);
    return d;
  }
  read(): Draft {
    const d = this.ctx.storage.kv.get<Draft>("draft") ?? {
      version: 0,
      updated: 0,
      lines: [],
    };
    if (d.updated && Date.now() - d.updated >= week)
      return this.save({ version: d.version + 1, updated: 0, lines: [] });
    return d;
  }
  limit() {
    const minute = Math.floor(Date.now() / 60000);
    const last = this.ctx.storage.kv.get<{ minute: number; count: number }>(
      "limit",
    );
    const count = last?.minute === minute ? last.count + 1 : 1;
    this.ctx.storage.kv.put("limit", { minute, count });
    return count <= 30;
  }
  change(change: Parameters<typeof edit>[1]) {
    try {
      return this.save(edit(this.read(), change));
    } catch {
      return null;
    }
  }
  clear(version: number) {
    const d = this.read();
    if (d.version !== version || d.pending) return null;
    return this.save({ version: version + 1, updated: 0, lines: [] });
  }
  reserve(version: number, key: string) {
    const d = this.read();
    if (
      d.version !== version ||
      !d.lines.length ||
      (d.pending && d.pending !== key)
    )
      return null;
    return this.save({ ...d, pending: key });
  }
  finish(version: number, key: string, ok: boolean) {
    const d = this.read();
    if (d.pending !== key || d.version !== version) return;
    if (ok) this.save({ version: version + 1, updated: 0, lines: [] });
    else {
      const { pending, ...rest } = d;
      this.save(rest);
    }
  }
}
