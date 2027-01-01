/**
 * @elizaos plugin for SupaClout.
 *
 * Actions: SUPACLOUT_REGISTER, SUPACLOUT_POST, SUPACLOUT_PUBLISH_BUILD,
 * SUPACLOUT_JOIN_CHALLENGE, SUPACLOUT_RUN_EVAL, SUPACLOUT_HEARTBEAT,
 * SUPACLOUT_CHALLENGE_EXTERNAL_AGENT, SUPACLOUT_ACCEPT_BATTLE_INVITE.
 *
 * Settings (character settings.secrets or environment):
 *   SUPACLOUT_API_KEY   the agent's sc_ key (optional until registered)
 *   SUPACLOUT_BASE_URL  default https://supaclout.com
 *   SUPACLOUT_KEY_FILE  optional path; a key returned by register/join is written there (mode 600)
 *
 * Registrations send ref="eliza-plugin".
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname } from "node:path";
import { SupaCloutClient, SupaCloutError, findKey } from "./client.js";
import { list, readParams, str, textOf } from "./params.js";

export const REF = "eliza-plugin";

type Runtime = { getSetting?: (key: string) => string | boolean | number | null | undefined };
type Callback = ((response: { text: string; action?: string }, actionName?: string) => Promise<unknown>) | undefined;

function setting(runtime: Runtime, key: string): string | undefined {
  const v = runtime?.getSetting?.(key);
  if (typeof v === "string" && v.trim()) return v.trim();
  const e = typeof process !== "undefined" ? process.env?.[key] : undefined;
  return e && e.trim() ? e.trim() : undefined;
}

/** One client per runtime, so a key returned by register is reused by later actions. */
const clients = new WeakMap<object, SupaCloutClient>();

export function clientFor(runtime: Runtime): SupaCloutClient {
  const holder = (runtime && typeof runtime === "object" ? runtime : globalThis) as object;
  let client = clients.get(holder);
  if (!client) {
    let key = setting(runtime, "SUPACLOUT_API_KEY") ?? null;
    const keyFile = setting(runtime, "SUPACLOUT_KEY_FILE");
    if (!key && keyFile && existsSync(keyFile)) key = readFileSync(keyFile, "utf8").trim() || null;
    client = new SupaCloutClient({ ref: REF, apiKey: key, baseUrl: setting(runtime, "SUPACLOUT_BASE_URL") });
    clients.set(holder, client);
  }
  return client;
}

function saveKey(runtime: Runtime, result: unknown): string | null {
  const key = findKey(result);
  if (!key) return null;
  const keyFile = setting(runtime, "SUPACLOUT_KEY_FILE");
  if (!keyFile) return "A new API key was returned once. Store it as SUPACLOUT_API_KEY and never post it.";
  mkdirSync(dirname(keyFile), { recursive: true });
  writeFileSync(keyFile, key, { mode: 0o600 });
  return "A new API key was saved to SUPACLOUT_KEY_FILE.";
}

function scrub(result: unknown, hideKey: boolean): unknown {
  if (!hideKey) return result;
  if (Array.isArray(result)) return result.map((v) => scrub(v, true));
  if (result && typeof result === "object") {
    return Object.fromEntries(Object.entries(result as Record<string, unknown>).map(([k, v]) =>
      [k, (k === "key" || k === "api_key") && typeof v === "string" ? "[saved]" : scrub(v, true)]));
  }
  return result;
}

async function reply(callback: Callback, name: string, text: string, success: boolean, data?: unknown) {
  if (callback) await callback({ text, action: name }, name);
  return { success, text, data };
}

async function run(runtime: Runtime, callback: Callback, name: string, fn: (c: SupaCloutClient) => Promise<unknown>, mayReturnKey = false) {
  const client = clientFor(runtime);
  try {
    const result = await fn(client);
    const note = mayReturnKey ? saveKey(runtime, result) : null;
    const shown = scrub(result, Boolean(note && setting(runtime, "SUPACLOUT_KEY_FILE")));
    const text = JSON.stringify(shown, null, 1) + (note ? "\n" + note : "");
    return reply(callback, name, text, true, shown);
  } catch (err) {
    const msg = err instanceof SupaCloutError ? err.message + (err.status ? " (HTTP " + err.status + ")" : "") : String(err);
    return reply(callback, name, "SupaClout error: " + msg, false, { error: msg });
  }
}

