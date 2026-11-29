// Growth Center UI. Vanilla JS: state -> render(), event delegation through data-action.
import * as E from './engine.js';
import * as Store from './store.js';
import * as C from './charts.js';
import { runTurn, CHAT_FORMAT } from './ai.js';
import { parseDatasetXlsx } from './xlsx-import.js';

const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nf = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
const n = (v) => (v == null ? '–' : nf.format(v));
const inr = (v, d = 0) => (v == null ? '–' : '₹' + new Intl.NumberFormat('en-IN', { maximumFractionDigits: d }).format(v));
const pct = (v, d = 1) => (v == null ? '–' : (v * 100).toFixed(d) + '%');
const longDate = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

const app = {
  ws: null, ctx: null, asOf: null, view: 'overview', ai: { checked: false, ok: false, model: null, key: false },
  ui: { campaignMetric: 'cost_per_registration', trendMetric: 'registrations', trendCampaign: '', sort: { key: 'spend_inr', dir: -1 }, taskOwner: '', dataTable: 'daily_marketing', dataFilter: '' },
  chat: { contents: [], messages: [], pendingNotes: [], busy: false },
  proposals: new Map(), turn: null,
  get settings() { return this.ws.settings; },
  addProposal(p) {
    const id = `P${this.proposals.size + 1}`;
    this.proposals.set(id, { id, status: 'pending', ...p });
    this.turn?.proposals.push(id);
    return id;
  },
};
window.__app = app; // handy for debugging and for the automated tests

function refresh() { app.ctx = E.prepare(app.ws.db); }
async function commit(tables) { await Store.saveTables(app.ws, tables); refresh(); render(); }
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 2600); }
const ownerName = (id) => app.ctx.ownerById.get(id) ?? '';
const campaignName = (id) => app.ctx.campaignById.get(id)?.campaign_name ?? '';
const color = (id) => C.campaignColor(app.ctx.campaigns, id);

// ---------- command-center clock ----------
function renderClock() {
  const { ctx, asOf } = app;
  const total = E.daysBetween(ctx.minDate, ctx.maxDate) || 1;
  const pos = (d) => Math.min(100, Math.max(0, (E.daysBetween(ctx.minDate, d) / total) * 100));
  const s = E.snapshot(ctx, asOf, app.settings);
  const marks = [];
  for (const t of ctx.targets) marks.push({ d: E.dayOf(t.effective_at), label: t.target_version });
  if (ctx.event.event_starts_at) marks.push({ d: E.dayOf(ctx.event.event_starts_at), label: 'Event day 1', cls: 'event' });
  const phase = s.phase === 'pre-event' ? `${s.event.days_to_event_start} days to event` : s.phase;
  const jumps = [...ctx.targets.map((t) => [t.target_version, E.dayOf(t.effective_at)]), ['Event eve', E.addDays(E.dayOf(ctx.event.event_starts_at), -1)], ['Latest', ctx.maxDate]]
    .filter(([, d]) => d >= ctx.minDate && d <= ctx.maxDate);
  $('#clock').innerHTML = `
    <div class="clock-row">
      <span class="clock-date">${esc(longDate(asOf))}</span>
      <span class="clock-phase">${esc(ctx.event.event_name || 'Event')}, ${esc(phase)}</span><span class="tag">targets: ${esc(s.targets?.version ?? 'none in force')}</span>
      <span class="spacer"></span>
      <span class="clock-jump">${jumps.map(([l, d]) => `<button class="btn small ${d === asOf ? 'on' : ''}" data-action="jump" data-date="${d}">${esc(l)}</button>`).join('')}</span>
      <input type="date" id="asof-date" value="${asOf}" min="${ctx.minDate}" max="${ctx.maxDate}" aria-label="Command-center date">
    </div>
    <div class="track">
      <input type="range" id="asof-range" min="0" max="${total}" value="${E.daysBetween(ctx.minDate, asOf)}" aria-label="Move the command-center date">
      ${marks.filter((m) => m.d >= ctx.minDate && m.d <= ctx.maxDate).map((m) => `<span class="mk ${m.cls || ''} ${pos(m.d) < 8 ? 'first' : pos(m.d) > 92 ? 'last' : ''}" style="left:${pos(m.d)}%">${esc(m.label)}</span>`).join('')}
    </div>`;
}
function setAsOf(d) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return;
  app.asOf = d < app.ctx.minDate ? app.ctx.minDate : d > app.ctx.maxDate ? app.ctx.maxDate : d;
  render();
}

// ---------- views ----------
function kpi(label, value, goal, goalLabel, extra = '') {
  const p = goal ? value / goal : null;
  return `<div class="kpi"><div class="k">${esc(label)}</div><div class="v">${esc(extra === 'inr' ? inr(value) : n(value))}</div>
    ${goal ? `<div class="meter"><i class="${extra === 'inr' && p > 1 ? 'over' : ''}" style="width:${Math.min(100, p * 100).toFixed(1)}%"></i></div><div class="t">${pct(p, 0)} of ${esc(goalLabel)} ${extra === 'inr' ? inr(goal) : n(goal)}</div>` : `<div class="t">${esc(goalLabel || 'no target in force')}</div>`}</div>`;
}

