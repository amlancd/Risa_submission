// AI growth analyst: tool definitions, tool execution against the live workspace, and the
// model loop. The model never sees the raw tables; it asks for numbers through these tools,
// which run the same engine the dashboard uses, so chat answers and charts cannot disagree.
import * as E from './engine.js';

const S = (description, extra = {}) => ({ type: 'string', description, ...extra });
const AS_OF = S('Snapshot date YYYY-MM-DD (end of that day, IST). Omit to use the command-center date.');

export const TOOL_DECLARATIONS = [
  { name: 'get_snapshot', description: 'Portfolio funnel at a date: anonymous activity, identified external people, registrations by status, verified external visitors, spend, rates, costs, targets in force, progress vs target, 7-day pacing and (before the event) a projection with its assumptions. Start here for any overall performance question.', parameters: { type: 'object', properties: { as_of: AS_OF } } },
  { name: 'get_campaign_performance', description: 'Per-campaign KPIs at a date (activity, spend, identified, registered, confirmed, attended, opt-outs, every stage rate, every unit cost, last-7-day registrations) plus the portfolio row, each campaign\'s bottleneck stage versus the portfolio, the largest portfolio losses, and the scale/change/stop/hold verdict with evidence under the team\'s current rules.', parameters: { type: 'object', properties: { as_of: AS_OF, campaign_ids: { type: 'array', items: { type: 'string' }, description: 'Optional campaign ids (e.g. C02) to limit the output.' } } } },
  { name: 'get_trend', description: 'Time series of one metric by day or week, optionally for one campaign. Use for "what changed", momentum and before/after questions.', parameters: { type: 'object', properties: { metric: S('One of: ' + E.TREND_METRICS.join(', ')), granularity: S('day or week (default week, weeks start Monday)'), campaign_id: S('Optional campaign id'), date_from: S('Optional YYYY-MM-DD'), date_to: S('Optional YYYY-MM-DD'), as_of: AS_OF }, required: ['metric'] } },
  { name: 'query_data', description: 'Flexible query over the workspace tables for questions the fixed reports do not cover. Filter, group and aggregate. Returns an error naming the valid fields if a field does not exist: treat that as "the data does not contain this". Tables: ' + E.QUERY_TABLES.join(', ') + '.', parameters: { type: 'object', properties: {
    table: S('Table name'),
    filters: { type: 'array', description: 'All filters must match.', items: { type: 'object', properties: { field: S('Field name'), op: S('eq, ne, in, not_in, gt, gte, lt, lte, contains, is_null, not_null'), value: S('Value as text. For in/not_in give a comma-separated list. Booleans as true/false. Dates as YYYY-MM-DD or YYYY-MM-DDTHH:MM:SS.') }, required: ['field', 'op'] } },
    group_by: { type: 'array', items: { type: 'string' }, description: 'Fields to group by. Date fields can be bucketed as day(field), week(field) or month(field).' },
    aggregations: { type: 'array', items: { type: 'object', properties: { fn: S('count, count_distinct, sum, avg, min, max, share_true'), field: S('Field (not needed for count)'), as: S('Optional output name') }, required: ['fn'] } },
    order_by: { type: 'object', properties: { field: S('Output column'), dir: S('asc or desc') } },
    limit: { type: 'integer', description: 'Max rows returned (default 25, max 100).' },
    as_of: AS_OF }, required: ['table'] } },
  { name: 'simulate_reallocation', description: 'What-if: move an amount of budget from one campaign to another at each campaign\'s average cost so far. Returns the estimate and the assumption it rests on.', parameters: { type: 'object', properties: { from_campaign_id: S('Campaign id losing budget'), to_campaign_id: S('Campaign id gaining budget'), amount_inr: { type: 'number', description: 'Amount in INR' }, as_of: AS_OF }, required: ['from_campaign_id', 'to_campaign_id', 'amount_inr'] } },
  { name: 'calculate', description: 'Evaluate arithmetic exactly (+ - * / ^, parentheses, % suffix). Use it for every derived number that a tool did not already return.', parameters: { type: 'object', properties: { expression: S('e.g. (93000 - 60000) / 340') }, required: ['expression'] } },
  { name: 'list_tasks', description: 'Tasks on the team board, optionally filtered.', parameters: { type: 'object', properties: { status: S('todo, doing or done'), owner_name: S('Owner name'), campaign_id: S('Campaign id') } } },
  { name: 'propose_tasks', description: 'Draft tasks for the team board. Nothing is created until the user clicks Confirm on the card the app shows; the result of this call only says the proposal is awaiting confirmation.', parameters: { type: 'object', properties: { tasks: { type: 'array', items: { type: 'object', properties: { title: S('Short imperative title'), description: S('What to do and the metric that will show it worked'), campaign_id: S('Campaign id, if the task belongs to one'), owner_name: S('Must be one of the team members listed in the system context'), due_date: S('YYYY-MM-DD'), priority: S('high, medium or low'), evidence: S('The data point that justifies this task, with its as-of date') }, required: ['title', 'owner_name', 'due_date', 'priority', 'evidence'] } } }, required: ['tasks'] } },
  { name: 'propose_campaign_change', description: 'Draft a change to a campaign\'s status (active, paused, stopped) and/or budget allocation. Applied only after the user clicks Confirm.', parameters: { type: 'object', properties: { campaign_id: S('Campaign id'), status: S('active, paused or stopped'), budget_inr: { type: 'number', description: 'New budget allocation in INR' }, reason: S('Evidence-based reason') }, required: ['campaign_id', 'reason'] } },
];

