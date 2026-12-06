// The Supabase AI function (supabase/functions/ncm-ai/index.ts) run in Node with fakes: no key, no network.
import { register } from 'node:module';
import test from 'node:test';
import assert from 'node:assert/strict';

// Node can't load Deno's "npm:" imports; point the SDK import at a stub (the tests inject their own client).
register('data:text/javascript,' + encodeURIComponent(`
export async function resolve(spec, ctx, next) {
  if (spec.startsWith('npm:@anthropic-ai/sdk')) return { url: 'data:text/javascript,export default class {}', shortCircuit: true };
  return next(spec, ctx);
}`));
const { makeHandler } = await import('../supabase/functions/ncm-ai/index.ts');

const URL_ = 'https://proj.supabase.co';
function setup({ env = {}, user = { email: 'me@example.com' }, create } = {}) {
  const calls = [];
  const client = {
    beta: { messages: { create: async (p) => { calls.push(p); return create ? create(p) : { content: [{ type: 'text', text: 'Draft' }], stop_reason: 'end_turn', model: p.model }; } } },
    messages: { create: async (p) => { calls.push({ ...p, plain: true }); return { content: [{ type: 'text', text: 'Plain' }], stop_reason: 'end_turn', model: p.model }; } },
  };
  const fakeFetch = async (url, init) => {
    assert.equal(url, URL_ + '/auth/v1/user');
    return init.headers.authorization === 'Bearer good' && user ? new Response(JSON.stringify(user)) : new Response('{}', { status: 401 });
  };
  const allEnv = { SUPABASE_URL: URL_, ANTHROPIC_API_KEY: 'sk-test', ...env };
  const h = makeHandler({ env: (k) => allEnv[k], fetch: fakeFetch, anthropic: () => client });
  const post = (body, token = 'good') => h(new Request('https://x/functions/v1/ncm-ai', { method: 'POST', headers: { authorization: 'Bearer ' + token, apikey: 'pk', 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) }));
  return { h, post, calls };
}
const msgs = [{ role: 'user', content: 'Suggest a containment action' }];

test('signed-in user gets Claude Opus 5.5 with effort from the tier; app cannot pick the model', async () => {
  const { post, calls } = setup();
  const r = await post({ messages: msgs, tier: 'complex', model: 'something-else', max_tokens: 999999 });
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.content[0].text, 'Draft');
  assert.equal(calls[0].model, 'claude-opus-5-5');
  assert.deepEqual(calls[0].output_config, { effort: 'high' });
  assert.equal(calls[0].max_tokens, 16000);
  assert.deepEqual(calls[0].betas, ['server-side-fallback-2026-07-01']);
  assert.equal(calls[0].fallbacks, 'default');
  assert.equal(r.headers.get('access-control-allow-origin'), '*');
});

test('quick tier and tools are passed through', async () => {
  const { post, calls } = setup();
  await post({ messages: msgs, tier: 'quick', tools: [{ name: 't', input_schema: { type: 'object' } }] });
  assert.equal(calls[0].max_tokens, 4000);
  assert.deepEqual(calls[0].output_config, { effort: 'low' });
  assert.equal(calls[0].tools.length, 1);
});

test('no sign-in, or a bad token, is refused before Claude is called', async () => {
  const { h, post, calls } = setup();
  assert.equal((await h(new Request('https://x', { method: 'POST', body: '{}' }))).status, 401);
  assert.equal((await post({ messages: msgs }, 'bad')).status, 401);
  assert.equal(calls.length, 0);
});

test('ALLOWED_EMAILS limits who can use it', async () => {
  const { post, calls } = setup({ env: { ALLOWED_EMAILS: 'boss@aletek.com.au, ME@example.com' } });
  assert.equal((await post({ messages: msgs })).status, 200);
  const other = setup({ env: { ALLOWED_EMAILS: 'boss@aletek.com.au' } });
  const r = await other.post({ messages: msgs });
  assert.equal(r.status, 403);
  assert.equal(other.calls.length, 0);
  assert.equal(calls.length, 1);
});

test('missing key, bad JSON, empty messages and CORS preflight', async () => {
  assert.equal((await setup({ env: { ANTHROPIC_API_KEY: '' } }).post({ messages: msgs })).status, 503);
  assert.equal((await setup().post('{nope')).status, 400);
  assert.equal((await setup().post({ messages: [] })).status, 400);
  const pre = await setup().h(new Request('https://x', { method: 'OPTIONS' }));
  assert.equal(pre.status, 204);
  assert.match(pre.headers.get('access-control-allow-headers'), /authorization/);
});

test('API errors map to codes the app understands', async () => {
  const err = (status) => setup({ create: () => { throw Object.assign(new Error('x'), { status }); } });
  assert.equal((await (await err(429).post({ messages: msgs })).json()).code, 'rate_limited');
  assert.equal((await (await err(401).post({ messages: msgs })).json()).code, 'upstream_error');
  // a server that doesn't know the fallback beta: retried without it
  const { post, calls } = setup({ create: () => { throw Object.assign(new Error('unknown field fallbacks'), { status: 400 }); } });
  const j = await (await post({ messages: msgs })).json();
  assert.equal(j.content[0].text, 'Plain');
  assert.equal(calls[1].plain, true);
  assert.equal(calls[1].fallbacks, undefined);
});
