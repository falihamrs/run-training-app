import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adjustmentsKeptByRegen, applyChange, applyChanges, editsLostByRegen, tuneUpMinutes, undoLast } from '../js/core/edits.js';
import { rebuildImpact, regenerateFrom } from '../js/core/tracking.js';
import { addDays, diffDays } from '../js/core/dates.js';
import { generatePlan } from '../js/core/plan/generate.js';
import * as W from '../js/core/plan/workouts.js';
import { TERRAIN, hist, settingsFor } from './helpers/plan.js';

const trail = generatePlan(settingsFor({ mode: 'trail', distanceKm: 25, gain: 1200, runs: 4, weeks: 16, terrain: TERRAIN }), hist(), { today: '2026-12-28' }).plan;
const road = generatePlan(settingsFor({ distanceKm: 21.1, runs: 4, weeks: 12 }), hist(), { today: '2026-12-28' }).plan;
const today = addDays(trail.startDate, 2);
const wk = (p, n) => p.weeks[n - 1];
const all = (p) => p.weeks.flatMap((w) => w.workouts);
const inDays = (p, a, b) => all(p).filter((w) => w.date >= a && w.date <= b);
const sum = (week) => week.workouts.filter((x) => x.role !== 'S' && x.role !== 'RACE').reduce((s, x) => s + x.plannedMin, 0);
const consistent = (p) => {
  for (const week of p.weeks) {
    assert.equal(week.plannedMin, sum(week), `week ${week.n} total`);
    for (const w of week.workouts) if (w.role !== 'S' && w.role !== 'RACE') assert.equal(W.totalMinutes(w.steps), w.plannedMin, w.id);
    assert.deepEqual(week.workouts.map((w) => w.date), [...week.workouts.map((w) => w.date)].sort());
  }
};

test('time away, pause: the days become rest and the return days are eased', () => {
  const from = wk(trail, 4).start;
  const to = addDays(from, 6);
  const r = applyChanges(trail, [{ op: 'away', from, to, mode: 'pause' }], { today });
  const res = r.results[0];
  assert.ok(res.ok, res.error);
  assert.equal(inDays(r.plan, from, to).length, 0, 'nothing left in the days away');
  const back = inDays(r.plan, addDays(to, 1), addDays(to, 7)).filter((w) => w.role !== 'S');
  assert.ok(back.length > 0);
  for (const w of back) {
    const was = all(trail).find((x) => x.id === w.id);
    assert.ok(w.plannedMin < was.plannedMin || was.plannedMin <= 15, `${w.id} eased`);
    assert.ok(!['Q1', 'Q2'].includes(w.role), 'no quality while coming back');
    assert.ok(w.notes.some((n) => /return after/.test(n)));
  }
  const long = back.find((w) => w.role === 'L');
  if (long) assert.equal(long.plannedMin, Math.max(15, Math.round((all(trail).find((x) => x.id === long.id).plannedMin * 0.7) / 5) * 5));
  assert.match(res.summary, /Time away .* removed, .* eased, easing back in until/);
  consistent(r.plan);
  assert.equal(editsLostByRegen(r.plan, wk(trail, 3).start), 0, 'time away is kept by a rebuild, not lost');
  assert.equal(adjustmentsKeptByRegen(r.plan, wk(trail, 3).start).length, 1);
  const undone = undoLast(r.plan);
  assert.deepEqual(undone.weeks, trail.weeks);
});

test('not feeling 100%: days stay but get easy and shorter; return is short', () => {
  const from = addDays(wk(trail, 6).start, 1);
  const to = addDays(from, 3);
  const r = applyChange(trail, { op: 'away', from, to, mode: 'easier' }, { today });
  assert.ok(r.ok, r.error);
  const during = inDays(r.plan, from, to);
  assert.ok(during.every((w) => w.role !== 'S' && !['Q1', 'Q2'].includes(w.role)));
  for (const w of during) assert.ok(w.plannedMin <= all(trail).find((x) => x.id === w.id).plannedMin);
  assert.ok(during.some((w) => w.notes.some((n) => /not feeling 100%/.test(n))));
  assert.match(r.summary, /Not feeling 100%/);
  consistent(r.plan);
});