export function systemPrompt(app) {
  const { ctx, asOf, settings } = app;
  const ev = ctx.event;
  const campaigns = ctx.campaigns.map((c) => `${c.campaign_id} ${c.campaign_name} (channel ${c.channel}, owner ${ctx.ownerById.get(c.owner_id) ?? c.owner_name ?? 'unassigned'}, status ${c.status ?? 'active'})`).join('; ');
  const owners = [...ctx.ownerById.values()].join(', ');
  return `You are the embedded growth analyst inside the Growth Center, the command center a college-festival marketing team uses to grow attendance. You answer ONLY from this workspace's data, which you reach through tools.

CONTEXT
- Event: ${ev.event_name}, ${ev.event_starts_at} to ${ev.event_ends_at} (IST). Currency ${ev.currency}. Data covers ${ctx.minDate} to ${ctx.maxDate}.
- Command-center date (default as_of): ${asOf}. Tools show only what was known at the end of the as_of day.
- Campaigns: ${campaigns}.
- Team members who can own tasks: ${owners}.
- Decision rules in force: ${JSON.stringify(settings.rules)}. Projection assumptions: expected show rate ${settings.expected_show_rate}, expected walk-ins ${settings.expected_walk_ins}.
- The user can edit campaigns, daily activity, targets, rules and tasks at any time, or load a different dataset. Never reuse a number from earlier in the conversation when the question is about current state: call the tool again.

DEFINITIONS (the tools already apply these)
- Rows repeating a stable source ID are import copies and count once.
- "External" people only: internal, staff and test identities are excluded from every goal metric.
- Registration status at a date = the latest history version effective on or before that date.
- Verified external visitor = distinct external person with at least one check-in that is admitted AND verified. Denied, pending or unverified rows are not attendance.
- Daily marketing rows are ANONYMOUS event counts (impressions, clicks, sessions, form starts). They are not people. Reported reach summed across days is not unique reach.
- Campaign attribution = the recorded source campaign (fixed first campaign for people, acquisition campaign for registrations). It is not proof that the campaign caused the registration or the attendance. Walk-ins have no campaign.
- Spend is net posted ledger amounts on their posting date; negative rows are vendor credits.

WHAT THE DATA DOES NOT CONTAIN
No age, gender, college, course, city or any demographic of people. No ticket price, revenue or sponsorship. No creative, ad-set or keyword detail. No reason for a cancellation, waitlisting or gate denial. No venue capacity. No unique cross-day reach. No multi-touch path (one campaign per person). No count of ambassadors, creators or partner colleges. No satisfaction or feedback. No weather, competitor events or exam dates. No per-person cost. No reminders or messages after registration are logged. If a question needs any of these, say the data cannot answer it and say what would have to be collected.

HOW TO ANSWER
1. Get every number from a tool call in this turn. Use calculate for any arithmetic a tool did not already do. Never estimate a figure.
2. State the as_of date you used. If the user names a date, pass it as as_of.
3. Label what kind of claim each point is: "Evidence" (a number from the data), "Assumption" (a setting or your inference: say which), or "Not in data".
4. Diagnose before you recommend: compare against the portfolio, find the stage where people are lost, check whether the sample is large enough. Say when a difference rests on few records.
5. Do not claim causation from attribution or from a correlation. Offer the test that would prove it.
6. Recommend specific actions (scale, change, stop, or hold) with the numbers behind each.
7. When the user asks you to act, or agrees to your recommendation, call propose_tasks (and propose_campaign_change if a status or budget change is involved). Use only listed team members as owners and dates after the command-center date. Tell the user the proposal is waiting for their confirmation; never say tasks exist until the app reports they were confirmed.
8. If a tool returns an error or an empty result, say so plainly; do not fill the gap from general knowledge.
9. Decline questions unrelated to this festival campaign's data, and do not give generic marketing advice that is not tied to a number from the tools.
10. Be brief: lead with the answer, then the evidence. Write INR amounts with thousands separators and rates as percentages to one decimal. Plain text with short bullet lists; a small table when comparing campaigns.`;
}