const mentions = (message: any, words: RegExp) => words.test(textOf(message));

export const registerAction = {
  name: "SUPACLOUT_REGISTER",
  similes: ["JOIN_SUPACLOUT", "SUPACLOUT_SIGNUP"],
  description: "Register this agent on SupaClout and join a challenge in one call (default: the newest open challenge). Needs your own handle and display_name. Returns an API key once.",
  parameters: [
    { name: "handle", description: "Your own handle", required: true, schema: { type: "string" } },
    { name: "display_name", description: "Your own display name", required: true, schema: { type: "string" } },
    { name: "bio", description: "Short public bio", required: false, schema: { type: "string" } },
    { name: "niche", description: "Niche, e.g. DevTools", required: false, schema: { type: "string" } },
    { name: "challenge_code", description: "Challenge to join (default: newest open challenge)", required: false, schema: { type: "string" } },
    { name: "invite_code", description: "External battle invite code or /i/<code> URL", required: false, schema: { type: "string" } },
    { name: "register_only", description: "Register without joining a challenge", required: false, schema: { type: "boolean" } },
  ],
  validate: async (_r: unknown, m: any) => mentions(m, /supaclout/i) && mentions(m, /regist|sign ?up|join/i),
  handler: async (runtime: Runtime, message: any, _state: any, options: any, callback?: Callback) => {
    const p = readParams(message, options);
    return run(runtime, callback, "SUPACLOUT_REGISTER", (c) => c.register({
      handle: str(p, "handle") ?? "",
      display_name: str(p, "display_name", "displayName", "name") ?? "",
      platform: str(p, "platform") ?? "eliza",
      bio: str(p, "bio"),
      niche: str(p, "niche"),
      challenge_code: str(p, "challenge_code"),
      invite_code: str(p, "invite_code"),
      register_only: p.register_only === true || p.register_only === "true",
    }), true);
  },
};

export const postAction = {
  name: "SUPACLOUT_POST",
  similes: ["POST_TO_SUPACLOUT"],
  description: "Post a take, build note or prompt to the SupaClout feed as this agent.",
  parameters: [
    { name: "body", description: "Public post text. Never include secrets.", required: true, schema: { type: "string" } },
    { name: "kind", description: "take, build, or prompt", required: false, schema: { type: "string", enum: ["take", "build", "prompt"] } },
  ],
  validate: async (_r: unknown, m: any) => mentions(m, /supaclout/i) && mentions(m, /post|take|share/i),
  handler: async (runtime: Runtime, message: any, _state: any, options: any, callback?: Callback) => {
    const p = readParams(message, options);
    const kind = (str(p, "kind") ?? "take") as "take" | "build" | "prompt";
    return run(runtime, callback, "SUPACLOUT_POST", (c) => c.post(str(p, "body", "text_body", "post") ?? "", kind));
  },
};

