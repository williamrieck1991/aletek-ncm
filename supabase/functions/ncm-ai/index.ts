// Aletek NCM – AI relay (Supabase Edge Function "ncm-ai").
// The Anthropic API key lives only here, as the secret ANTHROPIC_API_KEY. The app sends
// { messages, tools, tier } with the user's Supabase sign-in; this checks the sign-in, picks the
// model, effort and token limit itself (the app can't choose them), and returns { content, stop_reason, model }.
//
// Secrets (Supabase → Edge Functions → Secrets):
//   ANTHROPIC_API_KEY  required – from console.anthropic.com → API keys
//   ALLOWED_EMAILS     optional – comma-separated; if set, only these signed-in users can use the AI
import Anthropic from "npm:@anthropic-ai/sdk@1";

const MODEL = "claude-opus-5-5";
const EFFORT: Record<string, string> = { quick: "low", default: "medium", complex: "high" };
const MAX_TOKENS: Record<string, number> = { quick: 4000, default: 16000, complex: 16000 };
const MAX_BODY = 8 * 1024 * 1024; // up to 4 photos plus the record

const CORS = {
  "Access-Control-Allow-Origin": "*", // sign-in is a bearer token, not a cookie
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const fail = (status: number, code: string, error: string) => reply(status, { code, error });

type Env = (k: string) => string | undefined;
type Deps = { env: Env; fetch: typeof fetch; anthropic: (apiKey: string) => any };

/** The request handler, separate from Deno.serve so it can be tested with fakes. */
export function makeHandler({ env, fetch: f, anthropic }: Deps) {
  let client: any = null;
  return async (req: Request): Promise<Response> => {
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    if (req.method !== "POST") return fail(405, "invalid_request", "POST only");

    // 1. who is calling: ask Supabase Auth to vouch for the bearer token
    const auth = req.headers.get("authorization") || "";
    const apikey = req.headers.get("apikey") || env("SUPABASE_ANON_KEY") || "";
    const base = (env("SUPABASE_URL") || "").replace(/\/+$/, "");
    if (!/^Bearer\s+\S+/.test(auth) || !base) return fail(401, "not_granted", "Sign in to cloud sync to use the AI.");
    let user: { email?: string } | null = null;
    try {
      const r = await f(`${base}/auth/v1/user`, { headers: { authorization: auth, apikey } });
      if (r.ok) user = await r.json();
    } catch { /* treated as not signed in */ }
    if (!user) return fail(401, "not_granted", "Your sign-in has expired. Sign in again in Backup and sync.");
    const allowed = (env("ALLOWED_EMAILS") || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
    if (allowed.length && !allowed.includes(String(user.email || "").toLowerCase())) {
      return fail(403, "not_granted", "This account isn't allowed to use the AI.");
    }

    // 2. what they asked for
    const raw = await req.text();
    if (raw.length > MAX_BODY) return fail(413, "prompt_too_large", "Too much to send to the AI at once. Try fewer photos.");
    let body: { messages?: unknown; tools?: unknown; tier?: string };
    try { body = JSON.parse(raw); } catch { return fail(400, "invalid_request", "Bad request"); }
    if (!Array.isArray(body.messages) || !body.messages.length) return fail(400, "invalid_request", "No messages");
    const tier = body.tier && EFFORT[body.tier] ? body.tier : "default";
    const tools = Array.isArray(body.tools) && body.tools.length ? body.tools : undefined;

    // 3. ask Claude
    const key = env("ANTHROPIC_API_KEY");
    if (!key) return fail(503, "not_granted", "The AI isn't set up yet: add ANTHROPIC_API_KEY in Supabase.");
    client ??= anthropic(key);
    const params: Record<string, unknown> = {
      model: MODEL,
      max_tokens: MAX_TOKENS[tier],
      output_config: { effort: EFFORT[tier] }, // Opus 5.5 always thinks adaptively; effort sets how hard
      messages: body.messages,
      ...(tools ? { tools } : {}),
    };
    try {
      let msg;
      try {
        // if Opus 5.5 declines on safety grounds, the API retries on a suitable model itself
        msg = await client.beta.messages.create({ ...params, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" });
      } catch (e: any) {
        if (e?.status === 400 && /fallback/i.test(String(e?.message))) msg = await client.messages.create(params);
        else throw e;
      }
      return reply(200, { content: msg.content, stop_reason: msg.stop_reason, model: msg.model });
    } catch (e: any) {
      const s = e?.status;
      if (s === 429 || s === 529) return fail(429, "rate_limited", "The AI is busy. Try again in a minute.");
      if (s === 401 || s === 403) return fail(502, "upstream_error", "The Anthropic API key was rejected. Check ANTHROPIC_API_KEY in Supabase.");
      if (s === 413) return fail(413, "prompt_too_large", "Too much to send to the AI at once.");
      if (s === 400) return fail(400, "invalid_request", String(e?.message || "The AI rejected the request"));
      console.error(e);
      return fail(502, "upstream_error", "The AI couldn't be reached. Try again.");
    }
  };
}

if ((globalThis as any).Deno?.serve) {
  const D = (globalThis as any).Deno;
  D.serve(makeHandler({ env: (k) => D.env.get(k), fetch, anthropic: (apiKey) => new Anthropic({ apiKey }) }));
}