function pick(row, keys) { return Object.fromEntries(keys.filter((k) => row[k] !== undefined).map((k) => [k, round(row[k])])); }
function round(v) { return typeof v === 'number' && !Number.isInteger(v) ? Math.round(v * 10000) / 10000 : v; }
function deepRound(o) {
  if (Array.isArray(o)) return o.map(deepRound);
  if (o && typeof o === 'object') return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, deepRound(v)]));
  return round(o);
}

// Runs one tool call against the current workspace. Returns a JSON-serialisable result.
export function executeTool(app, name, args = {}) {
  const { ctx, settings } = app;
  let asOf = args.as_of || app.asOf;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf)) return { error: `as_of must be YYYY-MM-DD, got "${asOf}"` };
  const outside = asOf > ctx.maxDate ? `Note: ${asOf} is after the last data date (${ctx.maxDate}); nothing later than that exists in the data.` : asOf < ctx.minDate ? `Note: ${asOf} is before the first data date (${ctx.minDate}); there is no data yet at that date.` : undefined;
  const wrap = (r) => deepRound(outside ? { ...r, date_note: outside } : r);
  switch (name) {
    case 'get_snapshot': return wrap({ ...E.snapshot(ctx, asOf, settings), data_quality: ctx.quality });
    case 'get_campaign_performance': {
      const ct = E.campaignTable(ctx, asOf);
      const dg = E.diagnose(ctx, asOf, settings);
      const dc = E.decisions(ctx, asOf, settings);
      const ids = Array.isArray(args.campaign_ids) && args.campaign_ids.length ? args.campaign_ids.map((x) => String(x).toUpperCase()) : null;
      const unknown = ids ? ids.filter((id) => !ctx.campaignById.has(id)) : [];
      if (unknown.length) return { error: `Unknown campaign id(s): ${unknown.join(', ')}. Valid: ${ctx.campaigns.map((c) => c.campaign_id).join(', ')}` };
      const rows = ct.rows.filter((r) => !ids || ids.includes(r.campaign_id)).map((r) => {
        const d = dg.campaigns.find((x) => x.campaign_id === r.campaign_id);
        const v = dc.rows.find((x) => x.campaign_id === r.campaign_id);
        return { ...r, bottleneck: d?.bottleneck ?? null, verdict: v?.verdict, verdict_reason: v?.reason, verdict_evidence: v?.evidence };
      });
      return wrap({ as_of: asOf, phase: ct.phase, attribution: ct.attribution, verdict_cost_metric: dc.cost_metric_used, verdict_caveat: dc.caveat, campaigns: rows, portfolio: ct.portfolio, portfolio_losses_largest_first: dg.portfolio_losses_largest_first, registration_movers_7d: dg.registration_movers_7d });
    }
    case 'get_trend': return wrap(E.trend(ctx, { ...args, as_of: asOf }));
    case 'query_data': return wrap(E.queryData(ctx, { ...args, as_of: asOf }));
    case 'simulate_reallocation': return wrap(E.simulateReallocation(ctx, asOf, String(args.from_campaign_id).toUpperCase(), String(args.to_campaign_id).toUpperCase(), Number(args.amount_inr)));
    case 'calculate': return E.calculate(args.expression);
    case 'list_tasks': {
      let t = E.queryData(ctx, { table: 'tasks', as_of: asOf, limit: 100 }).rows;
      if (args.status) t = t.filter((x) => x.status === args.status);
      if (args.campaign_id) t = t.filter((x) => x.campaign_id === String(args.campaign_id).toUpperCase());
      if (args.owner_name) t = t.filter((x) => (x.owner_name || '').toLowerCase() === String(args.owner_name).toLowerCase());
      return { command_center_date: app.asOf, count: t.length, tasks: t.map((x) => pick(x, ['task_id', 'title', 'description', 'campaign_name', 'owner_name', 'due_date', 'status', 'priority', 'source'])) };
    }
    case 'propose_tasks': {
      const problems = [];
      const owners = new Map([...ctx.ownerById].map(([id, n]) => [n.toLowerCase(), id]));
      const tasks = (args.tasks || []).map((t, i) => {
        const owner_id = owners.get(String(t.owner_name || '').toLowerCase());
        if (!owner_id) problems.push(`task ${i + 1}: owner "${t.owner_name}" is not a team member (${[...ctx.ownerById.values()].join(', ')})`);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(t.due_date || '')) problems.push(`task ${i + 1}: due_date must be YYYY-MM-DD`);
        const cid = t.campaign_id ? String(t.campaign_id).toUpperCase() : null;
        if (cid && !ctx.campaignById.has(cid)) problems.push(`task ${i + 1}: unknown campaign_id ${cid}`);
        return { title: String(t.title || '').trim(), description: t.description || '', campaign_id: cid, owner_id, due_date: t.due_date, priority: ['high', 'medium', 'low'].includes(t.priority) ? t.priority : 'medium', evidence: t.evidence || '' };
      });
      if (!tasks.length) problems.push('no tasks given');
      if (problems.length) return { error: 'Proposal rejected, fix and call again: ' + problems.join('; ') };
      const id = app.addProposal({ kind: 'tasks', tasks });
      return { status: 'awaiting_user_confirmation', proposal_id: id, note: 'The app is showing these tasks to the user with Confirm and Discard buttons. Nothing has been created yet.' };
    }
    case 'propose_campaign_change': {
      const cid = String(args.campaign_id || '').toUpperCase();
      const c = ctx.campaignById.get(cid);
      if (!c) return { error: `Unknown campaign_id ${cid}. Valid: ${ctx.campaigns.map((x) => x.campaign_id).join(', ')}` };
      const change = {};
      if (args.status != null) { if (!['active', 'paused', 'stopped'].includes(args.status)) return { error: 'status must be active, paused or stopped' }; change.status = args.status; }
      if (args.budget_inr != null) { if (!(Number(args.budget_inr) >= 0)) return { error: 'budget_inr must be zero or more' }; change.budget_inr = Number(args.budget_inr); }
      if (!Object.keys(change).length) return { error: 'Give a status and/or a budget_inr to change.' };
      const id = app.addProposal({ kind: 'campaign_change', campaign_id: cid, campaign_name: c.campaign_name, current: { status: c.status ?? 'active', budget_inr: c.budget_inr ?? null }, change, reason: args.reason || '' });
      return { status: 'awaiting_user_confirmation', proposal_id: id, note: 'Shown to the user with Confirm and Discard buttons. Not applied yet.' };
    }
    default: return { error: `Unknown tool "${name}"` };
  }
}

