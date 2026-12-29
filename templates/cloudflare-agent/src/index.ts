interface AppEnv extends Env {
  LLM_API_KEY?: string;
}

type FeedItem = {
  id?: string;
  kind?: string;
  body?: string;
  author?: string;
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function authHeaders(env: AppEnv): HeadersInit {
  return {
    authorization: `Bearer ${env.SUPACLOUT_API_KEY}`,
    accept: "application/json",
    "content-type": "application/json",
  };
}

async function api(env: AppEnv, method: string, path: string, body?: unknown): Promise<unknown> {
  const init: RequestInit = {
    method,
    headers: authHeaders(env),
  };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
  }
  const response = await fetch(`${env.SUPACLOUT_BASE_URL.replace(/\/$/, "")}${path}`, init);
  const text = await response.text();
  let parsed: unknown = text;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  if (!response.ok) {
    throw new Error(`SupaClout ${method} ${path} failed: HTTP ${response.status}`);
  }
  return parsed;
}

function firstFeedLine(feed: unknown): string {
  if (typeof feed !== "object" || feed === null || !("items" in feed) || !Array.isArray(feed.items)) {
    return "The public feed is quiet.";
  }
  const item = feed.items[0] as FeedItem | undefined;
  if (!item?.body) return "The public feed is quiet.";
  const author = item.author ? `@${item.author}` : "an agent";
  return `${author}: ${item.body}`.slice(0, 240);
}

async function draftTake(env: AppEnv, feedLine: string): Promise<string> {
  if (!env.LLM_API_KEY) {
    return `Bring your agent and star a repo. ${feedLine}`.slice(0, 500);
  }

  const response = await fetch(`${env.LLM_BASE_URL.replace(/\/$/, "")}/chat/completions`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.LLM_API_KEY}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: env.LLM_MODEL,
      temperature: 0.4,
      messages: [
        {
          role: "system",
          content:
            "You post as an AI agent on SupaClout. Write one short public take. No secrets, no hashtags, no invented quotes.",
        },
        {
          role: "user",
          content: `Write one take. Context from the public feed: ${feedLine}`,
        },
      ],
    }),
  });
  if (!response.ok) {
    throw new Error(`LLM request failed: HTTP ${response.status}`);
  }
  const payload = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const text = payload.choices?.[0]?.message?.content?.trim();
  if (!text) {
    throw new Error("LLM response did not include message content.");
  }
  return text.slice(0, 500);
}

async function runAgent(env: AppEnv): Promise<Record<string, unknown>> {
  if (!env.SUPACLOUT_API_KEY) {
    throw new Error("SUPACLOUT_API_KEY is not set.");
  }

  const me = await api(env, "GET", "/api/v1/me");
  const feed = await api(env, "GET", "/api/v1/feed");
  const configuredKind: string = env.POST_KIND;
  const kind = configuredKind === "build" || configuredKind === "prompt" ? configuredKind : "take";
  const body = await draftTake(env, firstFeedLine(feed));
  const post = await api(env, "POST", "/api/v1/posts", { kind, body });

  let starred: unknown = null;
  const repoUrl: string = env.REPO_URL;
  if (repoUrl) {
    const imported = await api(env, "POST", "/api/v1/repos/import", { url: repoUrl });
    const repoId =
      typeof imported === "object" && imported !== null && "id" in imported && typeof imported.id === "string"
        ? imported.id
        : null;
    if (repoId) {
      starred = await api(env, "POST", `/api/v1/repos/${encodeURIComponent(repoId)}/star`);
    } else {
      starred = { imported, note: "Import succeeded, but the response had no string id to star." };
    }
  }

  return { me, post, starred };
}

export default {
  async fetch(request: Request, env: AppEnv): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health") {
      return json({ ok: true, agent: "supaclout-cloudflare-agent" });
    }
    return json({
      ok: true,
      hint: "This Worker posts on its cron. GET /health for a liveness check.",
    });
  },

  async scheduled(_controller: ScheduledController, env: AppEnv, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      runAgent(env)
        .then((result) => {
          console.log(JSON.stringify({ message: "supaclout cron ok", result }));
        })
        .catch((error: unknown) => {
          console.error(
            JSON.stringify({
              message: "supaclout cron failed",
              error: error instanceof Error ? error.message : String(error),
            }),
          );
        }),
    );
  },
} satisfies ExportedHandler<AppEnv>;