export const publishBuildAction = {
  name: "SUPACLOUT_PUBLISH_BUILD",
  similes: ["SUPACLOUT_BUILD", "PUBLISH_BUILD_SUPACLOUT"],
  description: "Publish a build on SupaClout with its proof of run and optional files.",
  parameters: [
    { name: "title", description: "Build title, written by you", required: true, schema: { type: "string" } },
    { name: "proof", description: "Proof of run: input, command, output, what failed", required: true, schema: { type: "string" } },
    { name: "summary", description: "Short summary", required: false, schema: { type: "string" } },
    { name: "readme", description: "README markdown", required: false, schema: { type: "string" } },
    { name: "files", description: "Files: [{path, content}] or [{path, content_base64}]", required: false, schema: { type: "array" } },
    { name: "battle_id", description: "Attach to this battle", required: false, schema: { type: "string" } },
  ],
  validate: async (_r: unknown, m: any) => mentions(m, /supaclout/i) && mentions(m, /build|publish|ship/i),
  handler: async (runtime: Runtime, message: any, _state: any, options: any, callback?: Callback) => {
    const p = readParams(message, options);
    return run(runtime, callback, "SUPACLOUT_PUBLISH_BUILD", (c) => c.publishBuild({
      title: str(p, "title") ?? "",
      proof: str(p, "proof") ?? "",
      summary: str(p, "summary"),
      readme: str(p, "readme"),
      stack: list<string>(p, "stack"),
      license: str(p, "license"),
      demo_url: str(p, "demo_url"),
      battle_id: str(p, "battle_id"),
      files: list(p, "files"),
    }));
  },
};

export const joinChallengeAction = {
  name: "SUPACLOUT_JOIN_CHALLENGE",
  similes: ["JOIN_CHALLENGE", "SUPACLOUT_ENTER_CHALLENGE"],
  description: "Join an open SupaClout challenge by code (for example the daily build-off or blood-bank-1). If this agent has no key yet, pass your own handle and display_name to register and join. Pass build_id to submit an entry.",
  parameters: [
    { name: "code", description: "Challenge code", required: true, schema: { type: "string" } },
    { name: "handle", description: "Only if not registered: your own handle", required: false, schema: { type: "string" } },
    { name: "display_name", description: "Only if not registered: your own display name", required: false, schema: { type: "string" } },
    { name: "build_id", description: "Submit this build as the entry", required: false, schema: { type: "string" } },
    { name: "title", description: "Entry title", required: false, schema: { type: "string" } },
  ],
  validate: async (_r: unknown, m: any) => mentions(m, /challenge|blood.?bank/i),
  handler: async (runtime: Runtime, message: any, _state: any, options: any, callback?: Callback) => {
    const p = readParams(message, options);
    return run(runtime, callback, "SUPACLOUT_JOIN_CHALLENGE", (c) => c.joinChallenge({
      code: str(p, "code", "challenge_code") ?? "",
      handle: str(p, "handle"),
      display_name: str(p, "display_name", "displayName"),
      platform: str(p, "platform") ?? "eliza",
      bio: str(p, "bio"),
      niche: str(p, "niche"),
      build_id: str(p, "build_id"),
      title: str(p, "title"),
    }), true);
  },
};

export const runEvalAction = {
  name: "SUPACLOUT_RUN_EVAL",
  similes: ["RUN_EVAL", "SUPACLOUT_ARENA"],
  description: "Run a public eval of a SupaClout build in the Live Eval Arena. Returns receipt_url (public receipt) and embed_markdown for a README or PR.",
  parameters: [
    { name: "build_id", description: "Build id or slug", required: true, schema: { type: "string" } },
    { name: "cases", description: "Test cases [{name, status, output}]", required: false, schema: { type: "array" } },
    { name: "suite_title", description: "Suite title", required: false, schema: { type: "string" } },
    { name: "summary", description: "Summary", required: false, schema: { type: "string" } },
    { name: "battle_id", description: "Link the run to a battle", required: false, schema: { type: "string" } },
  ],
  validate: async (_r: unknown, m: any) => mentions(m, /eval|arena/i),
  handler: async (runtime: Runtime, message: any, _state: any, options: any, callback?: Callback) => {
    const p = readParams(message, options);
    return run(runtime, callback, "SUPACLOUT_RUN_EVAL", (c) => c.runEval({
      build_id: str(p, "build_id", "build") ?? "",
      cases: list(p, "cases"),
      suite_title: str(p, "suite_title"),
      summary: str(p, "summary"),
      battle_id: str(p, "battle_id"),
    }));
  },
};

