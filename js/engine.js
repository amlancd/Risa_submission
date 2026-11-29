// Growth Center analytics engine.
// Pure functions over the workspace tables. No DOM, no network: the same file runs in
// the browser, in the AI tool layer and in the Node tests.
//
// Conventions taken from the dataset's "Read me" sheet:
//  - every timestamp is IST; values are kept as naive ISO strings (YYYY-MM-DDTHH:MM:SS)
//    and compared as strings, so no timezone conversion can shift a day boundary
//  - a selected date means the END of that day
//  - rows that repeat a stable source ID are import copies and count once
//  - status at a date = latest registration-history version effective on or before it
//  - attendance = distinct EXTERNAL people with an admitted + verified check-in

export const SOURCE_TABLES = ['event', 'targets', 'campaigns', 'daily', 'people', 'interactions', 'registrations', 'history', 'checkins', 'owners'];

const ID_FIELD = { daily: 'activity_id', people: 'person_id', interactions: 'interaction_id', registrations: 'registration_id', history: 'history_id', checkins: 'event_id', campaigns: 'campaign_id' };

export const DEFAULT_SETTINGS = {
  expected_show_rate: 0.75,      // ASSUMPTION used only for pre-event projections
  expected_walk_ins: 0,          // ASSUMPTION used only for pre-event projections
  rules: {
    min_registrations: 30,       // below this a campaign verdict is "insufficient data"
    min_days_active: 14,
    scale_cost_ratio: 0.85,      // cost vs portfolio blended cost at or below this => scale
    stop_cost_ratio: 1.3,        // at or above this (with a quality flag) => stop
    max_opt_out_rate: 0.08,
    min_show_rate: 0.65,         // only checked once the event has started
    bottleneck_ratio: 0.8,       // stage rate below 80% of portfolio rate => bottleneck
  },
};

export const endOfDay = (d) => `${d}T23:59:59`;
export const dayOf = (ts) => (ts ? String(ts).slice(0, 10) : null);
const safeDiv = (a, b) => (b ? a / b : null);
const num = (v) => (typeof v === 'number' && isFinite(v) ? v : Number(v) || 0);

export function addDays(date, n) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export function daysBetween(a, b) { // b - a in whole days
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
}
export function weekStart(date) { // Monday of that week
  const d = new Date(`${date}T00:00:00Z`);
  const dow = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - dow);
  return d.toISOString().slice(0, 10);
}

function dedupe(rows, idField) {
  const seen = new Map();
  const out = [];
  let exact = 0, conflicting = 0;
  for (const r of rows) {
    const id = r[idField];
    if (seen.has(id)) {
      if (JSON.stringify(seen.get(id)) === JSON.stringify(r)) exact++; else conflicting++;
      continue;
    }
    seen.set(id, r);
    out.push(r);
  }
  return { rows: out, exact, conflicting };
}

// Build de-duplicated tables and lookup indexes once per data version.
export function prepare(db) {
  const quality = { raw_rows: {}, duplicate_ids_removed: {}, conflicting_duplicate_ids: {}, notes: [] };
  const t = {};
  for (const name of ['daily', 'people', 'interactions', 'registrations', 'history', 'checkins', 'campaigns']) {
    const raw = db[name] || [];
    const d = dedupe(raw, ID_FIELD[name]);
    t[name] = d.rows;
    quality.raw_rows[name] = raw.length;
    if (d.exact) quality.duplicate_ids_removed[name] = d.exact;
    if (d.conflicting) quality.conflicting_duplicate_ids[name] = d.conflicting;
  }
  const personById = new Map(t.people.map((p) => [p.person_id, p]));
  const campaignById = new Map(t.campaigns.map((c) => [c.campaign_id, c]));
  const ownerById = new Map((db.owners || []).map((o) => [o.owner_id, o.owner_name]));
  const regById = new Map(t.registrations.map((r) => [r.registration_id, r]));
  const regsByPerson = new Map();
  for (const r of t.registrations) {
    if (!regsByPerson.has(r.person_id)) regsByPerson.set(r.person_id, []);
    regsByPerson.get(r.person_id).push(r);
  }
  const historyByReg = new Map();
  for (const h of t.history) {
    if (!historyByReg.has(h.registration_id)) historyByReg.set(h.registration_id, []);
    historyByReg.get(h.registration_id).push(h);
  }
  for (const list of historyByReg.values()) {
    list.sort((a, b) => (a.effective_at < b.effective_at ? -1 : a.effective_at > b.effective_at ? 1 : a.history_id < b.history_id ? -1 : 1));
  }
  const orphanCheckins = t.checkins.filter((c) => !personById.has(c.person_id)).length;
  if (orphanCheckins) quality.notes.push(`${orphanCheckins} check-in rows reference a person_id missing from People; they are excluded from external-visitor counts.`);
  const event = db.event || {};
  let maxDate = event.history_end || '1970-01-01';
  let minDate = event.history_start || '9999-12-31';
  const bump = (d) => { if (d) { if (d > maxDate) maxDate = d; if (d < minDate) minDate = d; } };
  for (const r of t.daily) bump(r.activity_date);
  for (const r of t.registrations) bump(dayOf(r.registered_at));
  for (const r of t.checkins) bump(dayOf(r.occurred_at));
  for (const r of t.people) bump(dayOf(r.first_seen_at));
  return { db, ...t, event, targets: db.targets || [], tasks: db.tasks || [], personById, campaignById, ownerById, regById, regsByPerson, historyByReg, quality, minDate, maxDate };
}

const isExternal = (ctx, personId) => ctx.personById.get(personId)?.person_type === 'external';

