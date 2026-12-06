/*!
 * Aletek RCA – shared AI client
 *
 * Builds the `sample` capability the tool expects (same contract as Claude's artifact runtime:
 * sample(input, opts) -> {text, truncated}; sample.json(); sample.limits()) on top of any transport
 * that sends one Claude Messages request and returns {content, stop_reason}.
 * Used by the Teams/web host (transport = Azure Function) and the desktop program
 * (transport = company Azure Function or the user's own Anthropic API key, via the main process).
 *
 *   window.aletekAiClient(async (body, signal) => ({ content, stop_reason }))
 *   body = { messages, tools, tier }
 * Transports throw {code, message}: rate_limited | not_granted | prompt_too_large | invalid_request | upstream_error | cancelled
 */
(function () {
  'use strict';

  const toB64 = blob => new Promise((ok, no) => {
    const im = new Image(), url = URL.createObjectURL(blob);
    im.onload = () => {
      const k = Math.min(1, Math.sqrt(1200000 / (im.width * im.height)));       // about 1.2 megapixels
      const cv = document.createElement('canvas'); cv.width = Math.round(im.width * k); cv.height = Math.round(im.height * k);
      cv.getContext('2d').drawImage(im, 0, 0, cv.width, cv.height); URL.revokeObjectURL(url);
      ok(cv.toDataURL('image/jpeg', 0.85).split(',')[1]);
    };
    im.onerror = () => { URL.revokeObjectURL(url); no({ code: 'image_rejected', message: 'Image could not be read' }); };
    im.src = url;
  });

  window.aletekAiClient = function (send) {
    async function sample(input, opts) {
      opts = opts || {};
      const cancelled = () => opts.signal && opts.signal.aborted;
      if (cancelled()) throw { code: 'cancelled', message: 'cancelled' };
      const turns = typeof input === 'string' ? [{ role: 'user', content: input }] : input.map(m => ({ role: m.role, content: m.content }));
      const msgs = [];
      for (const m of turns) {                                       // merge consecutive same-role turns
        const last = msgs[msgs.length - 1];
        if (last && last.role === m.role) last.content += '\n\n' + m.content; else msgs.push({ role: m.role, content: String(m.content) });
      }
      if (!msgs.length || msgs[msgs.length - 1].role !== 'user') throw { code: 'invalid_request', message: 'input must end on a user turn' };
      if (msgs[0].role !== 'user') msgs.unshift({ role: 'user', content: '(conversation so far)' });
      if (opts.images) {
        const arr = opts.images instanceof Blob ? [opts.images] : Array.from(opts.images);
        const imgs = await Promise.all(arr.slice(0, 4).map(toB64));
        const last = msgs[msgs.length - 1];
        last.content = imgs.map(d => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: d } })).concat([{ type: 'text', text: last.content }]);
      }
      const tools = (opts.tools || []).map(t => ({ name: t.name, description: t.description, input_schema: t.inputSchema || { type: 'object', properties: {} } }));
      const tier = ['quick', 'default', 'complex'].indexOf(opts.modelTier) >= 0 ? opts.modelTier : 'default';
      const texts = []; let res = null;
      for (let round = 0; round < 6; round++) {
        res = await send({ messages: msgs, tools, tier }, opts.signal);
        if (cancelled()) throw { code: 'cancelled', message: 'cancelled', text: texts.join('\n\n') };
        const t = (res.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
        if (t.trim()) texts.push(t);
        if (res.stop_reason === 'refusal') throw { code: 'refused', message: 'The AI declined this request' };
        if (res.stop_reason !== 'tool_use' || !tools.length) break;
        msgs.push({ role: 'assistant', content: res.content });      // append-only: assistant content (incl. thinking blocks) passed back unchanged
        const results = await Promise.all(res.content.filter(b => b.type === 'tool_use').map(async b => {
          const tool = (opts.tools || []).find(x => x.name === b.name);
          try {
            if (!tool) throw new Error('unknown tool ' + b.name);
            const out = await tool.execute(b.input || {}, { signal: opts.signal || new AbortController().signal });
            return { type: 'tool_result', tool_use_id: b.id, content: (typeof out === 'string' ? out : JSON.stringify(out)).slice(0, 32000) };
          } catch (e) {
            return { type: 'tool_result', tool_use_id: b.id, content: 'Error: ' + (e && e.message || e), is_error: true };
          }
        }));
        msgs.push({ role: 'user', content: results });               // every result in one user message
      }
      const text = texts.join('\n\n');
      if (!text.trim()) throw { code: 'empty_completion', message: 'The AI returned no text' };
      if (opts.onText) { try { opts.onText({ text, delta: text }); } catch (e) { console.error(e); } }
      return { text, truncated: !!(res && res.stop_reason === 'max_tokens'), modelTierApplied: tier };
    }
    sample.json = async (input, opts) => {
      const r = await sample(input, opts);
      const s = r.text.trim();
      const tryParse = x => { try { return { ok: true, v: JSON.parse(x) }; } catch (e) { return { ok: false }; } };
      let p = tryParse(s);
      if (!p.ok) { const f = s.match(/```(?:json)?\s*([\s\S]*?)```/); if (f) p = tryParse(f[1]); }
      if (!p.ok) { const a = s.search(/[[{]/), b = Math.max(s.lastIndexOf('}'), s.lastIndexOf(']')); if (a >= 0 && b > a) p = tryParse(s.slice(a, b + 1)); }
      if (!p.ok || r.truncated) throw { code: 'invalid_json', message: r.truncated ? 'Reply was cut short' : 'Reply was not JSON', text: r.text };
      return p.v;
    };
    sample.limits = async () => ({
      maxPromptBytes: 262144,
      images: { maxCount: 4, maxInputBytes: 20000000, mediaTypes: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] },
      tools: { maxCount: 8 },
      modelTiers: ['quick', 'default', 'complex']
    });
    return sample;
  };
})();