test('time away: past days are skipped, refusals', () => {
  const r = applyChange(trail, { op: 'away', from: addDays(today, -5), to: addDays(today, 2), mode: 'pause' }, { today });
  assert.ok(r.ok, r.error);
  assert.ok(all(r.plan).filter((w) => w.date < today).length === all(trail).filter((w) => w.date < today).length, 'past untouched');
  const bad = (c, re) => assert.match(applyChange(trail, { op: 'away', mode: 'pause', ...c }, { today }).error, re);
  bad({ from: addDays(today, 3), to: addDays(today, 1) }, /before the first/);
  bad({ from: addDays(today, -9), to: addDays(today, -2) }, /already past/);
  bad({ from: addDays(today, 1), to: addDays(today, 40) }, /at most 28/);
  bad({ from: addDays(trail.raceDate, -3), to: addDays(trail.raceDate, 1) }, /race falls inside/);
  bad({ from: 'x', to: addDays(today, 1) }, /first and the last/);
  assert.match(applyChange(trail, { op: 'away', from: addDays(today, 1), to: addDays(today, 2) }, { today }).error, /rest completely/);
  assert.match(applyChange(trail, { op: 'away', from: addDays(today, 7), to: addDays(today, 9), mode: 'pause' }, { today, source: 'ai' }).error, /by hand/);
  const long = applyChange(trail, { op: 'away', from: wk(trail, 5).start, to: addDays(wk(trail, 5).start, 20), mode: 'pause' }, { today });
  assert.ok(long.ok);
  assert.ok(long.warnings.some((w) => /regenerating/.test(w)));
});

test('tune-up race: replaces the day, mini taper before, easy days after, main quality session goes', () => {
  const week = wk(trail, 7);
  const sat = addDays(week.start, 5);
  const r = applyChanges(trail, [{ op: 'tuneUp', date: sat, distanceKm: 12, gainM: 500, name: 'Club trail' }], { today });
  const res = r.results[0];
  assert.ok(res.ok, res.error);
  const w7 = wk(r.plan, 7);
  const br = w7.workouts.find((w) => w.code === 'BR');
  assert.equal(br.date, sat);
  assert.equal(br.plannedVertM, 500);
  assert.equal(br.plannedKm, 12);
  assert.match(br.name, /Club trail, 12 km, 500 m/);
  assert.equal(br.plannedMin, W.totalMinutes(br.steps));
  assert.equal(w7.workouts.filter((w) => w.date === sat && w.role !== 'S').length, 1);
  assert.equal(w7.workouts.filter((w) => w.role === 'Q1').length, 1, 'the race is the only Q1');
  for (const w of all(r.plan)) {
    const d = diffDays(sat, w.date);
    if (w === br || w.role === 'S') continue;
    if (d >= -3 && d <= -1) assert.ok(!['Q2', 'M'].includes(w.role) && (w.role !== 'L' || w.notes.some((n) => /tune-up/.test(n))), `${w.id} taper`);
    if (d >= 1 && d <= 2) assert.ok(w.role === 'E' || w.role === 'R' || w.code === 'EZ', `${w.id} after`);
    if (d >= 1 && d <= 2) assert.ok(w.plannedMin <= 40);
  }
  assert.ok(!all(r.plan).some((w) => w.role === 'S' && Math.abs(diffDays(sat, w.date)) === 1));
  assert.match(res.summary, /Tune-up race: Club trail.*about \d+ min/);
  consistent(r.plan);
  assert.deepEqual(undoLast(r.plan).weeks, trail.weeks);
});

test('tune-up race: estimate and refusals', () => {
  const est = tuneUpMinutes(road, 10);
  assert.ok(est > 40 && est < 70, String(est));
  assert.ok(tuneUpMinutes(trail, 12, 500) < tuneUpMinutes(trail, 25, 1200));
  const sat = addDays(wk(road, 5).start, 5);
  const r = applyChange(road, { op: 'tuneUp', date: sat, distanceKm: 10, minutes: 52 }, { today });
  assert.ok(r.ok, r.error);
  assert.equal(r.plan.weeks[4].workouts.find((w) => w.code === 'BR').plannedMin, 64);
  assert.equal(r.plan.weeks[4].workouts.find((w) => w.code === 'BR').plannedVertM, 0, 'no climbing on a road plan');
  const bad = (c, re, p = trail) => assert.match(applyChange(p, { op: 'tuneUp', distanceKm: 10, ...c }, { today }).error, re);
  bad({ date: addDays(today, -1) }, /past/);
  bad({ date: addDays(trail.raceDate, -10) }, /2 weeks before/);
  bad({ date: addDays(wk(trail, 7).start, 5), distanceKm: 0 }, /between 1 and 100/);
  bad({ date: addDays(wk(trail, 7).start, 5), gainM: 9000 }, /at most 6000/);
  bad({ date: 'soon' }, /date of the tune-up/);
  bad({ date: sat }, /already has a tune-up/, r.plan);
  assert.match(applyChange(trail, { op: 'tuneUp', date: addDays(wk(trail, 7).start, 5), distanceKm: 10 }, { today, source: 'ai' }).error, /by hand/);
  const down = trail.weeks.find((w) => w.kind === 'down' && w.n > 2 && diffDays(w.start, trail.raceDate) > 20);
  const rd = applyChange(trail, { op: 'tuneUp', date: addDays(down.start, 5), distanceKm: 10 }, { today });
  assert.ok(rd.warnings.some((w) => /down week/.test(w)));
});