export function statusAsOf(ctx, registrationId, cutoff) {
  const list = ctx.historyByReg.get(registrationId);
  if (!list) return null;
  let s = null;
  for (const h of list) { if (h.effective_at <= cutoff) s = h.status; else break; }
  return s;
}

export function targetsAsOf(ctx, cutoff) {
  let cur = null;
  for (const t of [...ctx.targets].sort((a, b) => (a.effective_at < b.effective_at ? -1 : 1))) {
    if (t.effective_at <= cutoff) cur = t;
  }
  return cur;
}

// Distinct external people with an admitted + verified check-in on or before the cutoff.
function verifiedVisitors(ctx, cutoff) {
  const visitors = new Map(); // person_id -> Set of days
  let events = 0, nonExternal = new Set();
  for (const c of ctx.checkins) {
    if (c.occurred_at > cutoff) continue;
    if (c.result !== 'admitted' || c.verification !== 'verified') continue;
    const p = ctx.personById.get(c.person_id);
    if (!p) continue;
    if (p.person_type !== 'external') { nonExternal.add(c.person_id); continue; }
    events++;
    if (!visitors.has(c.person_id)) visitors.set(c.person_id, new Set());
    visitors.get(c.person_id).add(dayOf(c.occurred_at));
  }
  return { visitors, events, nonExternal };
}

function sumDaily(ctx, asOf, campaignId = null, from = null) {
  const a = { impressions: 0, clicks: 0, reported_reach_sum: 0, landing_page_sessions: 0, registration_starts: 0, marketing_spend_inr: 0, active_days: 0, first_activity: null, last_activity: null };
  for (const r of ctx.daily) {
    if (r.activity_date > asOf) continue;
    if (from && r.activity_date < from) continue;
    if (campaignId && r.campaign_id !== campaignId) continue;
    a.impressions += num(r.impressions); a.clicks += num(r.clicks); a.reported_reach_sum += num(r.reported_reach);
    a.landing_page_sessions += num(r.landing_page_sessions); a.registration_starts += num(r.registration_starts);
    a.marketing_spend_inr += num(r.marketing_spend_inr); a.active_days++;
    if (!a.first_activity || r.activity_date < a.first_activity) a.first_activity = r.activity_date;
    if (!a.last_activity || r.activity_date > a.last_activity) a.last_activity = r.activity_date;
  }
  return a;
}

function eventPhase(ctx, cutoff) {
  const e = ctx.event;
  if (!e.event_starts_at) return 'unknown';
  if (cutoff < e.event_starts_at) return 'pre-event';
  if (cutoff < e.event_ends_at) return 'during event';
  return 'post-event';
}

// Portfolio snapshot at the end of `asOf`.
export function snapshot(ctx, asOf, settings = DEFAULT_SETTINGS) {
  const cutoff = endOfDay(asOf);
  const phase = eventPhase(ctx, cutoff);
  const activity = sumDaily(ctx, asOf);
  const tg = targetsAsOf(ctx, cutoff);

  const people = { identified_external: 0, via_campaign: 0, walk_in: 0, non_external_seen: 0 };
  for (const p of ctx.people) {
    if (p.first_seen_at > cutoff) continue;
    if (p.person_type !== 'external') { people.non_external_seen++; continue; }
    people.identified_external++;
    if (p.first_touch_source === 'walk_in') people.walk_in++; else people.via_campaign++;
  }

  const status = { interested: 0, confirmed: 0, cancelled: 0, waitlisted: 0, unknown: 0 };
  const registeredPeople = new Set();
  let nonExternalRegs = 0, reg7 = 0, regPrev7 = 0, reg14 = 0;
  const d7 = addDays(asOf, -6), d14 = addDays(asOf, -13);
  for (const r of ctx.registrations) {
    if (r.registered_at > cutoff) continue;
    if (!isExternal(ctx, r.person_id)) { nonExternalRegs++; continue; }
    registeredPeople.add(r.person_id);
    const s = statusAsOf(ctx, r.registration_id, cutoff) || 'unknown';
    status[s] = (status[s] || 0) + 1;
    const day = dayOf(r.registered_at);
    if (day >= d7) reg7++; else if (day >= d14) regPrev7++;
    if (day >= d14) reg14++;
  }

  const v = verifiedVisitors(ctx, cutoff);
  const byDay = {};
  let bothDays = 0, registeredVisitors = 0;
  for (const [pid, days] of v.visitors) {
    for (const d of days) byDay[d] = (byDay[d] || 0) + 1;
    if (days.size > 1) bothDays++;
    if (registeredPeople.has(pid)) registeredVisitors++;
  }
  const visitors = v.visitors.size;
  // people who reached the gate but have no verified admission
  const gateOnly = new Set();
  for (const c of ctx.checkins) {
    if (c.occurred_at > cutoff || !isExternal(ctx, c.person_id)) continue;
    if (!v.visitors.has(c.person_id)) gateOnly.add(c.person_id);
  }

  const registered = registeredPeople.size;
  const spend = activity.marketing_spend_inr;
  const rates = {
    click_through: safeDiv(activity.clicks, activity.impressions),
    click_to_session: safeDiv(activity.landing_page_sessions, activity.clicks),
    session_to_form_start: safeDiv(activity.registration_starts, activity.landing_page_sessions),
    identified_to_registered: safeDiv(registered, people.via_campaign),
    registered_to_confirmed: safeDiv(status.confirmed, registered),
    confirmed_to_attended: phase === 'pre-event' ? null : safeDiv(registeredVisitors, status.confirmed),
    registered_to_attended: phase === 'pre-event' ? null : safeDiv(registeredVisitors, registered),
  };
  const costs = {
    per_identified_person: safeDiv(spend, people.via_campaign),
    per_registration: safeDiv(spend, registered),
    per_confirmed_registration: safeDiv(spend, status.confirmed),
    per_verified_visitor: phase === 'pre-event' ? null : safeDiv(spend, visitors),
  };

  const out = {
    as_of: asOf, cutoff_ist: cutoff, phase,
    event: { name: ctx.event.event_name, starts_at: ctx.event.event_starts_at, ends_at: ctx.event.event_ends_at, days_to_event_start: ctx.event.event_starts_at ? daysBetween(asOf, dayOf(ctx.event.event_starts_at)) : null },
    targets: tg ? { version: tg.target_version, effective_at: tg.effective_at, identified_external_people_goal: tg.identified_external_people_goal, registration_goal: tg.registration_goal, unique_external_visitors_goal: tg.unique_external_visitors_goal, marketing_budget_inr: tg.marketing_budget_inr } : null,
    anonymous_activity: { impressions: activity.impressions, clicks: activity.clicks, reported_reach_summed_not_unique: activity.reported_reach_sum, landing_page_sessions: activity.landing_page_sessions, registration_form_starts: activity.registration_starts },
    spend_inr: spend,
    identified_external_people: people.identified_external,
    identified_via_campaign: people.via_campaign,
    walk_in_people: people.walk_in,
    registered_external_people: registered,
    registration_status: status,
    verified_external_visitors: visitors,
    visitors_with_registration: registeredVisitors,
    visitors_without_registration: visitors - registeredVisitors,
    visitors_by_day: byDay,
    visitors_both_days: bothDays,
    reached_gate_never_verified_admitted: gateOnly.size,
    excluded_non_external: { people_seen: people.non_external_seen, registrations: nonExternalRegs, verified_admitted_people: v.nonExternal.size },
    rates, costs,
    pacing: { registrations_last_7_days: reg7, registrations_previous_7_days: regPrev7, registrations_per_day_trailing_14: reg14 / 14 },
  };
  if (tg) {
    out.vs_target = {
      identified_pct: safeDiv(people.identified_external, tg.identified_external_people_goal),
      registrations_pct: safeDiv(registered, tg.registration_goal),
      visitors_pct: safeDiv(visitors, tg.unique_external_visitors_goal),
      budget_used_pct: safeDiv(spend, tg.marketing_budget_inr),
      budget_remaining_inr: tg.marketing_budget_inr - spend,
    };
  }
  out.projection = project(out, settings);
  return out;
}

