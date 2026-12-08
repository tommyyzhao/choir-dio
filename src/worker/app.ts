import type { Context } from "hono";
import { Hono } from "hono/tiny";
import type {
  BamlRuntime,
  ClaimRunsBody,
  PublishPayload,
  RunSubmissionBody,
} from "../shared/baml.js";
import { ChoirAuth, type EmailSender } from "./auth.js";
import { HttpError, type WorkerEnv } from "./contracts.js";
import { ChoirRepository } from "./storage.js";

export interface WorkerAppDeps {
  emailSender?: EmailSender;
  oauthFetch?: (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ) => Promise<Response>;
  baml?: BamlRuntime;
  cache?: Cache;
  now?: () => Date;
}

type AppContext = Context<{ Bindings: WorkerEnv }>;

function getWaitUntil(c: AppContext): (promise: Promise<unknown>) => void {
  try {
    const ctx = c.executionCtx;
    return (promise) => ctx.waitUntil(promise);
  } catch {
    return (promise) => {
      void promise;
    };
  }
}

async function readJsonBody<T>(c: AppContext): Promise<T> {
  try {
    return (await c.req.json()) as T;
  } catch {
    throw new HttpError(400, "Invalid JSON request body");
  }
}

export function createApp(deps: WorkerAppDeps = {}): Hono<{ Bindings: WorkerEnv }> {
  const app = new Hono<{ Bindings: WorkerEnv }>();

  const repoFor = (env: WorkerEnv) =>
    new ChoirRepository({
      db: env.DB,
      bucket: env.BUCKET,
      cache: deps.cache,
      baml: deps.baml,
      serviceTimeZone: env.SERVICE_TIMEZONE,
      sundayRolloverHour: env.SERVICE_ROLLOVER_HOUR,
      now: deps.now,
    });

  const authFor = (env: WorkerEnv) =>
    new ChoirAuth({
      db: env.DB,
      emailSender: deps.emailSender,
      oauthFetch: deps.oauthFetch,
    });

  app.onError((err, c) => {
    if (err instanceof HttpError) {
      const headers = new Headers({
        "Content-Type": "application/json; charset=utf-8",
      });
      if (err.headers) {
        for (const [key, value] of Object.entries(err.headers)) {
          headers.set(key, value);
        }
      }
      return new Response(
        JSON.stringify({
          error: err.message,
          ...(err.details ?? {}),
        }),
        {
          status: err.status,
          headers,
        },
      );
    }

    console.error("[choir-dio][worker] unhandled error", err);
    return c.json({ error: "Internal server error" }, 500);
  });

  app.get("/api/health", async (c) => {
    const health = await repoFor(c.env).getHealth();
    const rev = c.env.BUILD_SHA?.trim();
    return c.json(rev ? { ...health, rev } : health, health.ok ? 200 : 503, {
      "Cache-Control": "no-store",
    });
  });

  app.get("/api/home", async (c) => {
    const rawJson = await repoFor(c.env).getHome(getWaitUntil(c));
    return new Response(rawJson, {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  });

  app.get("/api/songs", async (c) => {
    const query = c.req.query("q") ?? "";
    const result = await repoFor(c.env).searchSongs(query);
    return c.json(result, 200, {
      "Cache-Control": "no-store",
    });
  });

  app.get("/api/songs/:slug", async (c) => {
    const slug = c.req.param("slug");
    const ifNoneMatch = c.req.header("If-None-Match");
    const result = await repoFor(c.env).getSongDetail(slug, ifNoneMatch, getWaitUntil(c));
    if (!result) {
      return c.json({ error: `Song not found: ${slug}` }, 404);
    }

    const headers = {
      "Cache-Control": "public, max-age=300, stale-while-revalidate=3600",
      ETag: result.etag,
    };

    if (result.notModified || !result.rawJson) {
      return new Response(null, { status: 304, headers });
    }

    return new Response(result.rawJson, {
      status: 200,
      headers: {
        ...headers,
        "Content-Type": "application/json; charset=utf-8",
      },
    });
  });

  app.post("/api/runs", async (c) => {
    const body = await readJsonBody<RunSubmissionBody>(c);
    const user = await authFor(c.env).resolveSessionUser(c.req.raw);
    const result = await repoFor(c.env).recordRun(body, user?.id ?? null, getWaitUntil(c));
    return c.json(result, 201, {
      "Cache-Control": "no-store",
    });
  });

  app.get("/api/me", async (c) => {
    const me = await authFor(c.env).getMeForRequest(c.req.raw);
    return c.json(me, 200, {
      "Cache-Control": "no-store",
    });
  });

  app.patch("/api/me", async (c) => {
    const auth = authFor(c.env);
    const user = await auth.resolveSessionUser(c.req.raw);
    if (!user) {
      return c.json({ error: "Authentication required" }, 401);
    }
    const body = await readJsonBody<{ preferred_part?: unknown; display_name?: unknown }>(c);
    const updated = await auth.updateMe(user, body);
    return c.json(updated, 200, {
      "Cache-Control": "no-store",
    });
  });

  app.post("/api/me/claim", async (c) => {
    const auth = authFor(c.env);
    const user = await auth.resolveSessionUser(c.req.raw);
    if (!user) {
      return c.json({ error: "Authentication required" }, 401);
    }
    const body = await readJsonBody<ClaimRunsBody>(c);
    const claimed = await auth.claimRuns(user, body);
    return c.json(claimed, 200, {
      "Cache-Control": "no-store",
    });
  });

  app.get("/api/auth/google", async (c) => {
    const { redirectUrl, stateCookie } = await authFor(c.env).startGoogleOAuth(c.req.url, c.env);
    const headers = new Headers({
      Location: redirectUrl,
      "Cache-Control": "no-store",
    });
    headers.append("Set-Cookie", stateCookie);
    return new Response(null, { status: 302, headers });
  });

  app.get("/api/auth/google/callback", async (c) => {
    const { redirectTo, sessionCookie, clearOAuthCookie } = await authFor(
      c.env,
    ).completeGoogleOAuth(c.req.raw, c.env);
    const headers = new Headers({
      Location: redirectTo,
      "Cache-Control": "no-store",
    });
    headers.append("Set-Cookie", sessionCookie);
    headers.append("Set-Cookie", clearOAuthCookie);
    return new Response(null, { status: 302, headers });
  });

  app.post("/api/auth/email/start", async (c) => {
    const body = await readJsonBody<{ email?: unknown }>(c);
    const result = await authFor(c.env).startEmailOtp(body, c.req.url, c.env);
    return c.json(result, 200, {
      "Cache-Control": "no-store",
    });
  });

  app.post("/api/auth/email/verify", async (c) => {
    const body = await readJsonBody<{
      email?: unknown;
      code?: unknown;
      anon_client_id?: unknown;
    }>(c);
    const { body: result, sessionCookie } = await authFor(c.env).verifyEmailOtp(body);
    return c.json(result, 200, {
      "Set-Cookie": sessionCookie,
      "Cache-Control": "no-store",
    });
  });

  app.post("/api/auth/logout", async (c) => {
    const { ok, clearSessionCookie } = await authFor(c.env).logout(c.req.raw);
    return c.json({ ok }, 200, {
      "Set-Cookie": clearSessionCookie,
      "Cache-Control": "no-store",
    });
  });

  app.post("/api/admin/publish", async (c) => {
    await authFor(c.env).requireAdminToken(c.req.raw, c.env);
    const payload = await readJsonBody<PublishPayload>(c);
    const result = await repoFor(c.env).publishService(payload);
    return c.json(result, 200, {
      "Cache-Control": "no-store",
    });
  });

  app.all("/api/*", (c) => c.json({ error: "API route not found" }, 404));

  app.get("/samples/*", async (c) => {
    const response = await repoFor(c.env).serveSample(c.req.raw, c.env.ASSETS, getWaitUntil(c));
    if (response) {
      return response;
    }
    return c.json({ error: "Sample asset not found" }, 404);
  });

  app.all("*", async (c) => {
    if (c.env.ASSETS) {
      const assetRes = await c.env.ASSETS.fetch(c.req.raw);
      const contentType = assetRes.headers.get("Content-Type") ?? "";
      if (assetRes.ok && !contentType.includes("text/html")) {
        return assetRes;
      }
    }
    return c.json({ error: "Not found" }, 404);
  });

  return app;
}