test('a rebuild keeps tune-up races and time away, and counts only other edits as lost', () => {
  const s0 = settingsFor({ mode: 'trail', distanceKm: 25, gain: 1200, runs: 4, weeks: 16, terrain: TERRAIN });
  const today2 = addDays(trail.startDate, 9); // in week 2; the rebuild starts with week 3
  const sat7 = addDays(wk(trail, 7).start, 5);
  const awayFrom = addDays(wk(trail, 2).start, 5); // Sat of week 2 to Tue of week 3: crosses the rebuild start
  const awayTo = addDays(awayFrom, 3);
  const q2 = wk(trail, 9).workouts.find((w) => w.role === 'Q2');
  let p = applyChanges(trail, [
    { op: 'tuneUp', date: sat7, distanceKm: 12, gainM: 500, name: 'Club' },
    { op: 'away', from: awayFrom, to: awayTo, mode: 'pause' },
    { op: 'duration', workout: q2.id, minutes: q2.plannedMin - 10 },
  ], { today: today2 }).plan;
  assert.equal(editsLostByRegen(p, wk(trail, 3).start), 1, 'only the hand edit is lost');
  assert.equal(adjustmentsKeptByRegen(p, wk(trail, 3).start).length, 2);
  const s1 = JSON.parse(JSON.stringify(s0));
  s1.schedule.dayTerrain.Thu = 'incline';
  const rg = regenerateFrom(p, s1, hist(), { today: today2, now: '2027-01-08T00:00:00Z' });
  assert.ok(rg.plan, JSON.stringify(rg.messages));
  assert.equal(rg.kept.length, 2, rg.dropped.join(' | '));
  assert.equal(rg.dropped.length, 0);
  const all = rg.plan.weeks.flatMap((w) => w.workouts);
  const br = all.filter((w) => w.code === 'BR');
  assert.equal(br.length, 1);
  assert.equal(br[0].date, sat7);
  // time away: the days from the rebuild start to the last day away hold nothing; week 2 (kept) is as it was
  assert.ok(!all.some((w) => w.date >= wk(trail, 3).start && w.date <= awayTo), 'days away are rest again');
  assert.deepEqual(rg.plan.weeks[1], { ...p.weeks[1], locked: true }, 'the kept week is not eased twice');
  // the edit log keeps one entry per adjustment, with the original change
  assert.equal(rg.plan.edits.filter((e) => e.change.op === 'tuneUp').length, 1);
  assert.equal(rg.plan.edits.find((e) => e.change.op === 'away').change.from, awayFrom);
  // a second rebuild keeps them again, still once
  const rg2 = regenerateFrom(rg.plan, s1, hist(), { today: today2 });
  assert.equal(rg2.plan.weeks.flatMap((w) => w.workouts).filter((w) => w.code === 'BR').length, 1);
  assert.equal(rg2.plan.edits.filter((e) => e.change.op === 'tuneUp').length, 1);
  // the impact text compares the two plans
  const lines = rebuildImpact(p, rg.plan, wk(trail, 3).start);
  assert.ok(lines.some((l) => /^Busiest week: /.test(l)));
  assert.ok(lines.some((l) => /^Longest long run: \d+ min in week \d+ \(now \d+ min/.test(l)));
  assert.ok(lines.some((l) => /^Climbing placed: \d+% of the weekly targets \(now \d+%\)/.test(l)));
  assert.deepEqual(rebuildImpact(p, p, wk(trail, 3).start).filter((l) => /changes by/.test(l)), []);
});

test('a tune-up race that no longer fits after a rebuild is reported, not silently lost', () => {
  const s0 = settingsFor({ mode: 'trail', distanceKm: 25, gain: 1200, runs: 4, weeks: 16, terrain: TERRAIN });
  const today2 = addDays(trail.startDate, 9);
  const p = applyChange(trail, { op: 'tuneUp', date: addDays(trail.raceDate, -20), distanceKm: 10 }, { today: today2 }).plan;
  const s1 = JSON.parse(JSON.stringify(s0));
  s1.race.date = addDays(trail.raceDate, -10); // race moved earlier: the tune-up is now too close
  const rg = regenerateFrom(p, s1, hist(), { today: today2 });
  assert.ok(rg.plan);
  assert.equal(rg.kept.length, 0);
  assert.equal(rg.dropped.length, 1);
  assert.match(rg.dropped[0], /2 weeks before/);
});