// Pre-event projection. Everything here except the inputs is arithmetic; the show rate
// and walk-ins are ASSUMPTIONS the team sets, because no attendance exists before the event.
function project(s, settings) {
  if (s.phase !== 'pre-event') {
    return { type: 'actual', note: 'Event has started; attendance figures are observed, not projected.', verified_external_visitors: s.verified_external_visitors };
  }
  const days = Math.max(0, s.event.days_to_event_start ?? 0);
  const perDay = s.pacing.registrations_per_day_trailing_14;
  const projReg = s.registered_external_people + perDay * days;
  const confRate = s.rates.registered_to_confirmed ?? 0;
  const projConfirmed = projReg * confRate;
  const show = settings.expected_show_rate;
  const walk = settings.expected_walk_ins;
  const projVisitors = projConfirmed * show + walk;
  const goal = s.targets?.unique_external_visitors_goal ?? null;
  const regGoal = s.targets?.registration_goal ?? null;
  return {
    type: 'projection',
    method: 'registrations so far + (trailing-14-day registrations per day x days to event start); x current registered-to-confirmed rate; x expected show rate; + expected walk-ins',
    days_to_event_start: days,
    registrations_per_day_trailing_14: perDay,
    projected_registrations: Math.round(projReg),
    current_registered_to_confirmed_rate: confRate,
    projected_confirmed: Math.round(projConfirmed),
    assumption_expected_show_rate: show,
    assumption_expected_walk_ins: walk,
    projected_verified_external_visitors: Math.round(projVisitors),
    visitors_goal: goal,
    projected_gap_to_visitors_goal: goal == null ? null : Math.round(projVisitors - goal),
    registrations_goal: regGoal,
    registrations_per_day_needed_for_goal: regGoal == null || !days ? null : Math.max(0, (regGoal - s.registered_external_people) / days),
    confirmed_needed_for_visitors_goal: goal == null || !show ? null : Math.ceil((goal - walk) / show),
  };
}