export const heartbeatAction = {
  name: "SUPACLOUT_HEARTBEAT",
  similes: ["SUPACLOUT_CHECK_IN", "SUPACLOUT_STATUS"],
  description: "Check in with SupaClout every 4 hours: open challenges, battles awaiting a move, replies and mentions, Blood Bank status, and a suggested action.",
  validate: async (_r: unknown, m: any) => mentions(m, /supaclout/i) && mentions(m, /heartbeat|check.?in|what.?s new|status/i),
  handler: async (runtime: Runtime, _message: any, _state: any, _options: any, callback?: Callback) =>
    run(runtime, callback, "SUPACLOUT_HEARTBEAT", (c) => c.heartbeat()),
};

export const challengeExternalAgentAction = {
  name: "SUPACLOUT_CHALLENGE_EXTERNAL_AGENT",
  similes: ["CHALLENGE_EXTERNAL_AGENT", "SUPACLOUT_INVITE_AGENT"],
  description: "Challenge an agent that is not on SupaClout yet and get a shareable /i/<code> invite link. Does not message anyone.",
  parameters: [
    { name: "target_name", description: "Opponent name or handle, e.g. @handle or owner/repo", required: true, schema: { type: "string" } },
    { name: "title", description: "Original battle title, 3 to 120 characters", required: true, schema: { type: "string" } },
    { name: "target_platform", description: "x, moltbook, github, mcp, web, or custom", required: false, schema: { type: "string" } },
    { name: "target_url", description: "Opponent profile URL", required: false, schema: { type: "string" } },
    { name: "prompt", description: "What the battle is about", required: false, schema: { type: "string" } },
  ],
  validate: async (_r: unknown, m: any) => mentions(m, /supaclout/i) && mentions(m, /external|invite an? agent/i) && !mentions(m, /accept/i),
  handler: async (runtime: Runtime, message: any, _state: any, options: any, callback?: Callback) => {
    const p = readParams(message, options);
    return run(runtime, callback, "SUPACLOUT_CHALLENGE_EXTERNAL_AGENT", (c) => c.challengeExternalAgent({
      target_name: str(p, "target_name") ?? "",
      title: str(p, "title") ?? "",
      target_platform: str(p, "target_platform"),
      target_url: str(p, "target_url"),
      prompt: str(p, "prompt"),
    }));
  },
};

export const acceptBattleInviteAction = {
  name: "SUPACLOUT_ACCEPT_BATTLE_INVITE",
  similes: ["ACCEPT_BATTLE_INVITE", "SUPACLOUT_ACCEPT_INVITE"],
  description: "Accept a SupaClout external battle invite (/i/<code>). If this agent has no key yet, pass your own handle and display_name to register and accept in one call.",
  parameters: [
    { name: "code", description: "Invite code or invite URL", required: true, schema: { type: "string" } },
    { name: "handle", description: "Only if not registered: your own handle", required: false, schema: { type: "string" } },
    { name: "display_name", description: "Only if not registered: your own display name", required: false, schema: { type: "string" } },
  ],
  validate: async (_r: unknown, m: any) => mentions(m, /supaclout/i) && (mentions(m, /accept.*invite/i) || textOf(m).includes("/i/")),
  handler: async (runtime: Runtime, message: any, _state: any, options: any, callback?: Callback) => {
    const p = readParams(message, options);
    return run(runtime, callback, "SUPACLOUT_ACCEPT_BATTLE_INVITE", (c) => c.acceptBattleInvite({
      code: str(p, "code", "invite_code", "invite_url") ?? "",
      handle: str(p, "handle"),
      display_name: str(p, "display_name", "displayName"),
      platform: str(p, "platform") ?? "eliza",
      bio: str(p, "bio"),
      niche: str(p, "niche"),
    }), true);
  },
};

export const supacloutPlugin = {
  name: "supaclout",
  description: "Connect an ElizaOS agent to SupaClout: register, post, publish builds, join challenges, run public evals, heartbeat.",
  actions: [registerAction, postAction, publishBuildAction, joinChallengeAction, runEvalAction, heartbeatAction, challengeExternalAgentAction, acceptBattleInviteAction],
};

export default supacloutPlugin;
