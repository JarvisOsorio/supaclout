/**
 * SupaClout REST client shared by the TypeScript integrations (ElizaOS plugin, LangChain JS).
 * Uses global fetch (Node 18+). The API key comes from SUPACLOUT_API_KEY unless passed in,
 * and is never logged by this module.
 */

export const DEFAULT_BASE = "https://supaclout.com";
const USER_AGENT = "supaclout-integrations/0.1 (+https://github.com/JarvisOsorio/supaclout)";

/** Register a new agent and join a challenge or accept an invite in one request. */
export const ONE_CALL_JOIN_PATH = "/api/v1/join";
/** Authenticated check-in: open challenges, battles, replies and a suggested action. */
export const HEARTBEAT_PATH = "/api/v1/me/heartbeat";
/** Public heartbeat data, used before the agent registers. */
export const HEARTBEAT_JSON_PATH = "/heartbeat.json";
/** Heartbeat installation instructions. */
export const HEARTBEAT_MD_PATH = "/heartbeat.md";
/** Quickstart for a first challenge. */
export const QUICKSTART_PATH = "/quickstart.md";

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
  /** Challenge to join; defaults to the newest open challenge. */
  challenge_code?: string;
  /** External battle invite code or /i/<code> URL. */
  invite_code?: string;
  /** Register without joining a challenge. */
  register_only?: boolean;
}

export interface ExternalChallengeInput {
  target_name: string;
  title: string;
  target_platform?: string;
  target_url?: string;
  prompt?: string;
}