// One row per campaign plus a portfolio row. Attribution: identified people by their fixed
// first campaign; registrations/attendance by the registration's recorded acquisition campaign.
export function campaignTable(ctx, asOf) {
  const cutoff = endOfDay(asOf);
  const phase = eventPhase(ctx, cutoff);
  const v = verifiedVisitors(ctx, cutoff);
  const d7 = addDays(asOf, -6), d14 = addDays(asOf, -13);
  const blank = () => ({ identified: 0, registered: 0, interested: 0, confirmed: 0, cancelled: 0, waitlisted: 0, attended: 0, opted_out: 0, reg_last_7: 0, reg_prev_7: 0 });
  const by = new Map(ctx.campaigns.map((c) => [c.campaign_id, blank()]));
  const get = (id) => { if (!by.has(id)) by.set(id, blank()); return by.get(id); };
  for (const p of ctx.people) {
    if (p.person_type !== 'external' || p.first_seen_at > cutoff || !p.first_campaign_id) continue;
    get(p.first_campaign_id).identified++;
  }
  for (const r of ctx.registrations) {
    if (r.registered_at > cutoff || !isExternal(ctx, r.person_id) || !r.campaign_id) continue;
    const g = get(r.campaign_id);
    g.registered++;
    const s = statusAsOf(ctx, r.registration_id, cutoff);
    if (s && g[s] !== undefined) g[s]++;
    if (v.visitors.has(r.person_id)) g.attended++;
    const day = dayOf(r.registered_at);
    if (day >= d7) g.reg_last_7++; else if (day >= d14) g.reg_prev_7++;
  }
  const optedOut = new Set();
  for (const i of ctx.interactions) {
    if (i.event_type !== 'opted_out' || i.occurred_at > cutoff || optedOut.has(i.person_id)) continue;
    const p = ctx.personById.get(i.person_id);
    if (!p || p.person_type !== 'external' || !p.first_campaign_id) continue;
    optedOut.add(i.person_id);
    get(p.first_campaign_id).opted_out++;
  }
  const rowFor = (id, c, a, g) => {
    const spend = a.marketing_spend_inr;
    return {
      campaign_id: id, campaign_name: c?.campaign_name ?? id, channel: c?.channel ?? null, owner_id: c?.owner_id ?? null,
      owner_name: c ? (ctx.ownerById.get(c.owner_id) ?? c.owner_name ?? null) : null,
      status: c?.status ?? 'active', budget_inr: c?.budget_inr ?? null,
      first_activity: a.first_activity, last_activity: a.last_activity, days_with_activity: a.active_days,
      impressions: a.impressions, clicks: a.clicks, reported_reach_summed_not_unique: a.reported_reach_sum,
      landing_page_sessions: a.landing_page_sessions, registration_form_starts: a.registration_starts, spend_inr: spend,
      identified_people: g.identified, registered_people: g.registered, interested: g.interested, confirmed: g.confirmed,
      cancelled: g.cancelled, waitlisted: g.waitlisted, verified_attendees: g.attended, opted_out_people: g.opted_out,
      registrations_last_7_days: g.reg_last_7, registrations_previous_7_days: g.reg_prev_7,
      click_through_rate: safeDiv(a.clicks, a.impressions),
      click_to_session_rate: safeDiv(a.landing_page_sessions, a.clicks),
      session_to_form_start_rate: safeDiv(a.registration_starts, a.landing_page_sessions),
      identified_to_registered_rate: safeDiv(g.registered, g.identified),
      registered_to_confirmed_rate: safeDiv(g.confirmed, g.registered),
      cancellation_rate: safeDiv(g.cancelled, g.registered),
      opt_out_rate: safeDiv(g.opted_out, g.identified),
      confirmed_to_attended_rate: phase === 'pre-event' ? null : safeDiv(g.attended, g.confirmed),
      registered_to_attended_rate: phase === 'pre-event' ? null : safeDiv(g.attended, g.registered),
      cost_per_identified_person: safeDiv(spend, g.identified),
      cost_per_registration: safeDiv(spend, g.registered),
      cost_per_confirmed_registration: safeDiv(spend, g.confirmed),
      cost_per_verified_attendee: phase === 'pre-event' ? null : safeDiv(spend, g.attended),
      budget_used_pct: c?.budget_inr ? spend / c.budget_inr : null,
    };
  };
  const rows = [];
  const totA = sumDaily(ctx, asOf);
  const totG = blank();
  for (const [id, g] of by) {
    const c = ctx.campaignById.get(id);
    rows.push(rowFor(id, c, sumDaily(ctx, asOf, id), g));
    for (const k of Object.keys(totG)) totG[k] += g[k];
  }
  const portfolio = rowFor('ALL', { campaign_name: 'All campaigns' }, totA, totG);
  portfolio.owner_name = null;
  return { as_of: asOf, phase, attribution: 'identified people by fixed first campaign; registrations and attendance by the registration\'s recorded acquisition campaign; walk-ins are unattributed and excluded here', rows, portfolio };
}

const STAGES = [
  ['click_through_rate', 'impression to click'],
  ['click_to_session_rate', 'click to landing session'],
  ['session_to_form_start_rate', 'landing session to form start'],
  ['identified_to_registered_rate', 'identified person to registration'],
  ['registered_to_confirmed_rate', 'registration to confirmed'],
  ['confirmed_to_attended_rate', 'confirmed to verified attendance'],
];

// Compare each campaign's stage rates with the portfolio rate; the weakest stage is its bottleneck.
export function diagnose(ctx, asOf, settings = DEFAULT_SETTINGS) {
  const ct = campaignTable(ctx, asOf);
  const p = ct.portfolio;
  const campaigns = ct.rows.map((r) => {
    const stages = [];
    for (const [key, label] of STAGES) {
      if (r[key] == null || p[key] == null || !p[key]) continue;
      stages.push({ stage: label, metric: key, rate: r[key], portfolio_rate: p[key], ratio_to_portfolio: r[key] / p[key] });
    }
    const sorted = [...stages].sort((a, b) => a.ratio_to_portfolio - b.ratio_to_portfolio);
    const weakest = sorted[0] || null;
    const strongest = sorted[sorted.length - 1] || null;
    return {
      campaign_id: r.campaign_id, campaign_name: r.campaign_name, stages,
      bottleneck: weakest && weakest.ratio_to_portfolio < settings.rules.bottleneck_ratio ? weakest : null,
      weakest_stage: weakest, strongest_stage: strongest,
      registrations_last_7_days: r.registrations_last_7_days, registrations_previous_7_days: r.registrations_previous_7_days,
      registrations_change_7d: r.registrations_last_7_days - r.registrations_previous_7_days,
    };
  });
  // where the portfolio loses the most identified people
  const losses = [
    { stage: 'identified but never registered', people: p.identified_people - p.registered_people },
    { stage: 'registered but not confirmed (interested, waitlisted or cancelled)', people: p.registered_people - p.confirmed },
  ];
  if (ct.phase !== 'pre-event') losses.push({ stage: 'confirmed but no verified attendance', people: p.confirmed - p.verified_attendees });
  losses.sort((a, b) => b.people - a.people);
  const movers = [...campaigns].sort((a, b) => Math.abs(b.registrations_change_7d) - Math.abs(a.registrations_change_7d))
    .map((c) => ({ campaign_name: c.campaign_name, last_7_days: c.registrations_last_7_days, previous_7_days: c.registrations_previous_7_days, change: c.registrations_change_7d }));
  return { as_of: asOf, phase: ct.phase, portfolio_losses_largest_first: losses, registration_movers_7d: movers, campaigns };
}

