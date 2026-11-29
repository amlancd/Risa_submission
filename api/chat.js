// Vercel Function: thin proxy between the browser and the Gemini API so the API key never
// reaches the client. It adds no data of its own: the browser sends the conversation and the
// tool definitions, the model's reply is returned unchanged.
//
// Environment variables (Vercel > Project > Settings > Environment Variables):
//   GEMINI_API_KEY   required. Create one free at https://aistudio.google.com/apikey
//   GEMINI_MODEL     optional. Defaults to gemini-3.8-flash.
//   GEMINI_API_BASE  optional. Only for testing against a mock server.
export const config = { maxDuration: 60 };

const model = () => process.env.GEMINI_MODEL || 'gemini-3.8-flash';
const base = () => process.env.GEMINI_API_BASE || 'https://generativelanguage.googleapis.com/v1beta';
const MAX_BODY_BYTES = 1_500_000;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

// Health check used by the app to show whether the analyst is connected.
export function GET() {
  return json({ ok: true, model: model(), key_configured: Boolean(process.env.GEMINI_API_KEY) });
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

  let upstream;
  try {
    upstream = await fetch(`${base()}/models/${encodeURIComponent(model())}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify(payload),
    });
  } catch (e) {
    return json({ error: { message: `Could not reach the Gemini API: ${e.message}` } }, 502);
  }
  return new Response(await upstream.text(), { status: upstream.status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
}
