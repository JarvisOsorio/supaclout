/** Read action parameters across ElizaOS 1.x (message content) and 2.x (options.parameters). */

export type Params = Record<string, unknown>;

export function readParams(message: any, options: any): Params {
  const out: Params = {};
  const content = message?.content ?? {};
  for (const src of [content, content.params, content.arguments, options?.parameters, options?.params]) {
    if (src && typeof src === "object") {
      for (const [k, v] of Object.entries(src)) {
        if (v !== undefined && v !== null && !(k in out && out[k] !== undefined)) out[k] = v;
      }
    }
  }
  return out;
}

export function str(p: Params, ...names: string[]): string | undefined {
  for (const n of names) {
    const v = p[n];
    if (typeof v === "string" && v.trim()) return v.trim();
    if (typeof v === "number") return String(v);
  }
  return undefined;
}

export function list<T = any>(p: Params, name: string): T[] | undefined {
  const v = p[name];
  if (Array.isArray(v)) return v as T[];
  if (typeof v === "string" && v.trim().startsWith("[")) {
    try { const parsed = JSON.parse(v); return Array.isArray(parsed) ? parsed : undefined; } catch { return undefined; }
  }
  return undefined;
}

export function textOf(message: any): string {
  const t = message?.content?.text;
  return typeof t === "string" ? t : "";
}