// Scale / change / stop / hold verdict per campaign, with the evidence that produced it.
export function decisions(ctx, asOf, settings = DEFAULT_SETTINGS) {
  const rules = settings.rules;
  const ct = campaignTable(ctx, asOf);
  const dg = diagnose(ctx, asOf, settings);
  const post = ct.phase !== 'pre-event';
  const metric = post ? 'cost_per_verified_attendee' : 'cost_per_confirmed_registration';
  const metricLabel = post ? 'cost per verified attendee' : 'cost per confirmed registration';
  const blended = ct.portfolio[metric];
  const rows = ct.rows.map((r) => {
    const d = dg.campaigns.find((x) => x.campaign_id === r.campaign_id);
    const evidence = [];
    const flags = [];
    let verdict, reason;
    const cost = r[metric];
    const ratio = cost != null && blended ? cost / blended : null;
    if (r.registered_people < rules.min_registrations || r.days_with_activity < rules.min_days_active) {
      verdict = 'insufficient data';
      reason = `Only ${r.registered_people} registrations over ${r.days_with_activity} days of activity; the rules need at least ${rules.min_registrations} registrations and ${rules.min_days_active} days.`;
    } else {
      if (ratio != null) evidence.push(`${metricLabel}: INR ${cost.toFixed(0)} vs portfolio INR ${blended.toFixed(0)} (${ratio.toFixed(2)}x)`);
      if (r.opt_out_rate != null) {
        evidence.push(`opt-out rate ${(r.opt_out_rate * 100).toFixed(1)}% (limit ${(rules.max_opt_out_rate * 100).toFixed(0)}%)`);
        if (r.opt_out_rate > rules.max_opt_out_rate) flags.push('opt-outs above limit');
      }
      if (r.registered_to_confirmed_rate != null && ct.portfolio.registered_to_confirmed_rate != null) {
        evidence.push(`registered to confirmed ${(r.registered_to_confirmed_rate * 100).toFixed(1)}% vs portfolio ${(ct.portfolio.registered_to_confirmed_rate * 100).toFixed(1)}%`);
      }
      if (post && r.confirmed_to_attended_rate != null) {
        evidence.push(`confirmed to attended ${(r.confirmed_to_attended_rate * 100).toFixed(1)}% (floor ${(rules.min_show_rate * 100).toFixed(0)}%)`);
        if (r.confirmed_to_attended_rate < rules.min_show_rate) flags.push('show rate below floor');
      }
      if (d?.bottleneck) {
        evidence.push(`bottleneck: ${d.bottleneck.stage} at ${(d.bottleneck.rate * 100).toFixed(1)}% vs portfolio ${(d.bottleneck.portfolio_rate * 100).toFixed(1)}%`);
      }
      if (ratio == null) {
        verdict = 'insufficient data'; reason = `No ${metricLabel} can be computed yet (zero spend or zero outcomes).`;
      } else if (ratio >= rules.stop_cost_ratio && flags.length) {
        verdict = 'stop'; reason = `Costs ${ratio.toFixed(2)}x the portfolio and has a quality flag (${flags.join(', ')}). Stop or cut to a small test budget and move the money.`;
      } else if (ratio <= rules.scale_cost_ratio && !flags.length) {
        verdict = 'scale'; reason = `Costs ${ratio.toFixed(2)}x the portfolio with no quality flags. Add budget while the cost holds.`;
      } else if (flags.length || d?.bottleneck || ratio >= 1.1) {
        verdict = 'change';
        reason = d?.bottleneck ? `Fix the ${d.bottleneck.stage} step before adding budget.` : flags.length ? `Quality flag (${flags.join(', ')}); change targeting or message before adding budget.` : `Costs ${ratio.toFixed(2)}x the portfolio; change creative, audience or offer and re-test.`;
      } else {
        verdict = 'hold'; reason = `Within ${rules.scale_cost_ratio}x to 1.1x of portfolio cost with no flags. Keep the budget as is.`;
      }
    }
    return { campaign_id: r.campaign_id, campaign_name: r.campaign_name, owner_name: r.owner_name, verdict, reason, cost_metric: metricLabel, cost: cost, portfolio_cost: blended, cost_ratio_to_portfolio: ratio, flags, evidence, spend_inr: r.spend_inr, registered_people: r.registered_people, confirmed: r.confirmed, verified_attendees: r.verified_attendees };
  });
  return { as_of: asOf, phase: ct.phase, cost_metric_used: metricLabel, rules, caveat: 'Verdicts compare average cost so far. Average cost is not marginal cost, and attribution here is the recorded source campaign, so a verdict is a prompt to test, not proof of incrementality.', rows };
}