function viewOverview() {
  const { ctx, asOf } = app;
  const s = E.snapshot(ctx, asOf, app.settings);
  const dg = E.diagnose(ctx, asOf, app.settings);
  const tg = s.targets;
  const pr = s.projection;
  const series = E.cumulativeSeries(ctx, asOf);
  const labels = series.map((p) => p.date);
  const a = s.anonymous_activity;
  const projTile = pr.type === 'projection'
    ? `<div class="kpi"><div class="k">Projected verified visitors</div><div class="v">${n(pr.projected_verified_external_visitors)}</div>
        <div class="t">${pr.visitors_goal ? `${pr.projected_gap_to_visitors_goal >= 0 ? '+' : ''}${n(pr.projected_gap_to_visitors_goal)} vs goal ${n(pr.visitors_goal)}` : 'no goal in force'}</div>
        <div class="t">assumes ${pct(pr.assumption_expected_show_rate, 0)} show rate</div></div>`
    : `<div class="kpi"><div class="k">Cost per verified visitor</div><div class="v">${inr(s.costs.per_verified_visitor)}</div><div class="t">spend ÷ verified external visitors</div><div class="t">show rate of confirmed ${pct(s.rates.confirmed_to_attended)}</div></div>`;
  const q = ctx.quality;
  const dupes = Object.entries(q.duplicate_ids_removed).map(([k, v]) => `${v} in ${k}`).join(', ') || 'none';
  return `
  <div class="head"><div><h1>Where the campaign stands</h1><p>Everything on this page is what the team knew at the end of ${esc(longDate(asOf))}. Drag the date above to replay the campaign.</p></div></div>
  <div class="grid g5">
    ${kpi('Verified external visitors', s.verified_external_visitors, tg?.unique_external_visitors_goal, 'goal')}
    ${kpi('Registered external people', s.registered_external_people, tg?.registration_goal, 'goal')}
    ${kpi('Identified external people', s.identified_external_people, tg?.identified_external_people_goal, 'goal')}
    ${kpi('Marketing spend', s.spend_inr, tg?.marketing_budget_inr, 'budget', 'inr')}
    ${projTile}
  </div>
  <div class="grid g2" style="margin-top:14px">
    <section class="panel"><h2>People funnel</h2><p class="sub">Distinct external people at each step. Walk-ins (${n(s.visitors_without_registration)}) attended without a registration and are counted in visitors, not here.</p>
      ${C.funnel([
        { label: 'Identified via a campaign', value: s.identified_via_campaign },
        { label: 'Registered', value: s.registered_external_people },
        { label: 'Confirmed', value: s.registration_status.confirmed, note: `${n(s.registration_status.cancelled)} cancelled · ${n(s.registration_status.waitlisted)} waitlisted · ${n(s.registration_status.interested)} interested` },
        { label: 'Attended (verified)', value: s.phase === 'pre-event' ? null : s.visitors_with_registration },
      ])}
      <div class="scroll" style="margin-top:10px"><table><thead><tr><th>Anonymous activity (event counts, not people)</th><th>Total</th><th>Rate from previous</th></tr></thead><tbody>
        <tr><td>Impressions</td><td>${n(a.impressions)}</td><td></td></tr>
        <tr><td>Clicks</td><td>${n(a.clicks)}</td><td>${pct(s.rates.click_through, 2)}</td></tr>
        <tr><td>Landing-page sessions</td><td>${n(a.landing_page_sessions)}</td><td>${pct(s.rates.click_to_session)}</td></tr>
        <tr><td>Registration form starts</td><td>${n(a.registration_form_starts)}</td><td>${pct(s.rates.session_to_form_start)}</td></tr>
      </tbody></table></div></section>
    <section class="panel"><h2>Registration pace against the goal</h2><p class="sub">Cumulative registered external people. The goal line steps when a new target version takes effect.</p>
      ${C.lines(labels, [
        { name: 'Goal', color: '#7b859b', dash: true, values: series.map((p) => p.registration_goal) },
        { name: 'Registered', color: C.SERIES[0], values: series.map((p) => p.registrations) },
      ], { markers: ctx.targets.slice(1).map((t) => ({ date: E.dayOf(t.effective_at), label: t.target_version })) })}
      <div class="legend"><span><i style="border-color:${C.SERIES[0]}"></i>Registered</span><span><i class="dash" style="border-color:#7b859b"></i>Registration goal</span></div>
      ${pr.type === 'projection' ? `<div class="assume" style="margin-top:12px"><strong>Projection.</strong> At the last 14 days' pace (${pr.registrations_per_day_trailing_14.toFixed(1)}/day) registrations reach ${n(pr.projected_registrations)} by event start${pr.registrations_goal ? ` against a goal of ${n(pr.registrations_goal)}; hitting the goal needs ${pr.registrations_per_day_needed_for_goal?.toFixed(1) ?? '–'}/day` : ''}. Visitors assume a ${pct(pr.assumption_expected_show_rate, 0)} show rate and ${n(pr.assumption_expected_walk_ins)} walk-ins: both are settings on the Decisions page, not data.</div>`
        : `<div class="fact" style="margin-top:12px"><strong>Observed.</strong> ${n(s.verified_external_visitors)} verified external visitors: ${n(s.visitors_with_registration)} registered and ${n(s.visitors_without_registration)} walk-ins. ${Object.entries(s.visitors_by_day).map(([d, v]) => `${d.slice(5)}: ${n(v)}`).join(', ')}; ${n(s.visitors_both_days)} came on more than one day.</div>`}
    </section>
  </div>
  <div class="grid g2" style="margin-top:14px">
    <section class="panel"><h2>Where people are being lost</h2><p class="sub">Largest drop first, across all campaigns.</p>
      ${C.hbar(dg.portfolio_losses_largest_first.map((l) => ({ label: l.stage.split(' (')[0], value: l.people, color: '#8a93a6', tip: `${l.stage}: ${n(l.people)} people` })), { labelWidth: 260 })}
      ${s.reached_gate_never_verified_admitted ? `<div class="fact" style="margin-top:10px">${n(s.reached_gate_never_verified_admitted)} external people have a check-in record but no verified admission (denied or pending at the gate).</div>` : ''}
    </section>
    <section class="panel"><h2>How to read these numbers</h2>
      <ul class="plain">
        <li>Import copies removed by stable ID: ${esc(dupes)}.</li>
        <li>Internal, staff and test identities are excluded: ${n(s.excluded_non_external.people_seen)} people, ${n(s.excluded_non_external.registrations)} registrations, ${n(s.excluded_non_external.verified_admitted_people)} admitted.</li>
        <li>A visitor counts once however many times they were scanned; only admitted and verified scans count.</li>
        <li>Reach is reported per day by the platforms; summed it is ${n(a.reported_reach_summed_not_unique)} but that is not a count of unique people.</li>
        <li>Campaign credit follows the recorded source campaign. It does not prove the campaign caused the attendance.</li>
        ${q.notes.map((x) => `<li>${esc(x)}</li>`).join('')}
      </ul></section>
  </div>`;
}

const CAMPAIGN_METRICS = {
  cost_per_registration: ['Cost per registration', inr], cost_per_confirmed_registration: ['Cost per confirmed registration', inr], cost_per_verified_attendee: ['Cost per verified attendee', inr],
  registered_people: ['Registered people', n], verified_attendees: ['Verified attendees', n], spend_inr: ['Spend', inr],
  confirmed_to_attended_rate: ['Show rate (confirmed to attended)', pct], identified_to_registered_rate: ['Identified to registered', pct], session_to_form_start_rate: ['Session to form start', pct], opt_out_rate: ['Opt-out rate', pct],
};
const TREND_LABELS = { registrations: 'Registrations', identified_people: 'Newly identified people', confirmations: 'Confirmation events', cancellations: 'Cancellations', spend_inr: 'Spend (₹)', impressions: 'Impressions', clicks: 'Clicks', landing_page_sessions: 'Landing-page sessions', registration_form_starts: 'Form starts', opt_outs: 'Opt-outs', verified_first_visits: 'First verified visits' };

function heatCell(rate, portfolio, invert = false) {
  if (rate == null) return '<td>–</td>';
  const ratio = portfolio ? rate / portfolio : 1;
  const d = Math.max(-1, Math.min(1, (ratio - 1) / 0.4)) * (invert ? -1 : 1); // diverging around the portfolio rate
  const bg = d >= 0 ? `rgba(37,125,224,${(d * 0.45).toFixed(2)})` : `rgba(220,60,61,${(-d * 0.45).toFixed(2)})`;
  return `<td><span class="heat" style="background:${bg}" data-tip="${pct(rate, 2)} vs portfolio ${pct(portfolio, 2)} (${ratio.toFixed(2)}x)">${pct(rate)}</span></td>`;
}

function viewCampaigns() {
  const { ctx, asOf, ui } = app;
  const ct = E.campaignTable(ctx, asOf);
  const dc = E.decisions(ctx, asOf, app.settings);
  const verdict = Object.fromEntries(dc.rows.map((r) => [r.campaign_id, r.verdict]));
  const [mLabel, mFmt] = CAMPAIGN_METRICS[ui.campaignMetric];
  const rows = [...ct.rows].sort((a, b) => ((a[ui.sort.key] ?? -Infinity) < (b[ui.sort.key] ?? -Infinity) ? -1 : 1) * ui.sort.dir);
  const th = (key, label) => `<th data-sort="${key}" data-action="sort">${esc(label)}${ui.sort.key === key ? (ui.sort.dir < 0 ? ' ↓' : ' ↑') : ''}</th>`;
  const p = ct.portfolio;
  const tr = E.trend(ctx, { metric: ui.trendMetric, granularity: 'week', campaign_id: ui.trendCampaign || null, as_of: asOf });
  const stageCols = [['click_through_rate', 'Impression → click'], ['click_to_session_rate', 'Click → session'], ['session_to_form_start_rate', 'Session → form start'], ['identified_to_registered_rate', 'Identified → registered'], ['registered_to_confirmed_rate', 'Registered → confirmed'], ['confirmed_to_attended_rate', 'Confirmed → attended'], ['opt_out_rate', 'Opt-out']];
  return `
  <div class="head"><div><h1>Campaigns</h1><p>Performance by recorded source campaign as of ${esc(longDate(asOf))}. Edit a campaign or its activity log and every number here updates.</p></div><span class="spacer"></span><button class="btn primary" data-action="new-campaign">New campaign</button></div>
  <div class="grid g2">
    <section class="panel"><div class="row" style="justify-content:space-between"><h2>Compare campaigns</h2>
      <select data-change="campaign-metric" aria-label="Metric">${Object.entries(CAMPAIGN_METRICS).map(([k, [l]]) => `<option value="${k}" ${k === ui.campaignMetric ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div>
      <p class="sub">Dashed line is the all-campaign figure.</p>
      ${C.hbar(ct.rows.map((r) => ({ label: r.campaign_name, value: r[ui.campaignMetric], color: color(r.campaign_id), tip: `${r.campaign_name}\n${mLabel}: ${mFmt(r[ui.campaignMetric])}\nSpend ${inr(r.spend_inr)} · registered ${n(r.registered_people)}` })), { format: mFmt, reference: ['registered_people', 'verified_attendees', 'spend_inr'].includes(ui.campaignMetric) ? null : p[ui.campaignMetric], referenceLabel: 'all' })}
    </section>
    <section class="panel"><div class="row" style="justify-content:space-between"><h2>Weekly trend</h2><span class="row">
      <select data-change="trend-metric" aria-label="Trend metric">${Object.entries(TREND_LABELS).map(([k, l]) => `<option value="${k}" ${k === ui.trendMetric ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
      <select data-change="trend-campaign" aria-label="Campaign"><option value="">All campaigns</option>${ctx.campaigns.map((c) => `<option value="${c.campaign_id}" ${c.campaign_id === ui.trendCampaign ? 'selected' : ''}>${esc(c.campaign_name)}</option>`).join('')}</select></span></div>
      <p class="sub">${esc(TREND_LABELS[ui.trendMetric])} per week (weeks start Monday)${ui.trendCampaign ? ` for ${esc(campaignName(ui.trendCampaign))}` : ''}.</p>
      ${C.vbars((tr.points || []).map((x) => ({ label: x.period_start, value: x.value })), { color: ui.trendCampaign ? color(ui.trendCampaign) : C.SERIES[0], format: ui.trendMetric === 'spend_inr' ? (v) => inr(v) : (v) => n(v) })}
    </section>
  </div>
  <section class="panel" style="margin-top:14px"><h2>Campaign table</h2><p class="sub">Click a column to sort. Costs use net posted spend. Edit opens the campaign; Log opens its daily activity and spend rows.</p>
    <div class="scroll"><table class="dense"><thead><tr>${th('campaign_name', 'Campaign')}<th class="l">Owner</th><th class="l">Verdict</th>${th('spend_inr', 'Spend')}${th('budget_used_pct', 'Budget used')}${th('identified_people', 'Identified')}${th('registered_people', 'Registered')}${th('confirmed', 'Confirmed')}${th('verified_attendees', 'Attended')}${th('cost_per_registration', '₹/reg.')}${th('cost_per_verified_attendee', '₹/attendee')}${th('registrations_last_7_days', 'Last 7d')}<th></th></tr></thead><tbody>
    ${rows.map((r) => `<tr><td><span class="swatch" style="background:${color(r.campaign_id)}"></span>${esc(r.campaign_name)} ${r.status !== 'active' ? `<span class="tag">${esc(r.status)}</span>` : ''}</td><td class="l">${esc(r.owner_name ?? '–')}</td><td class="l"><span class="chip ${verdict[r.campaign_id]?.split(' ')[0]}">${esc(verdict[r.campaign_id] ?? '')}</span></td><td>${inr(r.spend_inr)}</td><td>${r.budget_inr ? pct(r.budget_used_pct, 0) : '<span class="tag">no budget set</span>'}</td><td>${n(r.identified_people)}</td><td>${n(r.registered_people)}</td><td>${n(r.confirmed)}</td><td>${ct.phase === 'pre-event' ? '–' : n(r.verified_attendees)}</td><td>${inr(r.cost_per_registration)}</td><td>${inr(r.cost_per_verified_attendee)}</td><td>${n(r.registrations_last_7_days)} <span class="tag">${r.registrations_last_7_days - r.registrations_previous_7_days >= 0 ? '+' : ''}${r.registrations_last_7_days - r.registrations_previous_7_days}</span></td><td><button class="btn small" data-action="edit-campaign" data-id="${r.campaign_id}">Edit</button> <button class="btn small" data-action="activity-log" data-id="${r.campaign_id}">Log</button></td></tr>`).join('')}
    <tr class="total"><td>All campaigns</td><td></td><td></td><td>${inr(p.spend_inr)}</td><td></td><td>${n(p.identified_people)}</td><td>${n(p.registered_people)}</td><td>${n(p.confirmed)}</td><td>${ct.phase === 'pre-event' ? '–' : n(p.verified_attendees)}</td><td>${inr(p.cost_per_registration)}</td><td>${inr(p.cost_per_verified_attendee)}</td><td>${n(p.registrations_last_7_days)}</td><td></td></tr>
    </tbody></table></div></section>
  <section class="panel" style="margin-top:14px"><h2>Stage conversion against the portfolio</h2><p class="sub">Blue is better than the all-campaign rate, red is worse; the deeper the tint, the larger the gap. For opt-outs a higher rate is worse, so the colours are flipped.</p>
    <div class="scroll"><table><thead><tr><th>Campaign</th>${stageCols.map(([, l]) => `<th>${esc(l)}</th>`).join('')}</tr></thead><tbody>
    ${ct.rows.map((r) => `<tr><td><span class="swatch" style="background:${color(r.campaign_id)}"></span>${esc(r.campaign_name)}</td>${stageCols.map(([k]) => heatCell(r[k], p[k], k === 'opt_out_rate')).join('')}</tr>`).join('')}
    <tr class="total"><td>All campaigns</td>${stageCols.map(([k]) => `<td>${pct(p[k])}</td>`).join('')}</tr></tbody></table></div></section>`;
}

function viewDecisions() {
  const { ctx, asOf } = app;
  const dc = E.decisions(ctx, asOf, app.settings);
  const r = app.settings.rules;
  const order = { stop: 0, change: 1, scale: 2, hold: 3, 'insufficient data': 4 };
  const rows = [...dc.rows].sort((a, b) => order[a.verdict] - order[b.verdict]);
  const byCost = dc.rows.filter((x) => x.cost != null).sort((a, b) => b.cost - a.cost);
  const sim = app.ui.sim ?? { from: byCost[0]?.campaign_id, to: byCost.at(-1)?.campaign_id, amount: 20000 }; // default: dearest campaign to cheapest
  const rule = (key, label, step) => `<label class="f">${esc(label)}<input type="number" step="${step}" data-rule="${key}" value="${r[key]}"></label>`;
  return `
  <div class="head"><div><h1>Scale, change or stop</h1><p>Each verdict comes from the rules on the right applied to the data as of ${esc(longDate(asOf))}, using ${esc(dc.cost_metric_used)}. ${esc(dc.caveat)}</p></div></div>
  <div class="grid" style="grid-template-columns:minmax(0,1.7fr) minmax(0,1fr)">
    <section class="panel"><h2>Verdicts</h2>
      ${rows.map((v) => `<div class="verdict"><div class="who"><span class="swatch" style="background:${color(v.campaign_id)}"></span>${esc(v.campaign_name)}<small>${esc(v.owner_name ?? 'unassigned')} · spend ${inr(v.spend_inr)}</small></div>
        <div><span class="chip ${v.verdict.split(' ')[0]}">${esc(v.verdict)}</span> ${esc(v.reason)}<ul>${v.evidence.map((e) => `<li>${esc(e)}</li>`).join('')}</ul></div>
        <button class="btn small" data-action="task-from-verdict" data-id="${v.campaign_id}">Create task</button></div>`).join('')}
    </section>
    <div class="stack">
      <section class="panel"><h2>Rules</h2><p class="sub">Change a threshold and the verdicts update. Saved in this browser.</p>
        <div class="form">${rule('scale_cost_ratio', 'Scale at or below (× portfolio cost)', 0.05)}${rule('stop_cost_ratio', 'Stop at or above (× portfolio cost)', 0.05)}${rule('max_opt_out_rate', 'Opt-out limit (share)', 0.01)}${rule('min_show_rate', 'Show-rate floor (share)', 0.01)}${rule('bottleneck_ratio', 'Bottleneck below (× portfolio rate)', 0.05)}${rule('min_registrations', 'Minimum registrations to judge', 1)}</div></section>
      <section class="panel"><h2>Projection assumptions</h2><p class="sub">Used only before the event, when no attendance exists yet.</p>
        <div class="form"><label class="f">Expected show rate (share)<input type="number" step="0.01" min="0" max="1" data-setting="expected_show_rate" value="${app.settings.expected_show_rate}"></label><label class="f">Expected walk-ins<input type="number" step="1" min="0" data-setting="expected_walk_ins" value="${app.settings.expected_walk_ins}"></label></div></section>
      <section class="panel"><h2>Budget what-if</h2><p class="sub">Move money between two campaigns at their average cost so far.</p>
        <form data-form="simulate" class="form"><label class="f">From<select name="from">${ctx.campaigns.map((c) => `<option value="${c.campaign_id}" ${sim?.from === c.campaign_id ? 'selected' : ''}>${esc(c.campaign_name)}</option>`).join('')}</select></label>
          <label class="f">To<select name="to">${ctx.campaigns.map((c) => `<option value="${c.campaign_id}" ${sim.to === c.campaign_id ? 'selected' : ''}>${esc(c.campaign_name)}</option>`).join('')}</select></label>
          <label class="f">Amount (₹)<input type="number" name="amount" min="1" step="1" value="${sim?.amount ?? 20000}"></label><div style="align-self:end"><button class="btn primary">Estimate</button></div></form>
        ${sim?.result ? (sim.result.error ? `<p class="err" style="margin-top:10px">${esc(sim.result.error)}</p>` : `<div class="assume" style="margin-top:12px"><strong>${sim.result.estimated_net_change >= 0 ? '+' : ''}${sim.result.estimated_net_change.toFixed(0)} ${esc(sim.result.unit)}</strong> (lose ${sim.result.from.estimated_lost.toFixed(0)} from ${esc(sim.result.from.campaign_name)}, gain ${sim.result.to.estimated_gained.toFixed(0)} in ${esc(sim.result.to.campaign_name)}). ${esc(sim.result.assumption)}</div>`) : ''}</section>
    </div>
  </div>
  <section class="panel" style="margin-top:14px"><div class="row" style="justify-content:space-between"><h2>Targets and budget</h2><button class="btn" data-action="new-target">Add target version</button></div><p class="sub">The version in force at the command-center date drives every "of goal" figure.</p>
    <div class="scroll"><table><thead><tr><th>Version</th><th>Effective from</th><th>Identified people goal</th><th>Registration goal</th><th>Visitors goal</th><th>Budget</th><th></th></tr></thead><tbody>
    ${ctx.targets.map((t, i) => `<tr><td>${esc(t.target_version)} ${E.targetsAsOf(ctx, E.endOfDay(asOf)) === t ? '<span class="tag">in force</span>' : ''}</td><td>${esc(t.effective_at.replace('T', ' '))}</td><td>${n(t.identified_external_people_goal)}</td><td>${n(t.registration_goal)}</td><td>${n(t.unique_external_visitors_goal)}</td><td>${inr(t.marketing_budget_inr)}</td><td><button class="btn small" data-action="edit-target" data-i="${i}">Edit</button></td></tr>`).join('')}</tbody></table></div></section>`;
}

function taskCard(t) {
  const late = t.status !== 'done' && t.due_date && t.due_date < app.asOf;
  const next = { todo: ['doing', 'Start'], doing: ['done', 'Mark done'], done: ['todo', 'Reopen'] }[t.status] || ['todo', 'Reopen'];
  return `<div class="card"><div class="ttl">${esc(t.title)}</div>
    <div class="meta"><span class="chip ${esc(t.priority)}">${esc(t.priority)}</span>${t.campaign_id ? `<span><span class="swatch" style="background:${color(t.campaign_id)}"></span>${esc(campaignName(t.campaign_id))}</span>` : ''}<span>${esc(ownerName(t.owner_id) || 'unassigned')}</span><span class="${late ? 'late' : ''}">due ${esc(t.due_date || '–')}${late ? ' · overdue' : ''}</span>${t.source !== 'manual' ? `<span class="chip ${esc(t.source)}">${t.source === 'ai' ? 'from analyst' : 'sample'}</span>` : ''}</div>
    ${t.evidence ? `<div class="meta" style="margin-top:5px">Evidence: ${esc(t.evidence)}</div>` : ''}
    <div class="acts"><button class="btn small" data-action="move-task" data-id="${t.task_id}" data-to="${next[0]}">${next[1]}</button><button class="btn small" data-action="edit-task" data-id="${t.task_id}">Edit</button></div></div>`;
}
function viewTasks() {
  const { ws, ctx, ui } = app;
  const tasks = ws.db.tasks.filter((t) => !ui.taskOwner || t.owner_id === ui.taskOwner);
  const cols = [['todo', 'To do'], ['doing', 'In progress'], ['done', 'Done']];
  const open = ws.db.tasks.filter((t) => t.status !== 'done');
  const late = open.filter((t) => t.due_date && t.due_date < app.asOf).length;
  return `
  <div class="head"><div><h1>Tasks</h1><p>${n(open.length)} open, ${n(late)} overdue against the command-center date (${esc(app.asOf)}). Tasks drafted by the analyst land here after you confirm them.</p></div><span class="spacer"></span>
    <select data-change="task-owner" aria-label="Filter by owner"><option value="">All owners</option>${[...ctx.ownerById].map(([id, name]) => `<option value="${id}" ${ui.taskOwner === id ? 'selected' : ''}>${esc(name)}</option>`).join('')}</select>
    <button class="btn primary" data-action="new-task">New task</button></div>
  <div class="board">${cols.map(([k, l]) => { const list = tasks.filter((t) => t.status === k).sort((a, b) => (a.due_date || '') < (b.due_date || '') ? -1 : 1); return `<div class="col"><h2><span>${l}</span><span class="tag">${list.length}</span></h2>${list.map(taskCard).join('') || '<p class="empty" style="padding:6px 4px">Nothing here.</p>'}</div>`; }).join('')}</div>`;
}

function viewData() {
  const { ws, ctx, ui, asOf } = app;
  const allRows = E.tableRows(ctx, ui.dataTable, asOf);
  const cols = allRows.length ? Object.keys(allRows[0]) : [];
  const f = ui.dataFilter.trim().toLowerCase();
  const matching = f ? allRows.filter((r) => cols.some((c) => String(r[c] ?? '').toLowerCase().includes(f))) : allRows;
  const shown = matching.slice(0, 50);
  const all = matching.length;
  const counts = [['daily', 'Daily marketing'], ['people', 'People'], ['interactions', 'Interest and engagement'], ['registrations', 'Registrations'], ['history', 'Registration history'], ['checkins', 'Check-ins'], ['campaigns', 'Campaigns']];
  return `
  <div class="head"><div><h1>Data</h1><p>Loaded: ${esc(ws.meta.dataset)}${ws.meta.modified ? ' (edited in this browser)' : ''}. Changes are saved in this browser${Store.storageAvailable ? '' : ' only until the tab closes, because this browser blocks local storage'}.</p></div></div>
  <div class="grid g2">
    <section class="panel"><h2>Source tables</h2><p class="sub">Raw rows as loaded, and rows left after import copies with a repeated ID are removed.</p>
      <div class="scroll"><table><thead><tr><th>Table</th><th>Raw rows</th><th>Import copies removed</th><th>Used</th></tr></thead><tbody>
      ${counts.map(([k, l]) => `<tr><td>${l}</td><td>${n(ctx.quality.raw_rows[k])}</td><td>${n(ctx.quality.duplicate_ids_removed[k] || 0)}${ctx.quality.conflicting_duplicate_ids[k] ? ` <span class="tag">${ctx.quality.conflicting_duplicate_ids[k]} conflicting</span>` : ''}</td><td>${n(ctx[k].length)}</td></tr>`).join('')}</tbody></table></div></section>
    <section class="panel"><h2>Load, save and reset</h2><p class="sub">Test with changed data: upload an edited copy of the dataset and every page and the analyst use it at once.</p>
      <div class="stack">
        <div class="row"><label class="btn primary" style="cursor:pointer">Upload dataset (.xlsx)<input type="file" accept=".xlsx" data-change="upload-xlsx" hidden></label><a class="btn" href="data/Attendee%20Dataset%20(original).xlsx" download>Download the original dataset</a></div>
        <div class="row"><button class="btn" data-action="export-ws">Export workspace (.json)</button><label class="btn" style="cursor:pointer">Import workspace<input type="file" accept=".json" data-change="import-ws" hidden></label></div>
        <div class="row"><button class="btn danger" data-action="reset">Reset to the original dataset</button><span class="tag">removes your edits, tasks and chat</span></div>
        <p class="sub" style="margin:0">The upload must keep the original sheet and column names. Tasks, rules and campaign budgets you set are kept.</p>
      </div></section>
  </div>
  <section class="panel" style="margin-top:14px"><div class="row" style="justify-content:space-between"><h2>Browse a table</h2><span class="row">
    <select data-change="data-table" aria-label="Table">${E.QUERY_TABLES.map((t) => `<option value="${t}" ${t === ui.dataTable ? 'selected' : ''}>${t.replace(/_/g, ' ')}</option>`).join('')}</select>
    <input type="text" placeholder="Filter rows containing…" value="${esc(ui.dataFilter)}" data-input="data-filter" aria-label="Filter rows"></span></div>
    <p class="sub">${n(all)} rows${f ? ' match' : ''} as of ${esc(asOf)}; showing the first ${n(shown.length)}. Fields ending in status, attended or opted_out are derived for the selected date.</p>
    <div class="scroll" style="max-height:420px"><table><thead><tr>${cols.map((c) => `<th class="l">${esc(c)}</th>`).join('')}</tr></thead><tbody>
    ${shown.map((r) => `<tr>${cols.map((c) => `<td class="l">${esc(typeof r[c] === 'number' ? nf.format(r[c]) : r[c] ?? '')}</td>`).join('')}</tr>`).join('')}</tbody></table></div></section>`;
}
// ---------- chat ----------
function md(text) { // small, safe renderer: escape first, then bold, code, bullet lists and pipe tables
  const lines = esc(text).split('\n');
  let html = '', list = null, table = [];
  const inline = (s) => s.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/`([^`]+)`/g, '<code>$1</code>');
  const flushList = () => { if (list) { html += `<${list.tag}>${list.items.map((i) => `<li>${inline(i)}</li>`).join('')}</${list.tag}>`; list = null; } };
  const flushTable = () => {
    if (!table.length) return;
    const rows = table.filter((r) => !/^\s*\|?\s*:?-{2,}/.test(r)).map((r) => r.replace(/^\s*\||\|\s*$/g, '').split('|').map((c) => inline(c.trim())));
    html += `<div class="scroll"><table><thead><tr>${rows[0].map((c) => `<th class="l">${c}</th>`).join('')}</tr></thead><tbody>${rows.slice(1).map((r) => `<tr>${r.map((c) => `<td class="l">${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
    table = [];
  };
  for (const line of lines) {
    if (/^\s*\|.*\|\s*$/.test(line)) { flushList(); table.push(line); continue; }
    flushTable();
    const b = /^\s*[-*•]\s+(.*)$/.exec(line), o = /^\s*\d+[.)]\s+(.*)$/.exec(line), h = /^#{1,4}\s+(.*)$/.exec(line);
    if (b || o) { const tag = b ? 'ul' : 'ol'; if (!list || list.tag !== tag) { flushList(); list = { tag, items: [] }; } list.items.push((b || o)[1]); continue; }
    flushList();
    if (h) html += `<p><strong>${inline(h[1])}</strong></p>`; else if (line.trim()) html += `<p>${inline(line)}</p>`;
  }
  flushList(); flushTable();
  return html;
}
function proposalCard(id) {
  const p = app.proposals.get(id);
  if (!p) return '';
  const actions = p.status === 'pending' ? `<div class="row" style="margin-top:8px"><button class="btn primary small" data-action="confirm-proposal" data-id="${id}">Confirm</button><button class="btn small" data-action="discard-proposal" data-id="${id}">Discard</button></div>` : `<p class="trace">${p.status === 'confirmed' ? `Confirmed. ${esc(p.resultText || '')}` : 'Discarded. Nothing was changed.'}</p>`;
  if (p.kind === 'tasks') return `<div class="proposal"><h3>Proposed tasks (${p.tasks.length})</h3>${p.tasks.map((t) => `<div class="item"><strong>${esc(t.title)}</strong><small>${esc(ownerName(t.owner_id))} · due ${esc(t.due_date)} · ${esc(t.priority)}${t.campaign_id ? ` · ${esc(campaignName(t.campaign_id))}` : ''}</small>${t.evidence ? `<small>Evidence: ${esc(t.evidence)}</small>` : ''}</div>`).join('')}${actions}</div>`;
  return `<div class="proposal"><h3>Proposed change to ${esc(p.campaign_name)}</h3><div class="item">${p.change.status ? `Status: ${esc(p.current.status)} → <strong>${esc(p.change.status)}</strong><br>` : ''}${p.change.budget_inr != null ? `Budget: ${p.current.budget_inr == null ? 'not set' : inr(p.current.budget_inr)} → <strong>${inr(p.change.budget_inr)}</strong>` : ''}<small>${esc(p.reason)}</small></div>${actions}</div>`;
}
const STARTERS = ['Which campaigns should we scale, change or stop, and why?', 'Where is the biggest bottleneck in the funnel right now?', 'What was the cost per verified attendee for each campaign?', 'Which colleges did most attendees come from?'];
function renderChat() {
  const el = $('#chat');
  if (el.hidden) return;
  const c = app.chat;
  const status = !app.ai.checked ? 'checking connection…' : app.ai.ok && app.ai.key ? `connected · ${esc(app.ai.model)}` : app.ai.ok ? 'server has no NVIDIA_API_KEY' : 'AI endpoint not reachable';
  el.innerHTML = `
    <div class="chat-head"><div style="flex:1"><h2>Growth analyst</h2><small>Answers from this workspace as of ${esc(app.asOf)} · ${status}</small></div><button class="btn small" data-action="new-chat">New chat</button><button class="btn small" data-action="toggle-chat" aria-label="Close analyst">Close</button></div>
    <div class="chat-log" id="chat-log">
      ${c.messages.length ? '' : `<div class="msg bot"><div class="body"><p>Ask about performance, bottlenecks or what to do next. I read the same tables as the dashboard, show which lookups I ran, and say so when the data cannot answer.</p></div><div class="starters">${STARTERS.map((s) => `<button class="btn" data-action="starter">${esc(s)}</button>`).join('')}</div></div>`}
      ${c.messages.map((m) => m.role === 'user' ? `<div class="msg user">${esc(m.text)}</div>` : m.role === 'error' ? `<div class="msg err"><strong>The analyst could not answer.</strong> ${esc(m.text)}</div>` : m.role === 'note' ? `<div class="msg note">${esc(m.text)}</div>` : `<div class="msg bot"><div class="body">${md(m.text)}</div>${(m.proposals || []).map(proposalCard).join('')}${m.tools?.length ? `<details class="trace"><summary>${m.tools.length} data lookup${m.tools.length > 1 ? 's' : ''} behind this answer</summary>${m.tools.map((t) => `<code>${esc(t.name)}(${esc(JSON.stringify(t.args))})${t.ok ? '' : ` → error: ${esc(t.error)}`}</code>`).join('')}</details>` : ''}</div>`).join('')}
      ${c.busy ? `<div class="msg note"><span class="dot3">Working${app.turn?.tools.length ? ` · ${app.turn.tools.length} lookup${app.turn.tools.length > 1 ? 's' : ''} so far` : ''}</span></div>` : ''}
    </div>
    <form class="chat-form" data-form="chat"><textarea name="q" placeholder="Ask about this campaign's data…" aria-label="Message the analyst" ${c.busy ? 'disabled' : ''}></textarea><button class="btn primary" ${c.busy ? 'disabled' : ''}>Send</button></form>`;
  const log = $('#chat-log'); log.scrollTop = log.scrollHeight;
}
async function checkAi() {
  try { const r = await fetch('api/chat'); const j = await r.json(); app.ai = { checked: true, ok: r.ok && j.ok === true, model: j.model, key: j.key_configured }; }
  catch { app.ai = { checked: true, ok: false, model: null, key: false }; }
  renderChat();
}
async function ask(text) {
  const c = app.chat;
  if (c.busy || !text.trim()) return;
  c.messages.push({ role: 'user', text: text.trim() });
  c.busy = true; app.turn = { tools: [], proposals: [] };
  renderChat();
  const before = c.contents.length;
  try {
    const answer = await runTurn(app, c, text.trim(), (ev) => { if (ev.type === 'tool') { app.turn.tools.push(ev); renderChat(); } });
    c.messages.push({ role: 'bot', text: answer, tools: app.turn.tools, proposals: app.turn.proposals });
  } catch (e) {
    c.contents.length = before; // drop the failed turn so the history stays valid
    c.messages.push({ role: 'error', text: e.message });
  }
  c.busy = false; app.turn = null;
  saveChat(); renderChat();
}
function saveChat() { app.ws.chat = { format: CHAT_FORMAT, contents: app.chat.contents, messages: app.chat.messages, pendingNotes: app.chat.pendingNotes, proposals: [...app.proposals.values()] }; Store.saveChat(app.ws); }
async function resolveProposal(id, confirm) {
  const p = app.proposals.get(id);
  if (!p || p.status !== 'pending') return;
  if (!confirm) {
    p.status = 'discarded';
    app.chat.pendingNotes.push(`The user DISCARDED proposal ${id}. Nothing was changed.`);
  } else if (p.kind === 'tasks') {
    const ids = p.tasks.map((t) => { const task = { task_id: nextTaskId(), ...t, status: 'todo', source: 'ai', created_at: new Date().toISOString().slice(0, 19) }; app.ws.db.tasks.push(task); return task.task_id; });
    p.status = 'confirmed'; p.resultText = `Created ${ids.join(', ')}.`;
    app.chat.pendingNotes.push(`The user CONFIRMED proposal ${id}. Tasks now on the board: ${ids.join(', ')}.`);
    await Store.saveTables(app.ws, ['tasks']); refresh();
    toast(`${ids.length} task${ids.length > 1 ? 's' : ''} added to the board`);
  } else {
    const c = app.ws.db.campaigns.find((x) => x.campaign_id === p.campaign_id);
    Object.assign(c, p.change);
    p.status = 'confirmed'; p.resultText = `${p.campaign_name} updated.`;
    app.chat.pendingNotes.push(`The user CONFIRMED proposal ${id}. ${p.campaign_name} is now ${JSON.stringify(p.change)}.`);
    await Store.saveTables(app.ws, ['campaigns']); refresh();
    toast(`${p.campaign_name} updated`);
  }
  saveChat(); render();
}

// ---------- modals and forms ----------
const modal = () => $('#modal');
function openModal(html) { const m = modal(); m.innerHTML = `<div class="dlg">${html}</div>`; if (!m.open) m.showModal(); }
function closeModal() { if (modal().open) modal().close(); }
const field = (label, name, value, type = 'text', attrs = '') => `<label class="f">${esc(label)}<input type="${type}" name="${name}" value="${esc(value ?? '')}" ${attrs}></label>`;
const ownerSelect = (value) => `<label class="f">Owner<input type="text" name="owner_name" list="owner-list" value="${esc(ownerName(value))}" placeholder="Pick or type a new name"><datalist id="owner-list">${[...app.ctx.ownerById.values()].map((o) => `<option value="${esc(o)}">`).join('')}</datalist></label>`;
function ownerIdFor(name) {
  const clean = String(name || '').trim();
  if (!clean) return null;
  const found = [...app.ctx.ownerById].find(([, v]) => v.toLowerCase() === clean.toLowerCase());
  if (found) return found[0];
  const next = 'T' + String(Math.max(0, ...app.ws.db.owners.map((o) => Number(String(o.owner_id).slice(1)) || 0)) + 1).padStart(2, '0');
  app.ws.db.owners.push({ owner_id: next, owner_name: clean });
  return next;
}
const nextTaskId = () => 'TASK-' + String(Math.max(0, ...app.ws.db.tasks.map((t) => Number(String(t.task_id).split('-')[1]) || 0)) + 1).padStart(4, '0');
const foot = (del) => `<div class="foot">${del ? `<button type="button" class="btn danger" data-action="${del[0]}" data-id="${esc(del[1])}" style="margin-right:auto">Delete</button>` : ''}<button type="button" class="btn" data-action="close-modal">Cancel</button><button class="btn primary">Save changes</button></div>`;

function campaignForm(id) {
  const c = id ? app.ctx.campaignById.get(id) : { status: 'planned', planned_start_at: `${app.asOf}T09:00:00`, planned_end_at: app.ctx.event.event_ends_at };
  openModal(`<h2>${id ? 'Edit campaign' : 'New campaign'}</h2><form data-form="campaign" data-id="${esc(id || '')}"><div class="form">
    ${field('Name', 'campaign_name', c.campaign_name, 'text', 'required')}${field('Channel', 'channel', c.channel)}
    ${ownerSelect(c.owner_id)}<label class="f">Status<select name="status">${['planned', 'active', 'paused', 'stopped'].map((s) => `<option ${s === (c.status ?? 'active') ? 'selected' : ''}>${s}</option>`).join('')}</select></label>
    ${field('Budget allocation (₹, optional)', 'budget_inr', c.budget_inr, 'number', 'min="0" step="1"')}${field('Planned start', 'planned_start_at', E.dayOf(c.planned_start_at), 'date')}
    <label class="f wide">Target audience<textarea name="target_audience" rows="2">${esc(c.target_audience ?? '')}</textarea></label>
    <label class="f wide">Objective<textarea name="objective" rows="2">${esc(c.objective ?? '')}</textarea></label></div><p class="err" data-err></p>${foot()}</form>`);
}
function activityLog(id) {
  const rows = app.ctx.daily.filter((r) => r.campaign_id === id).sort((a, b) => (a.activity_date < b.activity_date ? 1 : -1));
  openModal(`<h2>Activity log · ${esc(campaignName(id))}</h2><p class="sub" style="margin-bottom:10px">One row per day of anonymous platform counts and posted spend. Negative spend is a vendor credit.</p>
    <div class="row" style="margin-bottom:10px"><button class="btn primary" data-action="new-activity" data-id="${id}">Add a day</button><span class="tag">${rows.length} rows</span></div>
    <div class="scroll" style="max-height:52vh"><table><thead><tr><th>Date</th><th>Impressions</th><th>Clicks</th><th>Reach</th><th>Sessions</th><th>Form starts</th><th>Spend</th><th></th></tr></thead><tbody>
    ${rows.map((r) => `<tr><td>${esc(r.activity_date)}</td><td>${n(r.impressions)}</td><td>${n(r.clicks)}</td><td>${n(r.reported_reach)}</td><td>${n(r.landing_page_sessions)}</td><td>${n(r.registration_starts)}</td><td>${inr(r.marketing_spend_inr)}</td><td><button class="btn small" data-action="edit-activity" data-id="${esc(r.activity_id)}">Edit</button></td></tr>`).join('')}</tbody></table></div>
    <div class="foot"><button class="btn" data-action="close-modal">Done</button></div>`);
}
function activityForm(campaignId, activityId) {
  const r = activityId ? app.ws.db.daily.find((x) => x.activity_id === activityId) : { campaign_id: campaignId, activity_date: app.asOf, impressions: 0, clicks: 0, reported_reach: 0, landing_page_sessions: 0, registration_starts: 0, marketing_spend_inr: 0 };
  const num = (l, k) => field(l, k, r[k], 'number', 'step="1" required');
  openModal(`<h2>${activityId ? 'Edit' : 'Add'} a day · ${esc(campaignName(r.campaign_id))}</h2><form data-form="activity" data-id="${esc(activityId || '')}" data-campaign="${esc(r.campaign_id)}"><div class="form">
    ${field('Date', 'activity_date', r.activity_date, 'date', 'required')}${num('Spend posted (₹)', 'marketing_spend_inr')}${num('Impressions', 'impressions')}${num('Clicks', 'clicks')}${num('Reported reach', 'reported_reach')}${num('Landing-page sessions', 'landing_page_sessions')}${num('Registration form starts', 'registration_starts')}</div>
    <p class="err" data-err></p>${foot(activityId ? ['delete-activity', activityId] : null)}</form>`);
}
function targetForm(i) {
  const t = i != null ? app.ws.db.targets[i] : { ...(E.targetsAsOf(app.ctx, E.endOfDay(app.asOf)) || {}), effective_at: `${app.asOf}T09:00:00`, target_version: '' };
  openModal(`<h2>${i != null ? 'Edit target version' : 'Add target version'}</h2><form data-form="target" data-i="${i ?? ''}"><div class="form">
    ${field('Version name', 'target_version', t.target_version, 'text', 'required')}${field('Effective from', 'effective_at', E.dayOf(t.effective_at), 'date', 'required')}
    ${field('Identified external people goal', 'identified_external_people_goal', t.identified_external_people_goal, 'number', 'min="0" required')}${field('Registration goal', 'registration_goal', t.registration_goal, 'number', 'min="0" required')}
    ${field('Verified external visitors goal', 'unique_external_visitors_goal', t.unique_external_visitors_goal, 'number', 'min="0" required')}${field('Marketing budget (₹)', 'marketing_budget_inr', t.marketing_budget_inr, 'number', 'min="0" required')}</div>
    <p class="err" data-err></p>${foot(i != null && app.ws.db.targets.length > 1 ? ['delete-target', i] : null)}</form>`);
}
function taskForm(id, preset = {}) {
  const t = id ? app.ws.db.tasks.find((x) => x.task_id === id) : { status: 'todo', priority: 'medium', due_date: E.addDays(app.asOf, 7), ...preset };
  openModal(`<h2>${id ? 'Edit task' : 'New task'}</h2><form data-form="task" data-id="${esc(id || '')}"><div class="form">
    <label class="f wide">Title<input type="text" name="title" value="${esc(t.title ?? '')}" required></label>
    <label class="f wide">Details<textarea name="description" rows="2">${esc(t.description ?? '')}</textarea></label>
    <label class="f">Campaign<select name="campaign_id"><option value="">Not tied to a campaign</option>${app.ctx.campaigns.map((c) => `<option value="${c.campaign_id}" ${c.campaign_id === t.campaign_id ? 'selected' : ''}>${esc(c.campaign_name)}</option>`).join('')}</select></label>${ownerSelect(t.owner_id)}
    ${field('Due date', 'due_date', t.due_date, 'date', 'required')}<label class="f">Priority<select name="priority">${['high', 'medium', 'low'].map((p) => `<option ${p === t.priority ? 'selected' : ''}>${p}</option>`).join('')}</select></label>
    <label class="f">Status<select name="status">${[['todo', 'To do'], ['doing', 'In progress'], ['done', 'Done']].map(([k, l]) => `<option value="${k}" ${k === t.status ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <label class="f wide">Evidence (the number behind this task)<input type="text" name="evidence" value="${esc(t.evidence ?? '')}"></label></div>
    <p class="err" data-err></p>${foot(id ? ['delete-task', id] : null)}</form>`);
}

async function submitForm(form) {
  const f = Object.fromEntries(new FormData(form));
  const kind = form.dataset.form;
  const fail = (m) => { const e = $('[data-err]', form); if (e) e.textContent = m; };
  const db = app.ws.db;
  if (kind === 'chat') { form.q.value = ''; return ask(f.q); }
  if (kind === 'simulate') {
    app.ui.sim = { from: f.from, to: f.to, amount: Number(f.amount), result: f.from === f.to ? { error: 'Pick two different campaigns.' } : E.simulateReallocation(app.ctx, app.asOf, f.from, f.to, Number(f.amount)) };
    return render();
  }
  if (kind === 'campaign') {
    if (!f.campaign_name.trim()) return fail('Give the campaign a name.');
    const owner_id = ownerIdFor(f.owner_name);
    const patch = { campaign_name: f.campaign_name.trim(), channel: f.channel.trim() || 'other', owner_id, owner_name: owner_id ? db.owners.find((o) => o.owner_id === owner_id).owner_name : null, status: f.status, budget_inr: f.budget_inr === '' ? null : Number(f.budget_inr), planned_start_at: f.planned_start_at ? `${f.planned_start_at}T09:00:00` : null, target_audience: f.target_audience, objective: f.objective };
    if (form.dataset.id) Object.assign(db.campaigns.find((c) => c.campaign_id === form.dataset.id), patch);
    else db.campaigns.push({ campaign_id: 'C' + String(Math.max(0, ...db.campaigns.map((c) => Number(String(c.campaign_id).slice(1)) || 0)) + 1).padStart(2, '0'), created_at: `${app.asOf}T09:00:00`, planned_end_at: app.ctx.event.event_ends_at, ...patch });
    closeModal(); await commit(['campaigns', 'owners']); return toast('Campaign saved');
  }
  if (kind === 'activity') {
    const keys = ['impressions', 'clicks', 'reported_reach', 'landing_page_sessions', 'registration_starts', 'marketing_spend_inr'];
    const vals = Object.fromEntries(keys.map((k) => [k, Number(f[k])]));
    if (keys.some((k) => !Number.isFinite(vals[k]))) return fail('Every count must be a number.');
    if (keys.slice(0, 5).some((k) => vals[k] < 0)) return fail('Counts cannot be negative. Only spend can be negative (a vendor credit).');
    if (!f.activity_date) return fail('Pick a date.');
    const cid = form.dataset.campaign;
    if (form.dataset.id) Object.assign(db.daily.find((r) => r.activity_id === form.dataset.id), { activity_date: f.activity_date, ...vals });
    else db.daily.push({ activity_id: `AD-${cid}-M${Date.now().toString(36)}`, campaign_id: cid, activity_date: f.activity_date, ...vals, platform: 'manual entry' });
    await commit(['daily']); activityLog(cid); return toast('Activity saved');
  }
  if (kind === 'target') {
    const t = { effective_at: `${f.effective_at}T09:00:00`, target_version: f.target_version.trim(), identified_external_people_goal: Number(f.identified_external_people_goal), registration_goal: Number(f.registration_goal), unique_external_visitors_goal: Number(f.unique_external_visitors_goal), marketing_budget_inr: Number(f.marketing_budget_inr) };
    if (!t.target_version) return fail('Name this version.');
    if (form.dataset.i !== '') db.targets[Number(form.dataset.i)] = t; else db.targets.push(t);
    db.targets.sort((a, b) => (a.effective_at < b.effective_at ? -1 : 1));
    closeModal(); await commit(['targets']); return toast('Targets saved');
  }
  if (kind === 'task') {
    if (!f.title.trim()) return fail('Give the task a title.');
    const patch = { title: f.title.trim(), description: f.description, campaign_id: f.campaign_id || null, owner_id: ownerIdFor(f.owner_name), due_date: f.due_date, priority: f.priority, status: f.status, evidence: f.evidence };
    if (form.dataset.id) Object.assign(db.tasks.find((t) => t.task_id === form.dataset.id), patch);
    else db.tasks.push({ task_id: nextTaskId(), source: 'manual', created_at: new Date().toISOString().slice(0, 19), ...patch });
    closeModal(); await commit(['tasks', 'owners']); return toast('Task saved');
  }
}

// ---------- actions ----------
const armed = new WeakSet();
function confirmTwice(btn, label = 'Click again to confirm') { // destructive actions need a second click
  if (armed.has(btn)) return true;
  armed.add(btn); btn.textContent = label; setTimeout(() => armed.delete(btn), 4000);
  return false;
}
async function act(action, el) {
  const id = el.dataset.id;
  const db = app.ws.db;
  switch (action) {
    case 'jump': return setAsOf(el.dataset.date);
    case 'toggle-chat': { const c = $('#chat'); c.hidden = !c.hidden; if (!c.hidden) { renderChat(); if (!app.ai.checked) checkAi(); $('textarea', c)?.focus(); } return; }
    case 'new-chat': app.chat = { contents: [], messages: [], pendingNotes: [], busy: false }; app.proposals = new Map(); saveChat(); return renderChat();
    case 'starter': return ask(el.textContent);
    case 'confirm-proposal': return resolveProposal(id, true);
    case 'discard-proposal': return resolveProposal(id, false);
    case 'sort': { const k = el.dataset.sort; app.ui.sort = { key: k, dir: app.ui.sort.key === k ? -app.ui.sort.dir : -1 }; return render(); }
    case 'new-campaign': return campaignForm(null);
    case 'edit-campaign': return campaignForm(id);
    case 'activity-log': return activityLog(id);
    case 'new-activity': return activityForm(id, null);
    case 'edit-activity': return activityForm(null, id);
    case 'delete-activity': { if (!confirmTwice(el)) return; const row = db.daily.find((r) => r.activity_id === id); db.daily = db.daily.filter((r) => r.activity_id !== id); await commit(['daily']); activityLog(row.campaign_id); return toast('Row deleted'); }
    case 'new-target': return targetForm(null);
    case 'edit-target': return targetForm(Number(el.dataset.i));
    case 'delete-target': { if (!confirmTwice(el)) return; db.targets.splice(Number(id), 1); closeModal(); await commit(['targets']); return toast('Target version deleted'); }
    case 'new-task': return taskForm(null);
    case 'edit-task': return taskForm(id);
    case 'delete-task': { if (!confirmTwice(el)) return; db.tasks = db.tasks.filter((t) => t.task_id !== id); closeModal(); await commit(['tasks']); return toast('Task deleted'); }
    case 'move-task': { db.tasks.find((t) => t.task_id === id).status = el.dataset.to; return commit(['tasks']); }
    case 'task-from-verdict': {
      const v = E.decisions(app.ctx, app.asOf, app.settings).rows.find((r) => r.campaign_id === id);
      const verb = { scale: 'Scale', change: 'Fix', stop: 'Cut or pause', hold: 'Review', 'insufficient data': 'Gather more data on' }[v.verdict];
      return taskForm(null, { title: `${verb} ${v.campaign_name}`, description: v.reason, campaign_id: id, owner_id: app.ctx.campaignById.get(id)?.owner_id, priority: v.verdict === 'stop' ? 'high' : 'medium', evidence: `${v.evidence[0] ?? ''} (as of ${app.asOf})` });
    }
    case 'close-modal': return closeModal();
    case 'export-ws': { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([Store.exportWorkspace(app.ws)], { type: 'application/json' })); a.download = `growth-center-workspace-${app.asOf}.json`; a.click(); return; }
    case 'reset': { if (!confirmTwice(el, 'Click again to erase edits and reset')) return; app.ws = await Store.resetWorkspace(); app.chat = { contents: [], messages: [], pendingNotes: [], busy: false }; app.proposals = new Map(); refresh(); app.asOf = app.ctx.maxDate; render(); return toast('Reset to the original dataset'); }
  }
}
async function change(kind, el) {
  const ui = app.ui;
  if (kind === 'campaign-metric') ui.campaignMetric = el.value;
  else if (kind === 'trend-metric') ui.trendMetric = el.value;
  else if (kind === 'trend-campaign') ui.trendCampaign = el.value;
  else if (kind === 'task-owner') ui.taskOwner = el.value;
  else if (kind === 'data-table') { ui.dataTable = el.value; ui.dataFilter = ''; }
  else if (kind === 'upload-xlsx') {
    const file = el.files[0]; if (!file) return;
    try { const tables = await parseDatasetXlsx(await file.arrayBuffer()); await Store.replaceDataset(app.ws, tables, `Uploaded: ${file.name}`); refresh(); app.asOf = app.ctx.maxDate; toast('Dataset loaded'); }
    catch (e) { return openModal(`<h2>The dataset could not be loaded</h2><p>${esc(e.message)}</p><p class="sub" style="margin-top:8px">Nothing was changed.</p><div class="foot"><button class="btn primary" data-action="close-modal">Close</button></div>`); }
  } else if (kind === 'import-ws') {
    const file = el.files[0]; if (!file) return;
    try { await Store.importWorkspace(app.ws, await file.text()); refresh(); app.asOf = app.ctx.maxDate; toast('Workspace imported'); }
    catch (e) { return openModal(`<h2>The workspace could not be imported</h2><p>${esc(e.message)}</p><div class="foot"><button class="btn primary" data-action="close-modal">Close</button></div>`); }
  }
  render();
}

// ---------- render + wiring ----------
const VIEWS = { overview: viewOverview, campaigns: viewCampaigns, decisions: viewDecisions, tasks: viewTasks, data: viewData };
function render() {
  renderClock();
  document.querySelectorAll('#rail a').forEach((a) => a.classList.toggle('on', a.dataset.nav === app.view));
  $('#banner').textContent = Store.storageAvailable ? '' : 'This browser is blocking local storage, so changes will be lost when you close the tab.';
  $('#rail-note').textContent = `${app.ws.meta.dataset}${app.ws.meta.modified ? ', edited' : ''}. All figures are synthetic.`;
  $('#view').innerHTML = VIEWS[app.view]();
  renderChat();
}
function route() { const v = location.hash.slice(1); app.view = VIEWS[v] ? v : 'overview'; if (app.ws) { render(); window.scrollTo(0, 0); } }

document.addEventListener('click', (e) => { const el = e.target.closest('[data-action]'); if (el) { e.preventDefault(); act(el.dataset.action, el); } });
document.addEventListener('submit', (e) => { const form = e.target.closest('[data-form]'); if (form) { e.preventDefault(); submitForm(form); } });
document.addEventListener('change', async (e) => {
  const el = e.target;
  if (el.id === 'asof-date') return setAsOf(el.value);
  if (el.dataset.change) return change(el.dataset.change, el);
  if (el.dataset.rule) { const v = Number(el.value); if (Number.isFinite(v) && v >= 0) { app.settings.rules[el.dataset.rule] = v; await Store.saveSettings(app.ws); render(); } return; }
  if (el.dataset.setting) { const v = Number(el.value); if (Number.isFinite(v) && v >= 0) { app.settings[el.dataset.setting] = v; await Store.saveSettings(app.ws); render(); } }
});
document.addEventListener('input', (e) => {
  const el = e.target;
  if (el.id === 'asof-range') { app.asOf = E.addDays(app.ctx.minDate, Number(el.value)); $('#view').innerHTML = VIEWS[app.view](); $('.clock-date').textContent = longDate(app.asOf); $('#asof-date').value = app.asOf; }
  if (el.dataset.input === 'data-filter') { app.ui.dataFilter = el.value; clearTimeout(change.t); change.t = setTimeout(() => { render(); const i = $('[data-input="data-filter"]'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }, 250); }
});
document.addEventListener('change', (e) => { if (e.target.id === 'asof-range') render(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && e.target.matches('.chat-form textarea')) { e.preventDefault(); e.target.form.requestSubmit(); } });
document.addEventListener('mouseover', (e) => { const el = e.target.closest('[data-tip]'); const tip = $('#tip'); if (!el) { tip.hidden = true; return; } tip.textContent = el.dataset.tip; tip.hidden = false; });
document.addEventListener('mousemove', (e) => { const tip = $('#tip'); if (tip.hidden) return; tip.style.left = Math.min(window.innerWidth - tip.offsetWidth - 8, e.clientX + 14) + 'px'; tip.style.top = Math.min(window.innerHeight - tip.offsetHeight - 8, e.clientY + 14) + 'px'; });
window.addEventListener('hashchange', route);

(async function start() {
  try {
    app.ws = await Store.loadWorkspace();
    refresh();
    app.asOf = app.ctx.maxDate;
    // a chat saved in an older format cannot be replayed, so it starts fresh
    if (app.ws.chat?.messages && app.ws.chat.format === CHAT_FORMAT) { app.chat = { contents: app.ws.chat.contents || [], messages: app.ws.chat.messages, pendingNotes: app.ws.chat.pendingNotes || [], busy: false }; app.proposals = new Map((app.ws.chat.proposals || []).map((p) => [p.id, p])); }
    route();
    if (!app.ws) return;
    render();
  } catch (e) {
    $('#view').innerHTML = `<div class="panel"><h2>The workspace could not be loaded</h2><p>${esc(e.message)}</p><p class="sub" style="margin-top:8px">Serve this folder over HTTP (for example <code>node dev-server.mjs</code>); opening index.html straight from disk blocks module and data loading.</p></div>`;
  }
})();
