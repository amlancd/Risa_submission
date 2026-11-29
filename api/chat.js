// Vercel Function: thin proxy between the browser and the Gemini API so the API key never
// reaches the client. It adds no data of its own: the browser sends the conversation and the
// tool definitions, the model's reply is returned unchanged.
//
// Environment variables (Vercel > Project > Settings > Environment Variables):
//   GEMINI_API_KEY         required. Create one free at https://aistudio.google.com/apikey
//   GEMINI_MODEL           optional. Defaults to gemini-3.8-flash.
//   GEMINI_THINKING_LEVEL  optional. minimal | low | medium | high, or "default" to send nothing.
//                          Defaults to low: the tools do the arithmetic, so deep reasoning mostly
//                          adds latency, and a slow reply is what makes the function time out.
//   GEMINI_TIMEOUT_MS      optional. How long to wait for Gemini before giving up. Default 50000,
//                          kept under the function's 60 s limit (vercel.json) so the user gets a
//                          readable error instead of the host's bare 504 page.
//   GEMINI_API_BASE        optional. Only for testing against a mock server.
export const config = { maxDuration: 60 };

const model = () => process.env.GEMINI_MODEL || 'gemini-3.8-flash';
const base = () => process.env.GEMINI_API_BASE || 'https://generativelanguage.googleapis.com/v1beta';
const thinkingLevel = () => process.env.GEMINI_THINKING_LEVEL || 'low';
const timeoutMs = () => Number(process.env.GEMINI_TIMEOUT_MS) || 50_000;
const MAX_BODY_BYTES = 1_500_000;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

// Health check used by the app to show whether the analyst is connected.
export function GET() {
  return json({ ok: true, model: model(), thinking_level: thinkingLevel(), key_configured: Boolean(process.env.GEMINI_API_KEY) });
}

export async function POST(request) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) return json({ error: { message: 'GEMINI_API_KEY is not set on the server. Add it in the hosting project\'s environment variables and redeploy.' } }, 500);
  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) return json({ error: { message: 'Conversation is too long. Start a new chat.' } }, 413);
  let body;
  try { body = JSON.parse(raw); } catch { return json({ error: { message: 'Request body is not valid JSON.' } }, 400); }
  if (!Array.isArray(body.contents) || !body.contents.length) return json({ error: { message: 'Request needs a non-empty "contents" array.' } }, 400);

  const payload = { contents: body.contents };
  if (body.system_instruction) payload.system_instruction = body.system_instruction;
  if (Array.isArray(body.tools)) payload.tools = body.tools;
  if (thinkingLevel() !== 'default') payload.generationConfig = { thinkingConfig: { thinkingLevel: thinkingLevel() } };

  const started = Date.now();
  const seconds = () => ((Date.now() - started) / 1000).toFixed(1);
  let upstream, text;
  try {
    upstream = await fetch(`${base()}/models/${encodeURIComponent(model())}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs()),
    });
    text = await upstream.text();
  } catch (e) {
    const timedOut = e.name === 'TimeoutError' || e.name === 'AbortError';
    console.error(`[chat] ${timedOut ? 'timeout' : 'network error'} after ${seconds()}s: ${e.message}`);
    return timedOut
      ? json({ error: { message: `Gemini (${model()}) did not answer within ${Math.round(timeoutMs() / 1000)} seconds. This is usually temporary load on the free tier: send the question again. If it keeps happening, set GEMINI_THINKING_LEVEL=minimal or a lighter GEMINI_MODEL.` } }, 504)
      : json({ error: { message: `Could not reach the Gemini API: ${e.message}` } }, 502);
  }
  // One line per call in the host's function log: status and how long Gemini took.
  console.log(`[chat] gemini ${upstream.status} in ${seconds()}s, model ${model()}, thinking ${thinkingLevel()}, request ${raw.length} bytes`);
  if (!upstream.ok) console.error(`[chat] gemini error body: ${text.slice(0, 500)}`);
  return new Response(text, { status: upstream.status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
}