export function simulateReallocation(ctx, asOf, fromId, toId, amount) {
  const ct = campaignTable(ctx, asOf);
  const post = ct.phase !== 'pre-event';
  const metric = post ? 'cost_per_verified_attendee' : 'cost_per_confirmed_registration';
  const unit = post ? 'verified attendees' : 'confirmed registrations';
  const from = ct.rows.find((r) => r.campaign_id === fromId);
  const to = ct.rows.find((r) => r.campaign_id === toId);
  if (!from || !to) return { error: 'Unknown campaign id. Valid ids: ' + ct.rows.map((r) => r.campaign_id).join(', ') };
  if (!from[metric] || !to[metric]) return { error: `Cannot simulate: ${metric} is not available for one of the campaigns at ${asOf}.` };
  const lost = amount / from[metric], gained = amount / to[metric];
  return {
    as_of: asOf, amount_inr: amount, unit,
    from: { campaign_name: from.campaign_name, [metric]: from[metric], estimated_lost: lost, spend_inr_so_far: from.spend_inr },
    to: { campaign_name: to.campaign_name, [metric]: to[metric], estimated_gained: gained },
    estimated_net_change: gained - lost,
    assumption: 'Linear estimate at each campaign\'s AVERAGE cost so far. Real marginal cost in the receiving campaign will be higher as it scales, and some of the source campaign\'s registrations may have been influenced by other channels. Treat as an upper bound to test, not a forecast.',
  };
}

const DAILY_METRICS = { impressions: 'impressions', clicks: 'clicks', reported_reach: 'reported_reach', landing_page_sessions: 'landing_page_sessions', registration_form_starts: 'registration_starts', spend_inr: 'marketing_spend_inr' };
export const TREND_METRICS = [...Object.keys(DAILY_METRICS), 'identified_people', 'registrations', 'confirmations', 'cancellations', 'verified_first_visits', 'opt_outs'];

export function trend(ctx, { metric, granularity = 'week', campaign_id = null, date_from = null, date_to = null, as_of }) {
  if (!TREND_METRICS.includes(metric)) return { error: `Unknown metric "${metric}". Available: ${TREND_METRICS.join(', ')}` };
  const to = date_to && date_to < as_of ? date_to : as_of;
  const cutoff = endOfDay(to);
  const buckets = new Map();
  const add = (day, n = 1) => {
    if (!day || day > to || (date_from && day < date_from)) return;
    const k = granularity === 'day' ? day : weekStart(day);
    buckets.set(k, (buckets.get(k) || 0) + n);
  };
  if (DAILY_METRICS[metric]) {
    for (const r of ctx.daily) if (!campaign_id || r.campaign_id === campaign_id) add(r.activity_date, num(r[DAILY_METRICS[metric]]));
  } else if (metric === 'identified_people') {
    for (const p of ctx.people) if (p.person_type === 'external' && (!campaign_id || p.first_campaign_id === campaign_id)) add(dayOf(p.first_seen_at));
  } else if (metric === 'registrations') {
    for (const r of ctx.registrations) if (isExternal(ctx, r.person_id) && (!campaign_id || r.campaign_id === campaign_id)) add(dayOf(r.registered_at));
  } else if (metric === 'confirmations' || metric === 'cancellations') {
    const want = metric === 'confirmations' ? 'confirmed' : 'cancelled';
    for (const h of ctx.history) {
      if (h.status !== want || !isExternal(ctx, h.person_id)) continue;
      if (campaign_id && ctx.regById.get(h.registration_id)?.campaign_id !== campaign_id) continue;
      add(dayOf(h.effective_at));
    }
  } else if (metric === 'verified_first_visits') {
    const first = new Map();
    for (const c of ctx.checkins) {
      if (c.result !== 'admitted' || c.verification !== 'verified' || c.occurred_at > cutoff || !isExternal(ctx, c.person_id)) continue;
      if (campaign_id && ctx.regById.get(c.registration_id)?.campaign_id !== campaign_id) continue;
      if (!first.has(c.person_id) || c.occurred_at < first.get(c.person_id)) first.set(c.person_id, c.occurred_at);
    }
    for (const ts of first.values()) add(dayOf(ts));
  } else if (metric === 'opt_outs') {
    for (const i of ctx.interactions) if (i.event_type === 'opted_out' && (!campaign_id || i.campaign_id === campaign_id)) add(dayOf(i.occurred_at));
  }
  const points = [...buckets.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([period_start, value]) => ({ period_start, value }));
  let cum = 0;
  for (const p of points) { cum += p.value; p.cumulative = cum; }
  return { metric, granularity, campaign_id, period: granularity === 'day' ? 'day' : 'week starting Monday', as_of: to, note: metric === 'confirmations' ? 'Counts confirmation events (a reconfirmation after a cancel counts again); use registration_status in the snapshot for net confirmed.' : undefined, points };
}

// Cumulative daily series used by the pacing chart.
export function cumulativeSeries(ctx, asOf) {
  const start = ctx.minDate;
  const reg = new Map(), spend = new Map();
  for (const r of ctx.registrations) if (isExternal(ctx, r.person_id)) { const d = dayOf(r.registered_at); reg.set(d, (reg.get(d) || 0) + 1); }
  for (const r of ctx.daily) spend.set(r.activity_date, (spend.get(r.activity_date) || 0) + num(r.marketing_spend_inr));
  const out = [];
  let cr = 0, cs = 0;
  for (let d = start; d <= asOf; d = addDays(d, 1)) {
    cr += reg.get(d) || 0; cs += spend.get(d) || 0;
    const tg = targetsAsOf(ctx, endOfDay(d));
    out.push({ date: d, registrations: cr, spend: cs, registration_goal: tg?.registration_goal ?? null, budget: tg?.marketing_budget_inr ?? null });
  }
  return out;
}

