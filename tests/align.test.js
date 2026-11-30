import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyChange, applyChanges, matchUpdates, undoLast, undoneIdMaps } from '../js/core/edits.js';
import { addDays } from '../js/core/dates.js';
import { generatePlan } from '../js/core/plan/generate.js';
import { TERRAIN, hist, settingsFor } from './helpers/plan.js';

const plan = generatePlan(settingsFor({ mode: 'trail', distanceKm: 25, gain: 1200, runs: 4, weeks: 16, terrain: TERRAIN }), hist(), { today: '2026-12-28' }).plan;
const wk = (p, n) => p.weeks[n - 1];
const find = (p, id) => p.weeks.flatMap((w) => w.workouts).find((w) => w.id === id);
const sum = (week) => week.workouts.filter((x) => x.role !== 'S' && x.role !== 'RACE').reduce((s, x) => s + x.plannedMin, 0);
// week 3: Mon S, Wed Q2, Fri Q1, Sat E, Sun L
const q2 = wk(plan, 3).workouts.find((w) => w.role === 'Q2');
const e = wk(plan, 3).workouts.find((w) => w.role === 'E');
const later = addDays(wk(plan, 4).start, 3); // the week after has been reached: week 3 is in the past

test('swap on the watch: the run of the quality session on the easy day swaps them in the plan', () => {
  const runs = [{ id: 1, date: e.date, matchedWorkoutId: q2.id }];
  const r = applyChanges(plan, [{ op: 'align', workout: q2.id, date: e.date }], { today: later, runs });
  const res = r.results[0];
  assert.ok(res.ok, res.error);
  const newQ = res.idMap[q2.id];
  const newE = res.idMap[e.id];
  assert.equal(find(r.plan, newQ).role, 'Q2');
  assert.equal(find(r.plan, newQ).date, e.date);
  assert.equal(find(r.plan, newE).role, 'E');
  assert.equal(find(r.plan, newE).date, q2.date);
  assert.match(res.summary, /moved to .*, where it was run; .* moved to/);
  assert.equal(wk(r.plan, 3).plannedMin, sum(wk(r.plan, 3)));
  assert.deepEqual(matchUpdates(runs, res.idMap), [{ id: 1, matchedWorkoutId: newQ }]);
  // undo gives the old ids back, and the runs follow
  const back = undoLast(r.plan);
  assert.deepEqual(back.weeks, plan.weeks);
  const maps = undoneIdMaps(r.plan, back);
  assert.equal(maps.length, 1);
  assert.deepEqual(matchUpdates([{ id: 1, date: e.date, matchedWorkoutId: newQ }], maps[0], { reverse: true }), [{ id: 1, matchedWorkoutId: q2.id }]);
});

test('to an empty day: a plain move, also into the next week', () => {
  const tue = addDays(wk(plan, 3).start, 1);
  const r = applyChange(plan, { op: 'align', workout: q2.id, date: tue }, { today: later, runs: [{ id: 1, date: tue, matchedWorkoutId: q2.id }] });
  assert.ok(r.ok, r.error);
  assert.deepEqual(Object.keys(r.idMap), [q2.id]);
  assert.equal(find(r.plan, r.idMap[q2.id]).date, tue);
  const sun = wk(plan, 3).workouts.find((w) => w.role === 'L');
  const mon4 = wk(plan, 4).start;
  const x = applyChange(plan, { op: 'align', workout: sun.id, date: mon4 }, { today: later, runs: [] });
  assert.ok(x.ok, x.error);
  assert.equal(x.idMap[sun.id], 'w4-Mon');
  assert.ok(wk(x.plan, 4).workouts.some((w) => w.id === 'w4-Mon' && w.role === 'L'));
  assert.ok(!wk(x.plan, 3).workouts.some((w) => w.role === 'L'));
  for (const n of [3, 4]) assert.equal(wk(x.plan, n).plannedMin, sum(wk(x.plan, n)));
});

test('a matched session on the target day is not swapped away; refusals', () => {
  const runs = [{ id: 1, date: e.date, matchedWorkoutId: q2.id }, { id: 2, date: e.date, matchedWorkoutId: e.id }];
  assert.match(applyChange(plan, { op: 'align', workout: q2.id, date: e.date }, { today: later, runs }).error, /already has a session with a run matched/);
  const bad = (c, re, o = {}) => assert.match(applyChange(plan, { op: 'align', workout: q2.id, ...c }, { today: later, runs: [], ...o }).error, re);
  bad({ date: q2.date }, /already on that day/);
  bad({ date: addDays(q2.date, 9) }, /more than a week/);
  bad({ date: 'x' }, /day the session was run/);
  bad({ date: e.date }, /by hand/, { source: 'ai' });
  bad({ workout: 'nope', date: e.date }, /no workout/);
  const race = plan.weeks.at(-1).workouts.find((w) => w.role === 'RACE');
  assert.match(applyChange(plan, { op: 'align', workout: race.id, date: addDays(race.date, -1) }, { today: later }).error, /race/);
  const locked = JSON.parse(JSON.stringify(plan));
  locked.weeks[2].locked = true;
  assert.match(applyChange(locked, { op: 'align', workout: q2.id, date: e.date }, { today: later }).error, /locked/);
});
