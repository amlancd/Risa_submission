// Scripted stand-in for NVIDIA's OpenAI-compatible /chat/completions endpoint, used only for
// local tests. It enforces the protocol rules the proxy and the chat loop must get right:
// bearer key, stream:false, tool definitions in OpenAI form, the reasoning flags, and every
// tool result tied by tool_call_id to a call the assistant actually made.
import { createServer } from 'node:http';
import { appendFileSync, writeFileSync } from 'node:fs';
const LOG = process.env.MOCK_LOG || new URL('./mock-log.jsonl', import.meta.url).pathname;
writeFileSync(LOG, '');
let n = 0, flaky = 0;
const reply = (message, finish_reason) => ({ id: `cmpl-${++n}`, choices: [{ index: 0, message: { role: 'assistant', ...message }, finish_reason }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
const call = (name, args) => reply({ content: null, reasoning_content: 'thinking...', tool_calls: [{ id: `call_${n + 1}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, 'tool_calls');
const text = (t) => reply({ content: t }, 'stop');
createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c);
  const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
  const send = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  const bad = (detail) => send(422, { type: 'urn:nvcf-worker-service:problem-details:unprocessable-entity', title: 'Unprocessable Entity', status: 422, detail });
  const msgs = body.messages || [];
  appendFileSync(LOG, JSON.stringify({ url: req.url, model: body.model, stream: body.stream, kwargs: body.chat_template_kwargs, roles: msgs.map((m) => m.role), tools: body.tools?.map((t) => t.function?.name), last: msgs.at(-1) }) + '\n');
  if (req.url !== '/chat/completions') return send(404, { detail: 'Not found' });
  if (req.headers.authorization !== 'Bearer test-key') return send(401, { status: 401, title: 'Unauthorized', detail: 'Authentication failed' });
  if (body.stream !== false) return bad('mock expects stream:false');
  if (!body.model) return bad('model is required');
  if (msgs[0]?.role !== 'system') return bad('first message must be the system prompt');
  if (!body.tools?.every((t) => t.type === 'function' && t.function?.name && t.function?.parameters?.type === 'object')) return bad('tools must be OpenAI function definitions');
  if (!(body.chat_template_kwargs?.enable_thinking === true && body.chat_template_kwargs?.low_effort === true)) return bad('mock expects low reasoning flags');
  const made = new Set();
  for (const m of msgs) {
    if (typeof m.content !== 'string' && !(m.role === 'assistant' && m.tool_calls)) return bad(`message content must be a string (role ${m.role})`);
    if (m.reasoning_content !== undefined) return bad('reasoning_content must not be sent back');
    if (m.role === 'assistant') for (const c of m.tool_calls || []) { if (typeof c.function?.arguments !== 'string') return bad('tool call arguments must be a JSON string'); made.add(c.id); }
    if (m.role === 'tool' && !made.has(m.tool_call_id)) return bad(`tool result ${m.tool_call_id} does not match a prior tool call`);
  }
  const last = msgs.at(-1);
  if (last.role === 'tool') {
    const r = JSON.parse(last.content);
    if (last.name === 'get_campaign_performance') {
      const stop = r.campaigns.filter((c) => c.verdict === 'stop').map((c) => c.campaign_name);
      return send(200, call('propose_tasks', { tasks: [
        { title: `Cut ${stop[0]} to a retargeting-only test budget`, owner_name: 'Arjun Verma', due_date: '2025-04-28', priority: 'high', campaign_id: 'C02', evidence: `cost per verified attendee ${r.campaigns.find((c) => c.campaign_id === 'C02').cost_per_verified_attendee} vs portfolio ${r.portfolio.cost_per_verified_attendee} as of ${r.as_of}` },
        { title: 'Move the freed budget into Student Referrals', owner_name: 'Dev Malhotra', due_date: '2025-04-30', priority: 'medium', campaign_id: 'C05', evidence: `verdict scale as of ${r.as_of}` }] }));
    }
    if (last.name === 'propose_tasks') return send(200, text(`<think>hidden reasoning that must not be shown</think>**Stop:** Paid Social and Creator Partners.\n\n- Evidence: both cost more than 1.3x the portfolio per verified attendee.\n- Assumption: average cost holds if budget moves.\n\nI drafted 2 tasks (status: ${r.status}). Confirm them on the card below.`));
    if (last.name === 'query_data') return send(200, text(r.error ? `Not in data: ${r.error}` : `Found ${r.result_rows} rows.`));
    return send(200, text('Done.'));
  }
  const userText = last.content;
  if (/colleges/i.test(userText)) return send(200, call('query_data', { table: 'people', group_by: ['college'], aggregations: [{ fn: 'count' }] }));
  if (/App event/.test(userText)) return send(200, text('Noted the confirmation: ' + userText.split('\n')[0]));
  if (/empty/i.test(userText)) return send(200, reply({ content: '' }, 'length'));
  if (/slow/i.test(userText)) { await new Promise((r) => setTimeout(r, 15000)); return send(200, text('late answer')); }
  if (/flaky/i.test(userText)) { flaky++; return flaky % 3 ? send(503, { status: 503, title: 'Service Unavailable', detail: 'Model is busy' }) : send(200, text('Recovered after two overload replies.')); }
  if (/overloaded/i.test(userText)) return send(503, { type: 'urn:nvcf-worker-service:problem-details:service-unavailable', title: 'Service Unavailable', status: 503, detail: 'No capacity available for this function right now.' });
  if (/gateway/i.test(userText)) { res.writeHead(504, { 'Content-Type': 'text/html' }); return res.end('<html><body><h1>504 Gateway Timeout</h1></body></html>'); }
  if (/hello again/i.test(userText)) return send(200, text('Plain answer with no tools.'));
  return send(200, call('get_campaign_performance', {}));
}).listen(Number(process.env.MOCK_PORT || 3112), () => console.log('mock nim up'));