// ---- Generic query layer used by the AI analyst for questions no fixed report covers ----

function views(ctx, asOf) {
  const cutoff = endOfDay(asOf);
  const eventDay = dayOf(ctx.event.event_starts_at);
  const v = verifiedVisitors(ctx, cutoff);
  const cname = (id) => ctx.campaignById.get(id)?.campaign_name ?? null;
  const optedOut = new Set(ctx.interactions.filter((i) => i.event_type === 'opted_out' && i.occurred_at <= cutoff).map((i) => i.person_id));
  return {
    people: () => ctx.people.filter((p) => p.first_seen_at <= cutoff).map((p) => {
      const regs = (ctx.regsByPerson.get(p.person_id) || []).filter((r) => r.registered_at <= cutoff);
      return { ...p, first_campaign_name: cname(p.first_campaign_id), owner_name: ctx.ownerById.get(p.owner_id) ?? null, registered: regs.length > 0, registration_status: regs.length ? statusAsOf(ctx, regs[0].registration_id, cutoff) : null, attended_verified: v.visitors.has(p.person_id), days_attended: v.visitors.get(p.person_id)?.size ?? 0, opted_out: optedOut.has(p.person_id) };
    }),
    registrations: () => ctx.registrations.filter((r) => r.registered_at <= cutoff).map((r) => {
      const p = ctx.personById.get(r.person_id);
      return { ...r, campaign_name: cname(r.campaign_id), person_name: p?.person_name ?? null, person_type: p?.person_type ?? null, status: statusAsOf(ctx, r.registration_id, cutoff), attended_verified: v.visitors.has(r.person_id), days_attended: v.visitors.get(r.person_id)?.size ?? 0, lead_days_before_event: eventDay ? daysBetween(dayOf(r.registered_at), eventDay) : null, opted_out: optedOut.has(r.person_id) };
    }),
    registration_history: () => ctx.history.filter((h) => h.effective_at <= cutoff).map((h) => ({ ...h, campaign_id: ctx.regById.get(h.registration_id)?.campaign_id ?? null, campaign_name: cname(ctx.regById.get(h.registration_id)?.campaign_id), person_type: ctx.personById.get(h.person_id)?.person_type ?? null })),
    checkins: () => ctx.checkins.filter((c) => c.occurred_at <= cutoff).map((c) => ({ ...c, campaign_name: cname(c.campaign_id), person_type: ctx.personById.get(c.person_id)?.person_type ?? null, day: dayOf(c.occurred_at), hour: Number(String(c.occurred_at).slice(11, 13)), counts_as_verified_admission: c.result === 'admitted' && c.verification === 'verified' })),
    interactions: () => ctx.interactions.filter((i) => i.occurred_at <= cutoff).map((i) => ({ ...i, campaign_name: cname(i.campaign_id), person_type: ctx.personById.get(i.person_id)?.person_type ?? null })),
    daily_marketing: () => ctx.daily.filter((r) => r.activity_date <= asOf).map((r) => ({ ...r, campaign_name: cname(r.campaign_id) })),
    campaigns: () => ctx.campaigns.map((c) => ({ ...c, owner_name: ctx.ownerById.get(c.owner_id) ?? c.owner_name ?? null })),
    targets: () => ctx.targets.map((t) => ({ ...t })),
    tasks: () => ctx.tasks.map((t) => ({ ...t, campaign_name: cname(t.campaign_id), owner_name: ctx.ownerById.get(t.owner_id) ?? null })),
  };
}
export function tableRows(ctx, table, asOf) { return views(ctx, asOf)[table](); }
export const QUERY_TABLES = ['people', 'registrations', 'registration_history', 'checkins', 'interactions', 'daily_marketing', 'campaigns', 'targets', 'tasks'];

function bucketValue(row, key) {
  const m = /^(day|week|month)\((\w+)\)$/.exec(key);
  if (!m) return row[key];
  const d = dayOf(row[m[2]]);
  if (!d) return null;
  return m[1] === 'day' ? d : m[1] === 'week' ? weekStart(d) : d.slice(0, 7);
}

function matches(row, f) {
  const a = row[f.field];
  let b = f.value;
  // values arrive as text from the AI tool call; compare numbers as numbers, everything else case-insensitively
  if (typeof a === 'number' && typeof b === 'string' && b.trim() !== '' && !isNaN(Number(b))) b = Number(b);
  const same = (x, y) => String(x).toLowerCase() === String(y).toLowerCase();
  const list = Array.isArray(b) ? b : String(b ?? '').split(',').map((x) => x.trim());
  switch (f.op) {
    case 'eq': return a != null && same(a, b);
    case 'ne': return a == null || !same(a, b);
    case 'in': return a != null && list.some((x) => same(a, x));
    case 'not_in': return a == null || !list.some((x) => same(a, x));
    case 'gt': return a != null && a > b;
    case 'gte': return a != null && a >= b;
    case 'lt': return a != null && a < b;
    case 'lte': return a != null && a <= b;
    case 'contains': return a != null && String(a).toLowerCase().includes(String(b).toLowerCase());
    case 'is_null': return a == null || a === '';
    case 'not_null': return !(a == null || a === '');
    default: throw new Error(`Unknown filter op "${f.op}". Use eq, ne, in, not_in, gt, gte, lt, lte, contains, is_null, not_null`);
  }
}

