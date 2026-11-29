// Vercel Function: thin proxy between the browser and NVIDIA's hosted NIM API (OpenAI-compatible
// chat completions), so the API key never reaches the client. The browser sends the messages and
// the tool definitions; this adds the model and its settings, and returns the model's reply.
//
// Environment variables (Vercel > Project > Settings > Environment Variables):
//   NVIDIA_API_KEY     required. Starts with "nvapi-". Create one at https://build.nvidia.com
//   NVIDIA_MODEL       optional. Any chat model on build.nvidia.com that supports tool calling.
//                      Default: nvidia/nemotron-3-super-120b-a12b
//   NVIDIA_REASONING   optional. off | low | high | default. Default low. Sent as the Nemotron chat
//                      template flags (enable_thinking / low_effort). Use "default" to send nothing,
//                      which is the safe choice for a model that does not accept those flags.
//   NVIDIA_TIMEOUT_MS  optional. Total time for one call, retries included. Default 50000, kept
//                      under the function's 60 s limit (vercel.json) so a slow model produces a
//                      readable error instead of the host's bare 504 page.
//   NVIDIA_API_BASE    optional. Only for testing against a mock server.
export const config = { maxDuration: 60 };

const model = () => process.env.NVIDIA_MODEL || 'nvidia/nemotron-3-super-120b-a12b';
const base = () => process.env.NVIDIA_API_BASE || 'https://integrate.api.nvidia.com/v1';
const reasoning = () => process.env.NVIDIA_REASONING || 'low';
const timeoutMs = () => Number(process.env.NVIDIA_TIMEOUT_MS) || 50_000;
const MAX_BODY_BYTES = 1_500_000;
const REASONING_FLAGS = { off: { enable_thinking: false }, low: { enable_thinking: true, low_effort: true }, high: { enable_thinking: true } };
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers } });

// Health check used by the app to show whether the analyst is connected.
export function GET() {
  return json({ ok: true, provider: 'nvidia-nim', model: model(), reasoning: reasoning(), key_configured: Boolean(process.env.NVIDIA_API_KEY) });
}

// NVIDIA returns either an OpenAI-style {error:{message}} or a problem-details {title, detail}.
function upstreamMessage(text) {
  try {
    const j = JSON.parse(text);
    return j?.error?.message || (typeof j?.error === 'string' ? j.error : null) || j?.detail || j?.message || j?.title || null;
  } catch { return null; }
}

export async function POST(request) {
  const key = process.env.NVIDIA_API_KEY;
  if (!key) return json({ error: { message: 'NVIDIA_API_KEY is not set on the server. Add it in the hosting project\'s environment variables and redeploy.' } }, 500);
  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) return json({ error: { message: 'Conversation is too long. Start a new chat.' } }, 413);
  let body;
  try { body = JSON.parse(raw); } catch { return json({ error: { message: 'Request body is not valid JSON.' } }, 400); }
  if (!Array.isArray(body.messages) || !body.messages.length) return json({ error: { message: 'Request needs a non-empty "messages" array.' } }, 400);

  // stream must be set explicitly: this endpoint streams by default.
  const payload = { model: model(), messages: body.messages, stream: false };
  if (Array.isArray(body.tools) && body.tools.length) { payload.tools = body.tools; payload.tool_choice = 'auto'; }
  if (REASONING_FLAGS[reasoning()]) payload.chat_template_kwargs = REASONING_FLAGS[reasoning()];

  // Transient failures (rate limit, overload, server error) are retried with exponential backoff
  // and jitter while the time budget allows.
  const RETRY_STATUS = new Set([429, 500, 502, 503]);
  const BACKOFF_MS = [1000, 2000, 4000];
  const started = Date.now();
  const elapsed = () => Date.now() - started;
  const seconds = () => (elapsed() / 1000).toFixed(1);
  const init = { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${key}` }, body: JSON.stringify(payload) };
  const meta = () => ({ 'X-LLM-Attempts': String(attempts), 'X-LLM-Model': model() });
  let upstream, text, attempts = 0;
  try {
    for (;;) {
      attempts++;
      upstream = await fetch(`${base()}/chat/completions`, { ...init, signal: AbortSignal.timeout(Math.max(1, timeoutMs() - elapsed())) });
      text = await upstream.text();
      const wait = BACKOFF_MS[attempts - 1];
      if (upstream.status === 200 || !RETRY_STATUS.has(upstream.status) || wait == null || elapsed() + wait + 1000 > timeoutMs()) break;
      console.warn(`[chat] nvidia ${upstream.status} on attempt ${attempts}, retrying in ${wait} ms`);
      await new Promise((r) => setTimeout(r, wait + Math.random() * 250));
    }
  } catch (e) {
    const timedOut = e.name === 'TimeoutError' || e.name === 'AbortError';
    console.error(`[chat] ${timedOut ? 'timeout' : 'network error'} after ${seconds()}s and ${attempts} attempt(s): ${e.message}`);
    return timedOut
      ? json({ error: { message: `The model (${model()}) did not answer within ${Math.round(timeoutMs() / 1000)} seconds. Send the question again. If it keeps happening, set NVIDIA_REASONING=off or choose a smaller NVIDIA_MODEL.` } }, 504, meta())
      : json({ error: { message: `Could not reach the NVIDIA API: ${e.message}` } }, 502, meta());
  }
  // One line per call in the host's function log: status, attempts and how long it took.
  console.log(`[chat] nvidia ${upstream.status} after ${attempts} attempt(s) in ${seconds()}s, model ${model()}, reasoning ${reasoning()}, request ${raw.length} bytes`);
  if (upstream.status === 200) return new Response(text, { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...meta() } });

  console.error(`[chat] nvidia error body: ${text.slice(0, 500)}`);
  // 202 means NVIDIA queued the request and expects the caller to poll. This proxy does not poll.
  if (upstream.status === 202) return json({ error: { message: 'NVIDIA queued the request instead of answering it (HTTP 202 pending). Send the question again.' } }, 503, meta());
  const message = upstreamMessage(text) || `NVIDIA returned HTTP ${upstream.status} with no readable error. First part of the response: ${text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160)}`;
  return json({ error: { message, upstream_status: upstream.status } }, upstream.status, meta());
}