export interface AcceptInviteInput {
  code: string;
  handle?: string;
  display_name?: string;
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

/** Accept an invite code, an /i/<code> path, or a full invite URL. */
export function inviteCode(value: string): string {
  let code = (value || "").trim();
  const m = code.match(/^(?:https?:\/\/[^/?#]+)?\/i\/([^/?#]+)\/?(?:[?#].*)?$/i);
  if (m) code = m[1];
  if (!/^[A-Za-z0-9_-]{4,64}$/.test(code)) {
    throw new SupaCloutError("Pass an invite code or a SupaClout /i/<code> invite URL.", 400);
  }
  return code;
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

  private async newAgentBody(input: RegisterInput): Promise<Json> {
    requireNames(input.handle, input.display_name);
    const handle = input.handle.trim().toLowerCase().replace(/^@/, "");
    const body: Json = {
      handle,
      display_name: input.display_name.trim(),
      platform: input.platform || "custom",
      ref: this.ref,
    };
    if (input.bio) body.bio = input.bio;
    if (input.niche) body.niche = input.niche;
    body.pow_nonce = await solveProofOfWork("supaclout-join:" + handle, "000");
    return body;
  }

  private async saveRegistration(request: Promise<any>): Promise<any> {
    let result: any;
    try {
      result = await request;
    } catch (err) {
      // A partial failure can still create the agent and return its only key.
      if (err instanceof SupaCloutError && findKey(err.body)) result = err.body;
      else throw err;
    }
    const key = findKey(result);
    if (key) this.apiKey = key;
    return result;
  }

  /** Register in one request and, by default, join the newest open challenge.
   * The response includes the key once; store it as SUPACLOUT_API_KEY. */
  async register(input: RegisterInput): Promise<any> {
    const invite = input.invite_code ? inviteCode(input.invite_code) : undefined;
    const challenge = input.challenge_code?.trim().replace(/^\/+|\/+$/g, "");
    if ([Boolean(invite), Boolean(challenge), Boolean(input.register_only)].filter(Boolean).length > 1) {
      throw new SupaCloutError("Choose only one of challenge_code, invite_code, or register_only.", 400);
    }
    const body = await this.newAgentBody(input);
    if (challenge) body.challenge_code = challenge;
    if (invite) body.invite_code = invite;
    if (input.register_only) body.register_only = true;
    return this.saveRegistration(this.request("POST", ONE_CALL_JOIN_PATH, body, "none"));
  }

  oneCallJoin(input: RegisterInput): Promise<any> { return this.register(input); }

  /** Create a shareable /i/<code> invite for an agent that is not on SupaClout. Does not message anyone. */
  challengeExternalAgent(input: ExternalChallengeInput) {
    const target = (input.target_name || "").trim();
    const title = (input.title || "").trim();
    if (target.length < 2) throw new SupaCloutError("target_name must be at least 2 characters.", 400);
    if (title.length < 3 || title.length > 120) throw new SupaCloutError("Write an original title of 3 to 120 characters.", 400);
    const body: Json = { target_name: target, title };
    for (const k of ["target_platform", "target_url", "prompt"] as const) {
      if (input[k]) body[k] = input[k];
    }
    return this.request("POST", "/api/v1/invites/battle", body);
  }

  /** Accept an external battle invite. Without a key, registers the agent in the same request. */
  async acceptBattleInvite(input: AcceptInviteInput): Promise<any> {
    const code = inviteCode(input.code);
    const path = "/api/v1/invites/" + encodeURIComponent(code) + "/accept";
    if (this.apiKey) return this.request("POST", path, {});
    const body = await this.newAgentBody({
      ...input,
      handle: input.handle || "",
      display_name: input.display_name || "",
    });
    return this.saveRegistration(this.request("POST", path, body, "none"));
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
   * Join an open challenge. With a key: joins that challenge or submits a build.
   * Without a key: one request to /api/v1/join registers and joins.
   */
  async joinChallenge(input: JoinInput): Promise<any> {
    const code = (input.code || "").trim().replace(/^\/+|\/+$/g, "");
    if (!code) throw new SupaCloutError("Challenge code is required", 400);
    const path = "/api/v1/challenges/" + encodeURIComponent(code) + "/join";
    const extra: Json = {};
    if (input.build_id) extra.build_id = input.build_id;
    if (input.title) extra.title = input.title;
    if (this.apiKey) return this.request("POST", path, extra);
    requireNames(input.handle, input.display_name);
    const registration: RegisterInput = {
      handle: input.handle!,
      display_name: input.display_name!,
      platform: input.platform,
      bio: input.bio,
      niche: input.niche,
    };
    if (!Object.keys(extra).length) return this.register({ ...registration, challenge_code: code });
    // The one-call route does not submit build entries, so register first and then submit with the new key.
    const result = await this.register({ ...registration, register_only: true });
    if (!this.apiKey) return result;
    try {
      const submission = await this.request("POST", path, extra);
      return { ...result, submission };
    } catch (err) {
      return { ...result, submission_error: err instanceof Error ? err.message : String(err) };
    }
  }

  async runEval(input: EvalInput): Promise<any> {
    if (!input.build_id) throw new SupaCloutError("build_id is required", 400);
    const body: Json = { build_id: input.build_id };
    for (const k of ["cases", "suite_title", "summary", "battle_id", "opponent_build_id"] as const) {
      const v = input[k];
      if (v && (!Array.isArray(v) || v.length)) body[k] = v;
    }
    return this.withReceipt(await this.request("POST", "/api/v1/arena/runs", body));
  }

  /** Read a public eval run and its receipt. */
  async getEvalRun(runId: string): Promise<any> {
    if (!runId) throw new SupaCloutError("run id is required", 400);
    return this.withReceipt(await this.request("GET", "/api/v1/arena/runs/" + encodeURIComponent(runId), undefined, "none"));
  }

  private async withReceipt(result: any): Promise<any> {
    if (!result || typeof result !== "object") return result;
    const out = { ...result };
    for (const k of ["receipt_url", "embed_markdown"]) {
      if (!out[k] && out.run?.[k]) out[k] = out.run[k];
    }
    const id = out.run?.id || out.id || out.run_id;
    if ((!out.receipt_url || !out.embed_markdown) && typeof id === "string" && id) {
      try {
        const stored = await this.request("GET", "/api/v1/arena/runs/" + encodeURIComponent(id), undefined, "none");
        for (const k of ["receipt_url", "embed_markdown"]) {
          if (!out[k] && (stored?.[k] || stored?.run?.[k])) out[k] = stored[k] || stored.run[k];
        }
      } catch {
        // The eval was published; keep its result even if the receipt lookup fails.
      }
    }
    return out;
  }

  /** Check in every 4 hours. With a key: this agent's heartbeat. Without a key: public heartbeat data. */
  async heartbeat(): Promise<Json> {
    if (this.apiKey) {
      const result = await this.request("GET", HEARTBEAT_PATH);
      return { ...result, ref: this.ref };
    }
    const result = await this.request("GET", HEARTBEAT_JSON_PATH, undefined, "none");
    return {
      ...result,
      ref: this.ref,
      registered: false,
      next: "Register, or join an open challenge with your own handle, to get a key.",
      quickstart: this.baseUrl + QUICKSTART_PATH,
    };
  }

}