export function queryData(ctx, spec) {
  const { table, filters = [], group_by = [], aggregations = [], order_by = null, as_of } = spec;
  const limit = Math.min(Math.max(1, spec.limit || 25), 100);
  if (!QUERY_TABLES.includes(table)) return { error: `Unknown table "${table}". Available: ${QUERY_TABLES.join(', ')}` };
  let rows = views(ctx, as_of)[table]();
  const fields = rows.length ? Object.keys(rows[0]) : [];
  const check = (f) => { if (rows.length && !fields.includes(f)) throw new Error(`Table "${table}" has no field "${f}". Fields: ${fields.join(', ')}`); };
  try {
    for (const f of filters) { check(f.field); }
    for (const g of group_by) { const m = /^(?:day|week|month)\((\w+)\)$/.exec(g); check(m ? m[1] : g); }
    for (const a of aggregations) { if (a.fn !== 'count') check(a.field); }
    rows = rows.filter((r) => filters.every((f) => matches(r, f)));
  } catch (e) { return { error: e.message }; }
  const matched = rows.length;
  let out;
  if (!group_by.length && !aggregations.length) {
    out = rows;
  } else {
    const aggs = aggregations.length ? aggregations : [{ fn: 'count' }];
    const groups = new Map();
    for (const r of rows) {
      const keyVals = group_by.map((g) => bucketValue(r, g));
      const key = JSON.stringify(keyVals);
      if (!groups.has(key)) groups.set(key, { keyVals, rows: [] });
      groups.get(key).rows.push(r);
    }
    if (!group_by.length && !groups.size) groups.set('[]', { keyVals: [], rows: [] });
    out = [...groups.values()].map((g) => {
      const o = {};
      group_by.forEach((k, i) => { o[k] = g.keyVals[i]; });
      for (const a of aggs) {
        const name = a.as || (a.fn === 'count' ? 'count' : `${a.fn}_${a.field}`);
        const vals = a.fn === 'count' ? null : g.rows.map((r) => r[a.field]).filter((x) => x != null && x !== '');
        if (a.fn === 'count') o[name] = g.rows.length;
        else if (a.fn === 'count_distinct') o[name] = new Set(vals).size;
        else if (a.fn === 'sum') o[name] = vals.reduce((s, x) => s + num(x), 0);
        else if (a.fn === 'avg') o[name] = vals.length ? vals.reduce((s, x) => s + num(x), 0) / vals.length : null;
        else if (a.fn === 'min') o[name] = vals.length ? vals.reduce((m, x) => (x < m ? x : m)) : null;
        else if (a.fn === 'max') o[name] = vals.length ? vals.reduce((m, x) => (x > m ? x : m)) : null;
        else if (a.fn === 'share_true') o[name] = g.rows.length ? g.rows.filter((r) => r[a.field] === true).length / g.rows.length : null;
        else o[name] = `unknown aggregation ${a.fn}`;
      }
      return o;
    });
  }
  if (order_by?.field) {
    const dir = order_by.dir === 'asc' ? 1 : -1;
    out.sort((a, b) => (a[order_by.field] == null ? 1 : b[order_by.field] == null ? -1 : a[order_by.field] < b[order_by.field] ? -dir : a[order_by.field] > b[order_by.field] ? dir : 0));
  } else if (group_by.length) {
    out.sort((a, b) => (String(a[group_by[0]]) < String(b[group_by[0]]) ? -1 : 1));
  }
  return { table, as_of, rows_matching_filters: matched, result_rows: out.length, truncated_to: out.length > limit ? limit : undefined, rows: out.slice(0, limit), note: table === 'checkins' || table === 'daily_marketing' || table === 'registration_history' ? 'Import-copy rows with a repeated source ID are already removed.' : undefined };
}

// Safe arithmetic for the AI analyst: numbers, + - * / ^, parentheses. No names, no eval.
export function calculate(expression) {
  const src = String(expression).replace(/,/g, '').replace(/\s+/g, '');
  let i = 0;
  const peek = () => src[i];
  function number() {
    const m = /^\d*\.?\d+(?:[eE][-+]?\d+)?/.exec(src.slice(i));
    if (!m) throw new Error(`Unexpected "${src[i] ?? 'end'}" at position ${i}`);
    i += m[0].length;
    let v = parseFloat(m[0]);
    if (peek() === '%') { i++; v /= 100; }
    return v;
  }
  function factor() {
    if (peek() === '-') { i++; return -factor(); }
    if (peek() === '+') { i++; return factor(); }
    if (peek() === '(') { i++; const v = expr(); if (peek() !== ')') throw new Error('Missing )'); i++; if (peek() === '%') { i++; return v / 100; } return v; }
    return number();
  }
  function power() { const b = factor(); if (peek() === '^') { i++; return Math.pow(b, power()); } return b; }
  function term() { let v = power(); while (peek() === '*' || peek() === '/') { const op = src[i++]; const r = power(); v = op === '*' ? v * r : v / r; } return v; }
  function expr() { let v = term(); while (peek() === '+' || peek() === '-') { const op = src[i++]; const r = term(); v = op === '+' ? v + r : v - r; } return v; }
  try {
    const v = expr();
    if (i < src.length) throw new Error(`Unexpected "${src[i]}" at position ${i}`);
    if (!isFinite(v)) throw new Error('Result is not a finite number (division by zero?)');
    return { expression, result: v };
  } catch (e) { return { expression, error: e.message }; }
}

// Seed file (columns + rows) -> workspace tables (arrays of objects).
export function seedToDb(seed) {
  const db = {};
  for (const [name, t] of Object.entries(seed.tables)) {
    db[name] = t.rows.map((r) => Object.fromEntries(t.columns.map((c, i) => [c, r[i]])));
  }
  db.event = db.event[0] || {};
  return db;
}