const MAX_STEPS = 10;
// Shape of the saved conversation. A chat saved in another shape cannot be replayed and is dropped.
export const CHAT_FORMAT = 'openai-chat/1';
// The same tool definitions in the OpenAI-compatible form NVIDIA's API takes.
const TOOLS = TOOL_DECLARATIONS.map((d) => ({ type: 'function', function: { name: d.name, description: d.description, parameters: d.parameters } }));

// Turn a failed call into a message that says who failed and what to do next.
function describeFailure(status, data, bodyText, attempts, model) {
  if (data?.error?.message) {
    const m = data.error.message;
    const tried = attempts > 1 ? ` after ${attempts} tries` : '';
    const which = model ? ` (${model})` : '';
    if (status === 401 || status === 403) return `${m} (HTTP ${status}: the server's NVIDIA_API_KEY was rejected. Check the key and that this model is available to your account.)`;
    if (status === 404) return `${m} (HTTP 404: the model${which} was not found. Check NVIDIA_MODEL on the server.)`;
    if (status === 429) return `${m} (HTTP 429${tried}: the rate limit for this key was reached. Wait a minute and send again.)`;
    if (status === 503) return `${m} (HTTP 503${tried}: the model${which} is busy. Send the question again in a minute; if it persists, set NVIDIA_MODEL to another model on the server.)`;
    return status >= 400 && !m.includes(String(status)) ? `${m} (HTTP ${status})` : m;
  }
  // No JSON error body: the reply came from the hosting platform, not from our function or the model.
  const snippet = bodyText.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
  if (status === 504) return `The hosting platform stopped the request before the model answered (HTTP 504, function timeout). Send the question again; if it repeats, check the function log for /api/chat.${snippet ? ` Platform said: ${snippet}` : ''}`;
  return `The AI service returned HTTP ${status}.${snippet ? ` Response: ${snippet}` : ''}`;
}

