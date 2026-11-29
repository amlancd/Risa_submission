// Scripted stand-in for the Gemini generateContent endpoint, used only for local tests.
// It enforces the two protocol rules the real API enforces for function calling:
// the API key header, and thought signatures echoed back on function-call parts.
import { createServer } from 'node:http';
import { appendFileSync, writeFileSync } from 'node:fs';
const LOG = process.env.MOCK_LOG || new URL('./mock-log.jsonl', import.meta.url).pathname;
writeFileSync(LOG, '');
let n = 0;
const call = (name, args) => ({ candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ functionCall: { id: `fc${++n}`, name, args }, thoughtSignature: `sig-${n}` }] } }] });
const text = (t) => ({ candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ text: t, thoughtSignature: `sig-t${++n}` }] } }] });
createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c);
  const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
  const send = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  appendFileSync(LOG, JSON.stringify({ url: req.url, key: req.headers['x-goog-api-key'], hasSystem: !!body.system_instruction?.parts?.[0]?.text, systemLen: body.system_instruction?.parts?.[0]?.text?.length, tools: body.tools?.[0]?.functionDeclarations?.map((d) => d.name), last: body.contents?.at(-1) }) + '\n');
  if (req.headers['x-goog-api-key'] !== 'test-key') return send(403, { error: { message: 'API key not valid.' } });
  if (body.generationConfig?.thinkingConfig?.thinkingLevel !== 'low') return send(400, { error: { message: 'mock expects thinkingLevel low', status: 'INVALID_ARGUMENT' } });
  for (const c of body.contents) if (c.role === 'model') for (const p of c.parts) if (p.functionCall && !p.thoughtSignature) return send(400, { error: { message: 'Function call is missing a thought_signature in functionCall parts.' } });
  const last = body.contents.at(-1);
  const fr = last.parts.find((p) => p.functionResponse)?.functionResponse;
  const userText = last.parts.filter((p) => p.text).map((p) => p.text).join('\n');
  if (fr) {
    const r = fr.response.result;
    if (!fr.id) return send(400, { error: { message: 'functionResponse is missing id' } });
    if (fr.name === 'get_campaign_performance') {
      const stop = r.campaigns.filter((c) => c.verdict === 'stop').map((c) => c.campaign_name);
      return send(200, call('propose_tasks', { tasks: [
        { title: `Cut ${stop[0]} to a retargeting-only test budget`, owner_name: 'Arjun Verma', due_date: '2025-04-28', priority: 'high', campaign_id: 'C02', evidence: `cost per verified attendee ${r.campaigns.find((c) => c.campaign_id === 'C02').cost_per_verified_attendee} vs portfolio ${r.portfolio.cost_per_verified_attendee} as of ${r.as_of}` },
        { title: 'Move the freed budget into Student Referrals', owner_name: 'Dev Malhotra', due_date: '2025-04-30', priority: 'medium', campaign_id: 'C05', evidence: `verdict scale as of ${r.as_of}` }] }));
    }
    if (fr.name === 'propose_tasks') return send(200, text(`**Stop:** Paid Social and Creator Partners.\n\n- Evidence: both cost more than 1.3x the portfolio per verified attendee.\n- Assumption: average cost holds if budget moves.\n\nI drafted 2 tasks (status: ${r.status}). Confirm them on the card below.`));
    if (fr.name === 'query_data') return send(200, text(r.error ? `Not in data: ${r.error}` : `Found ${r.result_rows} rows.`));
    return send(200, text('ok'));
  }
  if (/colleges/i.test(userText)) return send(200, call('query_data', { table: 'people', group_by: ['college'], aggregations: [{ fn: 'count' }] }));
  if (/App event/.test(userText)) return send(200, text('Noted the confirmation: ' + userText.split('\n')[0]));
  if (/empty/i.test(userText)) return send(200, { candidates: [{ finishReason: 'SAFETY' }] });
  if (/slow/i.test(userText)) { await new Promise((r) => setTimeout(r, 4000)); return send(200, text('late answer')); }
  if (/overloaded/i.test(userText)) return send(503, { error: { code: 503, message: 'The model is overloaded. Please try again later.', status: 'UNAVAILABLE' } });
  if (/gateway/i.test(userText)) { res.writeHead(504, { 'Content-Type': 'text/html' }); return res.end('<html><body><h1>504 Gateway Timeout</h1></body></html>'); }
  return send(200, call('get_campaign_performance', {}));
}).listen(Number(process.env.MOCK_PORT || 3112), () => console.log('mock gemini up'));
