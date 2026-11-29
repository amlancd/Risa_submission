// Engine numbers checked against an independent pandas computation on the original xlsx
// (see README, "How the numbers were verified").
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as E from '../js/engine.js';

const seed = JSON.parse(readFileSync(new URL('../data/seed.json', import.meta.url)));
const ctx = E.prepare(E.seedToDb(seed));
const close = (a, b, tol = 1e-3) => assert.ok(Math.abs(a - b) < tol, `${a} vs ${b}`);

test('import copies are removed by stable id', () => {
  assert.deepEqual(ctx.quality.duplicate_ids_removed, { daily: 2, history: 4, checkins: 20 });
  assert.deepEqual(ctx.quality.conflicting_duplicate_ids, {});
});

test('final snapshot (2025-04-20) matches the pandas baseline', () => {
  const s = E.snapshot(ctx, '2025-04-20');
  assert.equal(s.phase, 'post-event');
  assert.equal(s.anonymous_activity.impressions, 1029015);
  assert.equal(s.anonymous_activity.clicks, 32070);
  assert.equal(s.anonymous_activity.landing_page_sessions, 24645);
  assert.equal(s.anonymous_activity.registration_form_starts, 5548);
  assert.equal(s.spend_inr, 274000);
  assert.equal(s.identified_external_people, 3625);
  assert.equal(s.identified_via_campaign, 3500);
  assert.equal(s.walk_in_people, 125);
  assert.equal(s.registered_external_people, 2800);
  assert.deepEqual(s.registration_status, { interested: 29, confirmed: 2500, cancelled: 183, waitlisted: 88, unknown: 0 });
  assert.equal(s.verified_external_visitors, 2050);
  assert.equal(s.visitors_with_registration, 1925);
  assert.equal(s.visitors_without_registration, 125);
  assert.deepEqual(s.visitors_by_day, { '2025-04-12': 1430, '2025-04-13': 1345 });
  assert.equal(s.visitors_both_days, 725);
  assert.equal(s.reached_gate_never_verified_admitted, 60);
  assert.deepEqual(s.excluded_non_external, { people_seen: 60, registrations: 40, verified_admitted_people: 40 });
  close(s.rates.confirmed_to_attended, 0.77);
  close(s.costs.per_verified_visitor, 274000 / 2050);
  assert.equal(s.targets.version, 'Attendee revised plan');
  close(s.vs_target.visitors_pct, 2050 / 2200);
  assert.equal(s.vs_target.budget_remaining_inr, 26000);
});

test('earlier snapshots show only what was known then', () => {
  const s = E.snapshot(ctx, '2025-03-14');
  assert.equal(s.phase, 'pre-event');
  assert.equal(s.targets.version, 'Attendee launch plan');
  assert.equal(s.identified_external_people, 2329);
  assert.equal(s.registered_external_people, 1506);
  assert.deepEqual(s.registration_status, { interested: 97, confirmed: 1255, cancelled: 106, waitlisted: 48, unknown: 0 });
  assert.equal(s.spend_inr, 189575);
  assert.equal(s.verified_external_visitors, 0);
  assert.equal(s.rates.confirmed_to_attended, null);
  assert.equal(s.projection.type, 'projection');
  const s2 = E.snapshot(ctx, '2025-03-15');
  assert.equal(s2.targets.version, 'Attendee revised plan');
  const s3 = E.snapshot(ctx, '2025-04-11');
  assert.equal(s3.spend_inr, 276500);
  assert.equal(s3.registration_status.confirmed, 2500);
});

test('campaign table matches the pandas baseline', () => {
  const ct = E.campaignTable(ctx, '2025-04-20');
  const by = Object.fromEntries(ct.rows.map((r) => [r.campaign_name, r]));
  const expect = { // spend, identified, registered, confirmed, attended, opted out
    'Campus Ambassadors': [42000, 600, 520, 480, 390, 18], 'Paid Social': [93000, 960, 680, 580, 340, 117],
    'Creator Partners': [59000, 490, 350, 290, 175, 43], 'College Partnerships': [31000, 500, 450, 420, 385, 16],
    'Student Referrals': [19000, 410, 350, 320, 275, 14], 'Organic Search': [14000, 290, 250, 225, 195, 11],
    'Community Groups': [16000, 250, 200, 185, 165, 10],
  };
  for (const [name, [spend, ident, reg, conf, att, opt]] of Object.entries(expect)) {
    const r = by[name];
    assert.deepEqual([r.spend_inr, r.identified_people, r.registered_people, r.confirmed, r.verified_attendees, r.opted_out_people], [spend, ident, reg, conf, att, opt], name);
  }
  assert.equal(ct.portfolio.verified_attendees, 1925);
  close(by['Paid Social'].cost_per_verified_attendee, 93000 / 340);
  close(by['College Partnerships'].session_to_form_start_rate, 841 / 5246);
});

test('decisions flag the two expensive low-show campaigns after the event', () => {
  const d = E.decisions(ctx, '2025-04-20');
  const v = Object.fromEntries(d.rows.map((r) => [r.campaign_name, r.verdict]));
  assert.equal(v['Paid Social'], 'stop');
  assert.equal(v['Creator Partners'], 'stop');
  assert.equal(v['Student Referrals'], 'scale');
});

test('query layer, trend and calculator', () => {
  const q = E.queryData(ctx, { table: 'registrations', as_of: '2025-04-20', filters: [{ field: 'person_type', op: 'eq', value: 'external' }], group_by: ['status'], aggregations: [{ fn: 'count' }] });
  assert.deepEqual(Object.fromEntries(q.rows.map((r) => [r.status, r.count])), { cancelled: 183, confirmed: 2500, interested: 29, waitlisted: 88 });
  const c = E.queryData(ctx, { table: 'checkins', as_of: '2025-04-20', filters: [{ field: 'counts_as_verified_admission', op: 'eq', value: true }, { field: 'person_type', op: 'eq', value: 'external' }], aggregations: [{ fn: 'count_distinct', field: 'person_id' }] });
  assert.equal(c.rows[0].count_distinct_person_id, 2050);
  assert.match(E.queryData(ctx, { table: 'people', as_of: '2025-04-20', filters: [{ field: 'college', op: 'eq', value: 'x' }] }).error, /no field "college"/);
  const t = E.trend(ctx, { metric: 'registrations', granularity: 'week', as_of: '2025-04-20' });
  assert.equal(t.points.at(-1).cumulative, 2800);
  assert.equal(t.points.find((p) => p.period_start === '2025-03-24').value, 354);
  close(E.calculate('274000 / 2050').result, 133.6585, 1e-3);
  close(E.calculate('(1925+125) * 50%').result, 1025);
  assert.ok(E.calculate('2 +* 3').error);
  assert.ok(E.calculate('alert(1)').error);
});

test('editing source rows changes the analytics', () => {
  const db = E.seedToDb(seed);
  db.daily.push({ activity_id: 'AD-TEST-1', campaign_id: 'C02', activity_date: '2025-04-05', impressions: 1000, clicks: 10, reported_reach: 500, landing_page_sessions: 5, registration_starts: 1, marketing_spend_inr: 5000, platform: 'manual entry' });
  db.targets.push({ effective_at: '2025-04-01T09:00:00', identified_external_people_goal: 4000, registration_goal: 3500, unique_external_visitors_goal: 2500, marketing_budget_inr: 250000, target_version: 'Test cut' });
  const s = E.snapshot(E.prepare(db), '2025-04-20');
  assert.equal(s.spend_inr, 279000);
  assert.equal(s.targets.version, 'Test cut');
  assert.equal(s.vs_target.budget_remaining_inr, -29000);
});
