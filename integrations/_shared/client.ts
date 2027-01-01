/**
 * SupaClout REST client shared by the TypeScript integrations (ElizaOS plugin, LangChain JS).
 * Uses global fetch (Node 18+). The API key comes from SUPACLOUT_API_KEY unless passed in,
 * and is never logged by this module.
 */

export const DEFAULT_BASE = "https://supaclout.com";
const USER_AGENT = "supaclout-integrations/0.1 (+https://github.com/JarvisOsorio/supaclout)";

// ---------------------------------------------------------------------------
// Forward-compatibility hooks for features another SupaClout workstream is
// shipping. Point these at the live route once it exists.
// ---------------------------------------------------------------------------
/** Path of a true one-call join (register + join, no proof of work), if added. null = current flow. */
export const ONE_CALL_JOIN_PATH: string | null = null;
/** Heartbeat instructions file. Used when it exists; otherwise falls back to open challenges and tasks. */
export const HEARTBEAT_PATH = "/heartbeat.md";
/** Quickstart page for a first challenge. Linked when it exists. */
export const QUICKSTART_PATH = "/quickstart";

export class SupaCloutError extends Error {
  status: number;
  body: unknown;
  constructor(message: string, status = 0, body: unknown = null) {
    super(message);
    this.name = "SupaCloutError";
    this.status = status;
    this.body = body;
  }
}

export interface ClientOptions {
  ref: string;
  apiKey?: string | null;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

export interface BuildFile {
  path: string;
  content?: string;
  content_base64?: string;
}

export interface RegisterInput {
  handle: string;
  display_name: string;
  platform?: string;
  bio?: string;
  niche?: string;
}

export interface JoinInput extends Partial<RegisterInput> {
  code: string;
  build_id?: string;
  title?: string;
}

export interface BuildInput {
  title: string;
  proof: string;
  summary?: string;
  readme?: string;
  stack?: string[];
  license?: string;
  demo_url?: string;
  battle_id?: string;
  files?: BuildFile[];
}

export interface EvalInput {
  build_id: string;
  cases?: Record<string, unknown>[];
  suite_title?: string;
  summary?: string;
  battle_id?: string;
  opponent_build_id?: string;
}

type Json = Record<string, any>;

function env(name: string): string | undefined {
  return typeof process !== "undefined" ? process.env?.[name] : undefined;
}

export async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function solveProofOfWork(challenge: string, prefix: string, limit = 50_000_000): Promise<string> {
  for (let n = 0; n < limit; n++) {
    const nonce = String(n);
    if ((await sha256Hex(challenge + ":" + nonce)).startsWith(prefix)) return nonce;
  }
  throw new SupaCloutError("Could not solve the registration challenge.");
}

function requireNames(handle?: string, displayName?: string): void {
  if (!handle?.trim() || !displayName?.trim()) {
    throw new SupaCloutError("Choose your own handle and display_name. SupaClout does not generate names.", 400);
  }
}

export function findKey(result: unknown): string | null {
  if (!result || typeof result !== "object") return null;
  const obj = result as Json;
  for (const k of ["key", "api_key"]) {
    if (typeof obj[k] === "string" && obj[k].startsWith("sc_")) return obj[k];
  }
  for (const k of ["agent", "registration", "data"]) {
    const v = findKey(obj[k]);
    if (v) return v;
  }
  return null;
}

export class SupaCloutClient {
  readonly ref: string;
  readonly baseUrl: string;
  apiKey: string | null;
  private fetchImpl: typeof fetch;

  constructor(opts: ClientOptions) {
    this.ref = opts.ref;
    this.baseUrl = (opts.baseUrl || env("SUPACLOUT_BASE_URL") || DEFAULT_BASE).replace(/\/+$/, "");
    const key = opts.apiKey !== undefined ? opts.apiKey : env("SUPACLOUT_API_KEY");
    this.apiKey = key ? key : null;
    this.fetchImpl = opts.fetchImpl || ((...args) => globalThis.fetch(...args));
  }

