import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanNotes, hasNotes, notesBadge, notesText } from '../js/core/runNotes.js';
import { compliance } from '../js/core/tracking.js';
import { actualCsv } from '../js/core/exportRange.js';
import { aiReport } from '../js/core/aiExport.js';
import { addDays } from '../js/core/dates.js';
import { generatePlan } from '../js/core/plan/generate.js';
import { hist, settingsFor, TERRAIN } from './helpers/plan.js';

test('cleanNotes accepts empty and valid values, refuses bad ones', () => {
  assert.deepEqual(cleanNotes({}).value, { rpe: null, feel: null, note: null });
  assert.deepEqual(cleanNotes({ rpe: '7', feel: '4', note: '  heavy legs \n' }).value, { rpe: 7, feel: 4, note: 'heavy legs' });
  assert.deepEqual(cleanNotes({ rpe: 0, feel: '', note: '' }).value, { rpe: 0, feel: null, note: null });
  assert.match(cleanNotes({ rpe: '11' }).error, /0 to 10/);
  assert.match(cleanNotes({ rpe: '6.5' }).error, /whole number/);
  assert.match(cleanNotes({ feel: '9' }).error, /feeling/);
  assert.match(cleanNotes({ note: 'x'.repeat(501) }).error, /500/);
});

test('notes text and badge', () => {
  assert.equal(hasNotes({}), false);
  assert.equal(hasNotes({ rpe: 0 }), true);
  assert.equal(notesText({ rpe: 7, feel: 4, note: 'hot day' }), 'effort 7/10 (very hard), felt good: hot day');
  assert.equal(notesText({ note: 'only a note' }), 'only a note');
  assert.equal(notesBadge({ rpe: 7, feel: 2, note: 'x' }), '7/10 · weak · …');
  assert.equal(notesBadge({ note: 'x' }), 'note');
  assert.equal(notesBadge({}), '');
});

test('compliance bands by time (trail) and distance (road)', () => {
  const today = '2027-01-10';
  const w = { role: 'E', date: '2027-01-08', plannedMin: 50, plannedKm: 8 };
  const run = (min, km = 8) => ({ movingSec: min * 60, distanceKm: km });
  assert.equal(compliance(w, run(50), today, 'trail').level, 'green');
  assert.equal(compliance(w, run(40), today, 'trail').level, 'green');
  assert.equal(compliance(w, run(39), today, 'trail').level, 'yellow');
  assert.equal(compliance(w, run(61), today, 'trail').level, 'yellow');
  assert.equal(compliance(w, run(24), today, 'trail').level, 'orange');
  assert.equal(compliance(w, run(80), today, 'trail').level, 'orange');
  assert.match(compliance(w, run(80), today, 'trail').label, /well over \(160% of planned time\)/);
  // road: distance decides, not time
  assert.equal(compliance(w, run(80, 8.4), today, 'road').level, 'green');
  assert.equal(compliance(w, run(50, 3), today, 'road').basis, 'distance');
  assert.equal(compliance(w, run(50, 3), today, 'road').level, 'orange');
  assert.equal(compliance({ ...w, plannedKm: null }, run(50, 3), today, 'road').basis, 'time');
  assert.equal(compliance(w, null, today, 'trail').level, 'red');
  assert.equal(compliance({ ...w, date: today }, null, today, 'trail').level, null, 'today is not missed yet');
  assert.equal(compliance({ ...w, date: '2027-02-01' }, null, today, 'trail').level, null);
  assert.equal(compliance({ ...w, role: 'S' }, null, today, 'trail').level, null);
  assert.equal(compliance({ ...w, role: 'RACE' }, null, today, 'trail').level, null);
});

test('notes and compliance reach the CSV and the AI report', () => {
  const settings = settingsFor({ mode: 'trail', distanceKm: 25, gain: 1200, runs: 4, weeks: 16, terrain: TERRAIN });
  const plan = generatePlan(settings, hist(), { today: '2026-12-28' }).plan;
  const long = plan.weeks[1].workouts.find((x) => x.role === 'L');
  const today = addDays(plan.weeks[2].start, 1);
  const runs = [{ id: 1, date: long.date, matchedWorkoutId: long.id, distanceKm: 12, movingSec: long.plannedMin * 60 * 0.6, avgPaceSecPerKm: 400, gainM: 100, rpe: 8, feel: 2, note: 'hot, ran out of water' }];
  const csv = actualCsv(plan, runs, { today, mode: 'trail' }).trim().split('\n');
  const head = csv[0].split(',');
  for (const c of ['compliance', 'rpe', 'feel', 'note']) assert.ok(head.includes(c), c);
  const row = csv.find((l) => l.startsWith(long.date) && l.includes(long.code)).split(',');
  assert.equal(row[head.indexOf('compliance')], 'a little off');
  assert.equal(row[head.indexOf('rpe')], '8');
  assert.equal(row[head.indexOf('feel')], 'weak');
  const easy = plan.weeks[1].workouts.find((x) => x.role === 'E');
  assert.equal(csv.find((l) => l.startsWith(easy.date)).split(',')[head.indexOf('compliance')], 'missed');
  const md = aiReport({ plan, runs, settings, today, range: 'all', history: hist() });
  assert.match(md, /How it felt \(my notes\) — effort 8\/10 \(very hard\), felt weak: hot, ran out of water/);
});