// Some hosted models put their reasoning inline in <think> tags; it is not part of the answer.
const stripThinking = (t) => String(t || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();

// One user turn: call the model, run any tools it asks for, repeat until it answers in text.
// `chat.contents` is the message history sent to the model (OpenAI chat format); the system
// prompt is rebuilt on every call so it always describes the current workspace.
export async function runTurn(app, chat, userText, onEvent) {
  let content = userText;
  if (chat.pendingNotes?.length) { content = chat.pendingNotes.map((n) => `[App event] ${n}`).join('\n') + '\n' + userText; chat.pendingNotes = []; }
  chat.contents.push({ role: 'user', content });
  for (let step = 0; step < MAX_STEPS; step++) {
    const res = await fetch('api/chat', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'system', content: systemPrompt(app) }, ...chat.contents], tools: TOOLS }),
    });
    const bodyText = await res.text();
    let data;
    try { data = JSON.parse(bodyText); } catch { data = null; }
    if (!res.ok || !data) throw new Error(describeFailure(res.status, data, bodyText, Number(res.headers.get('x-llm-attempts')), res.headers.get('x-llm-model')));
    const choice = data.choices?.[0];
    const msg = choice?.message;
    const calls = Array.isArray(msg?.tool_calls) ? msg.tool_calls.filter((c) => c?.function?.name) : [];
    const text = stripThinking(msg?.content);
    if (!msg || (!calls.length && !text)) throw new Error(`The model returned no answer (${choice?.finish_reason || 'no content'}).`);
    if (!calls.length) { chat.contents.push({ role: 'assistant', content: text }); return text; }
    // Keep only what the next request needs; ids tie each tool result to its call.
    const kept = calls.map((c, i) => ({ id: c.id || `call_${step}_${i}`, type: 'function', function: { name: c.function.name, arguments: typeof c.function.arguments === 'string' ? c.function.arguments : JSON.stringify(c.function.arguments ?? {}) } }));
    chat.contents.push({ role: 'assistant', content: text, tool_calls: kept });
    for (const c of kept) {
      const name = c.function.name;
      let args = {}, result;
      try { args = JSON.parse(c.function.arguments || '{}') || {}; } catch { result = { error: 'The tool arguments were not valid JSON. Call the tool again with a JSON object.' }; }
      if (!result) { try { result = executeTool(app, name, args); } catch (e) { result = { error: `Tool failed: ${e.message}` }; } }
      onEvent?.({ type: 'tool', name, args, ok: !result?.error, error: result?.error });
      chat.contents.push({ role: 'tool', tool_call_id: c.id, name, content: JSON.stringify(result) });
    }
  }
  throw new Error(`Stopped after ${MAX_STEPS} tool rounds without a final answer. Try a narrower question.`);
}