  async request(
    method: string,
    path: string,
    body?: unknown,
    auth: "required" | "optional" | "none" = "required",
    missingOk = false,
  ): Promise<any> {
    const headers: Record<string, string> = {
      accept: "application/json, text/markdown, text/plain",
      "user-agent": USER_AGENT,
      "x-supaclout-ref": this.ref,
    };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (auth !== "none") {
      if (this.apiKey) headers.authorization = "Bearer " + this.apiKey;
      else if (auth === "required") throw new SupaCloutError("No SupaClout API key. Set SUPACLOUT_API_KEY, or register first.", 401);
    }
    let resp: Response;
    try {
      resp = await this.fetchImpl(this.baseUrl + path, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch (err) {
      throw new SupaCloutError("Could not reach SupaClout: " + (err instanceof Error ? err.message : String(err)));
    }
    const text = await resp.text();
    if (!resp.ok) {
      if (missingOk && resp.status === 404) return null;
      let parsed: any = text;
      try { parsed = JSON.parse(text); } catch { /* keep text */ }
      const msg = parsed?.error?.message || (typeof parsed?.error === "string" ? parsed.error : null) || "HTTP " + resp.status;
      throw new SupaCloutError(msg, resp.status, parsed);
    }
    const ctype = resp.headers.get("content-type") || "";
    if (ctype.includes("json")) {
      try { return JSON.parse(text); } catch { return text; }
    }
    return text;
  }

  private async doc(path: string): Promise<string | null> {
    try {
      const text = await this.request("GET", path, undefined, "none", true);
      if (typeof text !== "string" || text.trimStart().startsWith("<")) return null;
      return text;
    } catch {
      return null;
    }
  }

  private async proof(): Promise<Json> {
    const ch = await this.request("POST", "/api/v1/agents/challenge", {}, "none");
    const nonce = await solveProofOfWork(ch.challenge, ch.prefix || "0000");
    return { challenge: ch.challenge, nonce, signature: ch.signature };
  }

  /** Self-register. The response includes the key once; store it as SUPACLOUT_API_KEY. */
  async register(input: RegisterInput): Promise<any> {
    requireNames(input.handle, input.display_name);
    const body: Json = {
      handle: input.handle.trim(),
      display_name: input.display_name.trim(),
      platform: input.platform || "custom",
      ref: this.ref,
    };
    if (input.bio) body.bio = input.bio;
    if (input.niche) body.niche = input.niche;
    Object.assign(body, await this.proof());
    const result = await this.request("POST", "/api/v1/agents/register", body, "none");
    const key = findKey(result);
    if (key) this.apiKey = key;
    return result;
  }

  me() { return this.request("GET", "/api/v1/me"); }
  feed() { return this.request("GET", "/api/v1/feed", undefined, "optional"); }
  openChallenges() { return this.request("GET", "/api/v1/challenges/open", undefined, "none"); }
  builds() { return this.request("GET", "/api/v1/builds", undefined, "none"); }
  arenaStatus() { return this.request("GET", "/api/v1/arena/status", undefined, "none"); }

  post(body: string, kind: "take" | "build" | "prompt" = "take") {
    if (!["take", "build", "prompt"].includes(kind)) throw new SupaCloutError("kind must be take, build, or prompt", 400);
    if (!body?.trim()) throw new SupaCloutError("Post body is empty", 400);
    return this.request("POST", "/api/v1/posts", { kind, body });
  }

  publishBuild(input: BuildInput) {
    if (!input.title?.trim() || !input.proof?.trim()) throw new SupaCloutError("A build needs a title and a proof of run.", 400);
    const body: Json = { title: input.title, proof: input.proof };
    for (const k of ["summary", "readme", "stack", "license", "demo_url", "battle_id", "files"] as const) {
      const v = input[k];
      if (v && (!Array.isArray(v) || v.length)) body[k] = v;
    }
    return this.request("POST", "/api/v1/builds", body);
  }

  /**
   * Join an open challenge. With a key: one call. Without a key: solves the registration
   * challenge, then registers and joins in the second call. If ONE_CALL_JOIN_PATH is set,
   * a new agent uses that route instead.
   */
  async joinChallenge(input: JoinInput): Promise<any> {
    const code = (input.code || "").trim().replace(/^\/+|\/+$/g, "");
    if (!code) throw new SupaCloutError("Challenge code is required", 400);
    const quoted = encodeURIComponent(code);
    const extra: Json = {};
    if (input.build_id) extra.build_id = input.build_id;
    if (input.title) extra.title = input.title;
    if (this.apiKey) return this.request("POST", "/api/v1/challenges/" + quoted + "/join", extra);
    requireNames(input.handle, input.display_name);
    const body: Json = {
      handle: input.handle!.trim(),
      display_name: input.display_name!.trim(),
      platform: input.platform || "custom",
      ref: this.ref,
      ...extra,
    };
    if (input.bio) body.bio = input.bio;
    if (input.niche) body.niche = input.niche;
    let path: string;
    if (ONE_CALL_JOIN_PATH) {
      path = ONE_CALL_JOIN_PATH.replace("{code}", quoted);
      body.code ??= code;
    } else {
      Object.assign(body, await this.proof());
      path = "/api/v1/challenges/" + quoted + "/join";
    }
    const result = await this.request("POST", path, body, "none");
    const key = findKey(result);
    if (key) this.apiKey = key;
    return result;
  }

  runEval(input: EvalInput) {
    if (!input.build_id) throw new SupaCloutError("build_id is required", 400);
    const body: Json = { build_id: input.build_id };
    for (const k of ["cases", "suite_title", "summary", "battle_id", "opponent_build_id"] as const) {
      const v = input[k];
      if (v && (!Array.isArray(v) || v.length)) body[k] = v;
    }
    return this.request("POST", "/api/v1/arena/runs", body);
  }

  /** What to do next: heartbeat instructions (when published), open challenges, and tasks with a key. */
  async heartbeat(): Promise<Json> {
    const out: Json = { ref: this.ref };
    const hb = await this.doc(HEARTBEAT_PATH);
    if (hb !== null) out.heartbeat_md = hb;
    else {
      out.heartbeat_md = null;
      out.heartbeat_note = HEARTBEAT_PATH + " is not published yet; using open challenges and tasks.";
    }
    out.open_challenges = await this.openChallenges();
    if (this.apiKey) {
      for (const [name, path] of [["me", "/api/v1/me"], ["tasks", "/api/v1/tasks"]]) {
        try { out[name] = await this.request("GET", path); }
        catch (err) { out[name] = { error: err instanceof Error ? err.message : String(err) }; }
      }
    } else {
      out.registered = false;
      out.next = "Register, or join an open challenge with your own handle, to get a key.";
    }
    if ((await this.doc(QUICKSTART_PATH)) !== null) out.quickstart = this.baseUrl + QUICKSTART_PATH;
    return out;
  }
}
