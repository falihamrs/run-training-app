// Edits to single workouts and weeks of a plan, made by hand or from an AI's change block.
// Every edit goes through the same checks. A manual edit that breaks a training rule is allowed with a
// warning (it is your plan); the same edit from an AI is refused. Past workouts, the race and runs already
// matched to a workout are never changed.
import { WEEKDAYS, addDays, diffDays, nextMonday } from './dates.js';
import * as W from './plan/workouts.js';
import { riegelTime } from './riegel.js';

export const MIN_RUN_MIN = 15;
export const MAX_RUN_MIN = 360;
const HARD = new Set(['Q1', 'Q2', 'L', 'M', 'RACE']);
const EASY_ROLES = new Set(['E', 'R', 'L', 'M']);
const UNDO_DEPTH = 10;

const clone = (x) => JSON.parse(JSON.stringify(x));
const round5 = (x) => Math.max(5, Math.round(x / 5) * 5);
const isRun = (w) => w.role !== 'S';

function find(plan, id) {
  for (const week of plan.weeks) {
    const w = week.workouts.find((x) => x.id === id);
    if (w) return { week, w };
  }
  return null;
}

/** Seconds per km for easy running in this plan (stored on new plans, worked out from old ones). */
function easyPaceOf(plan) {
  if (plan.easyPaceSecPerKm) return plan.easyPaceSecPerKm;
  const easy = plan.weeks.flatMap((w) => w.workouts).filter((w) => (w.code === 'EZ' || w.code === 'LR') && w.plannedKm > 0);
  if (!easy.length) return 390;
  const min = easy.reduce((s, w) => s + w.plannedMin, 0);
  const km = easy.reduce((s, w) => s + w.plannedKm, 0);
  return Math.round((min * 60) / km);
}

export function retotal(plan, week) {
  const runs = week.workouts.filter((w) => w.role !== 'S' && w.role !== 'RACE');
  week.plannedMin = runs.reduce((s, w) => s + w.plannedMin, 0);
  week.plannedVertM = runs.reduce((s, w) => s + (w.plannedVertM ?? 0), 0);
  if (plan.mode !== 'trail') week.plannedKm = Math.round(runs.reduce((s, w) => s + (w.plannedKm ?? 0), 0) * 10) / 10;
}

function sortWeek(week) {
  week.workouts.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.role === 'S' ? 1 : b.role === 'S' ? -1 : 0));
}

/** Why a workout cannot be changed at all, or null. */
export function lockReason(plan, id, { today, source = 'manual', runs = [] }) {
  const f = find(plan, id);
  if (!f) return `There is no workout "${id}" in this plan.`;
  const { week, w } = f;
  if (w.role === 'RACE') return 'The race cannot be changed here. Change the race in Settings.';
  if (week.locked) return 'This week is locked because it was already trained when the plan was regenerated.';
  if (w.date < today) return 'This workout is in the past.';
  if (source === 'ai' && w.date < nextMonday(today)) return 'Changes from an AI start next Monday, so the current week stays as it is.';
  if (runs.some((r) => r.matchedWorkoutId === id)) return 'A run is already matched to this workout.';
  return null;
}

// set the main part of an easy-type workout so the whole workout lasts `min`
function resizeEasy(w, min) {
  const steps = clone(w.steps);
  const others = (s) => s.kind !== 'easy' && s.kind !== 'steady';
  const main = steps.filter((s) => s.kind === 'easy' || s.kind === 'steady').sort((a, b) => b.durationMin - a.durationMin)[0];
  if (!main) return W.easySteps(min, { zone: 'Z2' });
  const rest = W.totalMinutes(steps) - main.durationMin;
  main.durationMin = Math.max(10, min - rest);
  if (W.totalMinutes(steps) > min && steps.some(others)) {
    // the strides or blocks around it do not fit: keep just the easy running
    return [{ ...main, durationMin: min }];
  }
  return steps;
}

function setClimb(w, newMin) {
  if (!w.plannedVertM) return;
  const cap = Math.floor((400 * newMin) / 60 / 10) * 10;
  const v = Math.min(cap, Math.round((w.plannedVertM * newMin) / w.plannedMin / 10) * 10);
  const total = w.steps.reduce((s, x) => s + (x.climbM ?? 0), 0);
  if (total > 0) for (const s of w.steps) if (s.climbM) s.climbM = Math.round((s.climbM * v) / total);
  // keep the step total equal to the workout total after rounding
  const diff = v - w.steps.reduce((s, x) => s + (x.climbM ?? 0), 0);
  const first = w.steps.find((s) => s.climbM);
  if (first) first.climbM += diff;
  w.plannedVertM = v;
}

function setMinutes(plan, w, steps) {
  const old = w.plannedMin;
  const min = W.totalMinutes(steps);
  w.steps = steps;
  setClimb(w, min);
  if (plan.mode !== 'trail' && w.plannedKm != null && old > 0) w.plannedKm = Math.round(((w.plannedKm * min) / old) * 10) / 10;
  w.plannedMin = min;
}

// turns a run into an easy run of `min` minutes, keeping some climbing on a hills or incline day
function makeEasy(plan, w, min) {
  const climbs = plan.mode === 'trail' && (w.terrain === 'hills' || w.terrain === 'incline') && w.plannedVertM > 0;
  const vert = climbs ? Math.min(Math.round((w.plannedVertM * min) / w.plannedMin / 10) * 10, Math.floor((400 * min) / 60 / 10) * 10) : 0;
  const steps = W.easySteps(min, { zone: 'Z2', flat: !climbs, climbM: vert || 0 });
  const km = plan.mode === 'trail' ? null : Math.round(((min * 60) / easyPaceOf(plan)) * 10) / 10;
  Object.assign(w, { code: 'EZ', name: W.NAMES.EZ, role: 'E', steps, plannedMin: W.totalMinutes(steps), plannedVertM: vert, plannedKm: km, notes: [] });
}

// training-rule checks on the plan after an edit; returns messages
function ruleProblems(plan, week, w, before, { moved = false, oldMin = null } = {}) {
  const out = [];
  const snap = plan.settingsSnapshot ?? {};
  if (moved && w.role !== 'S' && (snap.unavailableDays ?? []).includes(w.weekday)) out.push(`${w.weekday} is one of your unavailable days.`);
  if (moved && HARD.has(w.role)) {
    // the long run and the medium run of a back-to-back weekend belong together
    const pair = (a, b) => (a === 'L' && b === 'M') || (a === 'M' && b === 'L');
    const near = plan.weeks.flatMap((x) => x.workouts).find((x) => x !== w && HARD.has(x.role) && Math.abs(diffDays(x.date, w.date)) <= 1 && !pair(x.role, w.role));
    if (near) out.push(`A hard session would be ${near.date === w.date ? 'on the same day as' : 'next to'} ${near.name} on ${near.weekday} ${near.date}.`);
  }
  const trail = plan.mode === 'trail';
  const target = trail ? week.targetHours * 60 : week.targetKm;
  const now = trail ? week.plannedMin : week.plannedKm;
  const was = trail ? before.plannedMin : before.plannedKm;
  if (target > 0 && now > was && now > 1.1 * Math.max(target, was)) {
    out.push(`Week ${week.n} would be ${Math.round((100 * now) / target)}% of its target ${trail ? 'time' : 'distance'}, more than the 10% the plan allows.`);
  }
  if (w && w.role === 'L' && oldMin != null && w.plannedMin > oldMin) {
    const prevLong = Math.max(0, ...plan.weeks.filter((x) => x.n < week.n).flatMap((x) => x.workouts).filter((x) => x.role === 'L').map((x) => x.plannedMin));
    if (prevLong > 0 && w.plannedMin > Math.max(prevLong * 1.1, prevLong + 15)) out.push(`The long run would grow from ${prevLong} to ${w.plannedMin} minutes, faster than the plan allows.`);
  }
  if (w && w.plannedVertM && w.plannedVertM > (400 * w.plannedMin) / 60 + 0.5) out.push('More than 400 m of climbing per hour.');
  if (moved && w && w.role !== 'S' && w.plannedVertM > 0 && plan.mode === 'trail' && !['hills', 'incline'].includes(w.terrain)) {
    out.push(`${w.name} has ${w.plannedVertM} m of climbing planned, but ${w.weekday} is a flat day.`);
  }
  return out;
}

/**
 * Applies one change to a copy of the plan. A change is one of:
 *   { op: 'move', workout, to: 'Mon'..'Sun', week? } within the same week; by hand also to the week before or after (week = its number)
 *   { op: 'swap', workout, with }                 two workouts of one week trade days
 *   { op: 'duration', workout, minutes }
 *   { op: 'easy', workout, minutes? }             becomes an easy run (default: same length, at most 45 min)
 *   { op: 'rest', workout }                       removed: a rest day
 *   { op: 'scaleWeek', week, factor }             every changeable workout in the week, 0.5 to 1.1
 *   { op: 'align', workout, date }                  move a (done) workout to the day it was really run (by hand only)
 *   { op: 'away', from, to, mode: 'pause'|'easier' }  time away or not feeling 100% (by hand only)
 *   { op: 'tuneUp', date, distanceKm, gainM?, name?, minutes? }  a tune-up (B) race with a mini taper (by hand only)
 * @returns {{ ok:boolean, plan?:object, error?:string, warnings:string[], summary?:string }}
 */
export function applyChange(planIn, change, { today, source = 'manual', runs = [], at = null } = {}) {
  const plan = clone(planIn);
  const fail = (error) => ({ ok: false, error, warnings: [] });
  const op = change?.op;
  if (op === 'scaleWeek') return scaleWeek(plan, change, { today, source, runs, at });
  if (op === 'swap') return swapWorkouts(plan, change, { today, source, runs, at });
  if (op === 'align') return alignToRun(plan, change, { today, source, runs, at });
  if (op === 'away') return timeAway(plan, change, { today, source, runs, at });
  if (op === 'tuneUp') return addTuneUp(plan, change, { today, source, runs, at });
  if (!['move', 'duration', 'easy', 'rest'].includes(op)) return fail(`Unknown change "${op}".`);
  const lock = lockReason(plan, change.workout, { today, source, runs });
  if (lock) return fail(lock);
  const found = find(plan, change.workout);
  const { w } = found;
  let { week } = found;
  let before = { plannedMin: week.plannedMin, plannedKm: week.plannedKm };
  const label = `${w.weekday} ${w.date} ${w.name}`;
  const oldMin = w.plannedMin;
  let summary;
  let crossWeek = null;

  if (op === 'move') {
    const to = String(change.to ?? '').slice(0, 3);
    const day = WEEKDAYS.find((d) => d.toLowerCase() === to.toLowerCase());
    if (!day) return fail('Give a weekday to move to, Mon to Sun.');
    // a move may also go to the week before or after (by hand only): the workout changes week and both weeks are re-totalled
    const from = week;
    if (change.week != null && Number(change.week) !== week.n) {
      const target = plan.weeks.find((x) => x.n === Number(change.week));
      if (!target) return fail(`There is no week ${change.week} in this plan.`);
      if (source === 'ai') return fail('Changes from an AI move a workout within its own week.');
      if (Math.abs(target.n - week.n) !== 1) return fail('A workout can move to the week before or the week after, not further.');
      if (target.locked) return fail(`Week ${target.n} is locked because it was already trained when the plan was regenerated.`);
      week = target;
      before = { plannedMin: week.plannedMin, plannedKm: week.plannedKm };
    }
    const date = addDays(week.start, WEEKDAYS.indexOf(day));
    if (date === w.date) return fail('The workout is already on that day.');
    if (date > plan.raceDate || (w.role !== 'S' && date === plan.raceDate)) return fail('That day is not before the race.');
    if (date < today || (source === 'ai' && date < nextMonday(today))) return fail('That day is in the past.');
    const taken = week.workouts.find((x) => x.date === date && x !== w && (isRun(x) === isRun(w)));
    if (taken) return fail(`${day} already has ${taken.name}. Move that one first, or make one of them a rest day.`);
    const id = `w${week.n}-${day}${isRun(w) ? (w.code === 'SHK' ? '-SHK' : '') : '-S'}`;
    if (plan.weeks.some((x) => x.workouts.some((y) => y.id === id && y !== w))) return fail('That day already has a workout with the same id.');
    summary = `${label} moved to ${day} ${date}${week !== from ? ` (week ${week.n})` : ''}`;
    Object.assign(w, { date, weekday: day, id, terrain: isRun(w) ? plan.settingsSnapshot?.dayTerrain?.[day] ?? w.terrain : w.terrain });
    if (week !== from) {
      from.workouts = from.workouts.filter((x) => x !== w);
      week.workouts.push(w);
      if ('week' in w) w.week = week.n;
      retotal(plan, from);
      crossWeek = from;
    }
    sortWeek(week);
  } else if (op === 'rest') {
    week.workouts = week.workouts.filter((x) => x !== w);
    summary = `${label} removed (rest day)`;
  } else if (op === 'duration') {
    if (!isRun(w)) return fail('The strength session has a fixed length.');
    const min = Math.round(Number(change.minutes));
    if (!Number.isFinite(min) || min < MIN_RUN_MIN || min > MAX_RUN_MIN) return fail(`Give a length between ${MIN_RUN_MIN} and ${MAX_RUN_MIN} minutes.`);
    if (min === w.plannedMin) return fail('The workout already has that length.');
    if (EASY_ROLES.has(w.role) || w.code === 'EZ' || w.code === 'SHK') setMinutes(plan, w, resizeEasy(w, min));
    else if (min < w.plannedMin) {
      const steps = W.fitSteps(w.steps, min);
      if (W.totalMinutes(steps) > min + 2) return fail(`This session cannot be shorter than about ${W.totalMinutes(steps)} minutes. Make it an easy run instead.`);
      setMinutes(plan, w, steps);
    } else return fail('Quality sessions can be made shorter, not longer. Add an easy run instead.');
    summary = `${label}: ${oldMin} → ${w.plannedMin} min`;
  } else if (op === 'easy') {
    if (!isRun(w)) return fail('Only runs can become an easy run.');
    const min = change.minutes == null ? Math.min(w.plannedMin, 45) : Math.round(Number(change.minutes));
    if (!Number.isFinite(min) || min < MIN_RUN_MIN || min > MAX_RUN_MIN) return fail(`Give a length between ${MIN_RUN_MIN} and ${MAX_RUN_MIN} minutes.`);
    summary = `${label} → easy run ${min} min`;
    makeEasy(plan, w, min);
  }
  if (w && op !== 'rest') { w.edited = true; delete w.adjusted; }
  retotal(plan, week);
  const problems = ruleProblems(plan, week, op === 'rest' ? null : w, before, { moved: op === 'move', oldMin });
  if (crossWeek) {
    const count = (role) => week.workouts.filter((x) => x.role === role).length;
    if (w.role === 'L' && count('L') > 1) problems.push(`Week ${week.n} would have two long runs.`);
    else if (HARD.has(w.role) && w.role !== 'L' && week.workouts.filter((x) => HARD.has(x.role) && x.role !== 'L').length > 2) problems.push(`Week ${week.n} would have more than two hard sessions.`);
    if (week.phase !== crossWeek.phase) problems.push(`This session was built for the ${crossWeek.phase} phase and week ${week.n} is in the ${week.phase} phase.`);
    if (week.kind === 'down' && crossWeek.kind !== 'down') problems.push(`Week ${week.n} is a down week, meant for recovery.`);
  }
  if (problems.length && source === 'ai') return fail(problems.join(' '));
  log(plan, { source, change, summary, at, warnings: problems });
  return { ok: true, plan, warnings: problems, summary };
}

// Two workouts of one week trade days. A run swaps with a run and a strength session with a strength
// session; a workout going to an empty day is a move. Same locks, warnings and undo as any other edit.
function swapWorkouts(plan, change, { today, source, runs, at }) {
  const fail = (error) => ({ ok: false, error, warnings: [] });
  const idA = String(change.workout ?? '');
  const idB = String(change.with ?? '');
  if (!idB) return fail('Give the other workout to swap with.');
  if (idA === idB) return fail('Choose two different workouts to swap.');
  for (const id of [idA, idB]) {
    const lock = lockReason(plan, id, { today, source, runs });
    if (lock) return fail(lock);
  }
  const fa = find(plan, idA);
  const fb = find(plan, idB);
  if (fa.week !== fb.week) return fail('Swapping works within one week. Move a workout to a day in its own week instead.');
  const { week, w: a } = fa;
  const b = fb.w;
  if (isRun(a) !== isRun(b)) return fail('Swap a run with a run, or a strength session with a strength session.');
  if (a.date === b.date) return fail('Both workouts are already on the same day.');
  const idFor = (w, day) => `w${week.n}-${day}${isRun(w) ? (w.code === 'SHK' ? '-SHK' : '') : '-S'}`;
  const newA = idFor(a, b.weekday);
  const newB = idFor(b, a.weekday);
  if (plan.weeks.some((x) => x.workouts.some((y) => y !== a && y !== b && (y.id === newA || y.id === newB)))) return fail('One of those days already has a workout with the same id.');
  const before = { plannedMin: week.plannedMin, plannedKm: week.plannedKm };
  const labelA = `${a.weekday} ${a.name}`;
  const labelB = `${b.weekday} ${b.name}`;
  const dayTerrain = plan.settingsSnapshot?.dayTerrain ?? {};
  const [da, dateA, dateB] = [a.weekday, a.date, b.date];
  Object.assign(a, { date: dateB, weekday: b.weekday, id: newA, terrain: isRun(a) ? dayTerrain[b.weekday] ?? a.terrain : a.terrain, edited: true, adjusted: false });
  Object.assign(b, { date: dateA, weekday: da, id: newB, terrain: isRun(b) ? dayTerrain[da] ?? b.terrain : b.terrain, edited: true, adjusted: false });
  sortWeek(week);
  retotal(plan, week);
  const problems = [...new Set([a, b].flatMap((w) => ruleProblems(plan, week, w, before, { moved: true })))];
  const summary = `${labelA} swapped with ${labelB}`;
  if (problems.length && source === 'ai') return fail(problems.join(' '));
  log(plan, { source, change, summary, at, warnings: problems });
  return { ok: true, plan, warnings: problems, summary };
}

function scaleWeek(plan, change, { today, source, runs, at }) {
  const fail = (error) => ({ ok: false, error, warnings: [] });
  const week = plan.weeks.find((x) => x.n === Number(change.week));
  if (!week) return fail(`There is no week ${change.week} in this plan.`);
  const factor = Number(change.factor);
  const [lo, hi] = source === 'ai' ? [0.7, 1.1] : [0.5, 1.1];
  if (!Number.isFinite(factor) || factor < lo || factor > hi || factor === 1) return fail(`Give a factor between ${lo} and ${hi}, for example 0.9 for 10% less.`);
  const before = { plannedMin: week.plannedMin, plannedKm: week.plannedKm };
  let changed = 0;
  for (const w of week.workouts) {
    if (!isRun(w) || lockReason(plan, w.id, { today, source, runs })) continue;
    const min = Math.max(MIN_RUN_MIN, round5(w.plannedMin * factor));
    if (min === w.plannedMin) continue;
    if (EASY_ROLES.has(w.role) || w.code === 'EZ' || w.code === 'SHK') setMinutes(plan, w, resizeEasy(w, min));
    else if (factor < 1) setMinutes(plan, w, W.fitSteps(w.steps, min));
    else continue; // quality sessions do not grow
    w.edited = true;
    changed++;
  }
  if (!changed) return fail(`Nothing in week ${week.n} can be changed (past, matched or already at the shortest length).`);
  retotal(plan, week);
  const summary = `Week ${week.n}: ${factor < 1 ? `${Math.round((1 - factor) * 100)}% less` : `${Math.round((factor - 1) * 100)}% more`} (${changed} workout${changed === 1 ? '' : 's'})`;
  const problems = ruleProblems(plan, week, null, before);
  if (problems.length && source === 'ai') return fail(problems.join(' '));
  log(plan, { source, change, summary, at, warnings: problems });
  return { ok: true, plan, warnings: problems, summary };
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const ROUGH = new Set(['Q1', 'Q2', 'M', 'L']);

// changes one run for time away or a tune-up race: 'rest' removes it, a number of minutes makes it easy
// (`keepLong` keeps a long run's role so the week still shows its long run)
function ease(plan, week, w, how, note, { easy = false } = {}) {
  if (how === 'rest') { week.workouts = week.workouts.filter((x) => x !== w); return 'removed'; }
  const min = Math.max(MIN_RUN_MIN, Math.min(MAX_RUN_MIN, round5(how)));
  if (easy && ROUGH.has(w.role)) makeEasy(plan, w, Math.min(min, w.plannedMin));
  else if (w.role === 'L' || w.role === 'E' || w.role === 'R' || w.code === 'EZ' || w.code === 'SHK') {
    if (min >= w.plannedMin) return null;
    setMinutes(plan, w, resizeEasy(w, min));
  } else makeEasy(plan, w, Math.min(min, w.plannedMin));
  w.edited = true;
  w.adjusted = true;
  w.notes = [...(w.notes ?? []), note];
  return 'eased';
}

const changeable = (plan, w, ctx) => w.role !== 'RACE' && !lockReason(plan, w.id, ctx);
const fmtDay = (d) => { const [y, m, dd] = d.split('-').map(Number); return `${dd} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1]}`; };

/**
 * Time away or not feeling 100%: the days from `from` to `to` become rest ('pause') or gentle running
 * ('easier'), then a return period eases back in: up to 7 days after a pause, up to 4 after easier days.
 */
export const AWAY_MAX_DAYS = 28;
function timeAway(plan, change, { today, source, runs, at }) {
  const fail = (error) => ({ ok: false, error, warnings: [] });
  if (source === 'ai') return fail('Time away is set by hand on the Plan page.');
  const mode = change.mode === 'easier' ? 'easier' : change.mode === 'pause' ? 'pause' : null;
  if (!mode) return fail('Choose whether to rest completely or to keep running easy.');
  if (!ISO.test(change.from ?? '') || !ISO.test(change.to ?? '')) return fail('Give the first and the last day.');
  if (change.to < change.from) return fail('The last day is before the first day.');
  if (change.to < today) return fail('These days are already past; only today and later days can change.');
  const from = change.from < today ? today : change.from;
  const days = diffDays(change.from, change.to) + 1;
  if (days > AWAY_MAX_DAYS) return fail(`Time away can cover at most ${AWAY_MAX_DAYS} days. For longer breaks, regenerate the plan when you are back.`);
  if (change.to >= plan.raceDate || from >= plan.raceDate) return fail('The race falls inside this period. Change the race in Settings, or end the time away earlier.');
  const back = mode === 'pause' ? Math.min(7, Math.max(3, days)) : Math.min(4, days);
  const backEnd = addDays(change.to, back);
  const ctx = { today, source, runs };
  const touched = new Set();
  let removed = 0, eased = 0;
  const label = `${fmtDay(change.from)} to ${fmtDay(change.to)}`;
  for (const week of plan.weeks) {
    for (const w of [...week.workouts]) {
      if (w.date < from || w.date > backEnd || !changeable(plan, w, ctx)) continue;
      let how;
      if (w.date <= change.to) {
        if (mode === 'pause' || w.role === 'S') how = 'rest';
        else how = ROUGH.has(w.role) ? (w.role === 'L' ? w.plannedMin * 0.6 : Math.min(40, w.plannedMin * 0.6)) : w.plannedMin * 0.7;
      } else {
        if (w.role === 'S') continue;
        const longCut = mode === 'pause' && days >= 7 ? 0.7 : 0.85;
        how = w.role === 'L' ? w.plannedMin * longCut : ROUGH.has(w.role) ? Math.min(45, w.plannedMin * 0.8) : w.plannedMin * 0.85;
      }
      const r = ease(plan, week, w, how, w.date <= change.to ? `Eased: ${mode === 'pause' ? 'time away' : 'not feeling 100%'} (${label}).` : `Eased: return after ${label}.`);
      if (!r) continue;
      if (r === 'removed') removed++; else eased++;
      touched.add(week);
    }
  }
  if (!touched.size) return fail('Nothing in these days can change (past, matched, locked or already easy).');
  for (const week of touched) { sortWeek(week); retotal(plan, week); }
  const warnings = [];
  if (days > 14) warnings.push('More than two weeks away: consider regenerating the plan from next Monday so it starts from what you can run now.');
  const summary = `${mode === 'pause' ? 'Time away' : 'Not feeling 100%'} ${label}: ${removed ? `${removed} workout${removed === 1 ? '' : 's'} removed` : ''}${removed && eased ? ', ' : ''}${eased ? `${eased} eased` : ''}, easing back in until ${fmtDay(backEnd)}`;
  log(plan, { source, change, summary, at, warnings, weeks: [...touched].map((w) => w.n) });
  return { ok: true, plan, warnings, summary };
}

/**
 * Moves a workout to the day it was actually run, also when it is in the past or already matched: the plan
 * then shows what really happened. A same-kind session that was planned on that day and has no run takes the
 * old day (a swap, as when two sessions were swapped on the watch). Within 7 days, by hand only.
 * Returns idMap { oldId: newId } so the caller can update the runs matched to these workouts.
 */
function alignToRun(plan, change, { today, source, runs = [], at }) {
  const fail = (error) => ({ ok: false, error, warnings: [] });
  if (source === 'ai') return fail('Moving a session to the day it was run is done by hand.');
  const f = find(plan, String(change.workout ?? ''));
  if (!f) return fail(`There is no workout "${change.workout}" in this plan.`);
  const { week: fromWeek, w: a } = f;
  const date = change.date;
  if (a.role === 'RACE') return fail('The race cannot be moved here. Change the race in Settings.');
  if (!ISO.test(date ?? '')) return fail('Give the day the session was run.');
  if (date === a.date) return fail('The session is already on that day.');
  if (Math.abs(diffDays(a.date, date)) > 7) return fail('The run is more than a week away from the planned day.');
  if (date >= plan.raceDate) return fail('That day is on or after the race.');
  const toWeek = plan.weeks.find((x) => date >= x.start && date <= addDays(x.start, 6));
  if (!toWeek) return fail('That day is outside the plan.');
  for (const wk of [fromWeek, toWeek]) if (wk.locked) return fail(`Week ${wk.n} is locked because it was already trained when the plan was regenerated.`);
  const matched = new Set(runs.map((r) => r.matchedWorkoutId).filter(Boolean));
  const day = WEEKDAYS[(diffDays(toWeek.start, date) + 7) % 7];
  const idFor = (w, wk, d) => `w${wk.n}-${d}${isRun(w) ? (w.code === 'SHK' ? '-SHK' : '') : '-S'}`;
  const newA = idFor(a, toWeek, day);
  const b = toWeek.workouts.find((x) => x !== a && x.date === date && isRun(x) === isRun(a) && x.role !== 'RACE' && !matched.has(x.id));
  const newB = b ? idFor(b, fromWeek, a.weekday) : null;
  const clash = plan.weeks.some((x) => x.workouts.some((y) => y !== a && y !== b && (y.id === newA || (newB && y.id === newB))));
  if (clash) return fail(`${day} ${date} already has a session with a run matched to it. Unmatch one of them first.`);
  const before = { plannedMin: toWeek.plannedMin, plannedKm: toWeek.plannedKm };
  const dayTerrain = plan.settingsSnapshot?.dayTerrain ?? {};
  const idMap = { [a.id]: newA };
  const label = `${a.weekday} ${a.name}`;
  const [oldDate, oldDay] = [a.date, a.weekday];
  const place = (w, wk, d, dt, id) => {
    const from = plan.weeks.find((x) => x.workouts.includes(w));
    if (from !== wk) { from.workouts = from.workouts.filter((x) => x !== w); wk.workouts.push(w); }
    Object.assign(w, { date: dt, weekday: d, id, terrain: isRun(w) ? dayTerrain[d] ?? w.terrain : w.terrain, edited: true, ...('week' in w ? { week: wk.n } : {}) });
  };
  if (b) { idMap[b.id] = newB; place(b, fromWeek, oldDay, oldDate, newB); }
  place(a, toWeek, day, date, newA);
  for (const wk of new Set([fromWeek, toWeek])) { sortWeek(wk); retotal(plan, wk); }
  const problems = [...new Set([a, b].filter(Boolean).flatMap((w) => ruleProblems(plan, plan.weeks.find((x) => x.workouts.includes(w)), w, before, { moved: true })))];
  const summary = b ? `${label} moved to ${day} ${date}, where it was run; ${b.name} moved to ${oldDay} ${oldDate}` : `${label} moved to ${day} ${date}, where it was run`;
  log(plan, { source, change, summary, at, warnings: problems });
  plan.edits[plan.edits.length - 1].idMap = idMap;
  return { ok: true, plan, warnings: problems, summary, idMap };
}

/** Estimated minutes for a tune-up race, from the main race estimate. */
export function tuneUpMinutes(plan, distanceKm, gainM = 0) {
  const r = plan.race ?? {};
  if (plan.mode === 'trail') {
    const mid = r.expectedDurationMin ? (r.expectedDurationMin[0] + r.expectedDurationMin[1]) / 2 : null;
    const eMain = r.kmEffort ?? (r.distanceKm ?? 0) + (r.elevationGainM ?? 0) / 100;
    if (mid && eMain > 0) return Math.round(mid * Math.pow((distanceKm + gainM / 100) / eMain, 1.06));
  } else if (r.predictedSec && r.distanceKm) return Math.round(riegelTime(r.predictedSec, r.distanceKm, distanceKm) / 60);
  return Math.round(distanceKm * (easyPaceOf(plan) * 0.85) / 60);
}

/**
 * A tune-up (B) race: it takes the place of the run on that day and of the week's main quality session,
 * the 3 days before are kept easy (a mini taper) and the 2 days after are easy or rest.
 */
function addTuneUp(plan, change, { today, source, runs, at }) {
  const fail = (error) => ({ ok: false, error, warnings: [] });
  if (source === 'ai') return fail('Tune-up races are added by hand on the Plan page.');
  const date = change.date;
  if (!ISO.test(date ?? '')) return fail('Give the date of the tune-up race.');
  if (date < today) return fail('That date is in the past.');
  if (diffDays(date, plan.raceDate) < 14) return fail('A tune-up race needs to be at least 2 weeks before your main race.');
  const week = plan.weeks.find((x) => date >= x.start && date <= addDays(x.start, 6));
  if (!week) return fail('That date is outside the plan.');
  if (week.locked) return fail(`Week ${week.n} is locked because it was already trained when the plan was regenerated.`);
  if (week.workouts.some((x) => x.code === 'BR')) return fail(`Week ${week.n} already has a tune-up race.`);
  const km = Number(change.distanceKm);
  if (!Number.isFinite(km) || km < 1 || km > 100) return fail('Give a distance between 1 and 100 km.');
  const trail = plan.mode === 'trail';
  const gain = trail ? Math.max(0, Math.round(Number(change.gainM) || 0)) : 0;
  if (gain > 6000) return fail('Give the climbing in metres, at most 6000.');
  const est = change.minutes != null && change.minutes !== '' ? Math.round(Number(change.minutes)) : tuneUpMinutes(plan, km, gain);
  if (!Number.isFinite(est) || est < 5 || est > 900) return fail('Give the expected time in minutes, between 5 and 900.');
  const ctx = { today, source, runs };
  const touched = new Set([week]);
  const day = WEEKDAYS[(diffDays(week.start, date) + 7) % 7];
  for (const w of week.workouts.filter((x) => x.date === date)) {
    if (!changeable(plan, w, ctx)) return fail(`${w.name} on that day cannot change (${lockReason(plan, w.id, ctx) ?? 'it is the race'}).`);
  }
  const replaced = week.workouts.filter((x) => x.date === date).map((x) => x.name);
  week.workouts = week.workouts.filter((x) => x.date !== date);
  const name = String(change.name ?? '').trim().slice(0, 60);
  const title = `Tune-up race${name ? `: ${name}` : ''}, ${km} km${gain ? `, ${gain} m` : ''}`;
  const steps = [{ kind: 'warmup', durationMin: 12, zone: 'Z2' }, { kind: 'work', durationMin: est, zone: est > 90 ? 'Z3' : 'Z4', flat: !gain, ...(gain ? { climbM: gain } : {}), note: `Race ${km} km${gain ? ` with ${gain} m of climbing` : ''}; practise race-day routine and fuelling` }];
  const br = { id: `w${week.n}-${day}`, date, weekday: day, week: week.n, code: 'BR', name: title, role: 'Q1', terrain: trail ? (gain ? 'hills' : 'flat') : 'flat',
    steps, plannedMin: W.totalMinutes(steps), plannedKm: km, plannedVertM: gain, notes: ['A tune-up race: run it hard or as a controlled rehearsal. The days around it are kept easy.'], locked: false, edited: true, adjusted: true };
  week.workouts.push(br);
  let eased = 0;
  const note = `Eased around the tune-up race on ${fmtDay(date)}.`;
  for (const wk of plan.weeks) {
    for (const w of [...wk.workouts]) {
      if (w === br || !changeable(plan, w, ctx)) continue;
      const d = diffDays(date, w.date);
      let how = null;
      if (w.role === 'S' && (d === -1 || d === 1)) how = 'rest';
      else if (w.role === 'S') continue;
      else if (d >= -3 && d <= -1 && ROUGH.has(w.role)) how = w.role === 'L' ? w.plannedMin * 0.6 : Math.min(40, w.plannedMin);
      else if (d >= 1 && d <= 2) how = ROUGH.has(w.role) ? Math.min(35, w.plannedMin) : Math.min(40, w.plannedMin);
      else if (wk === week && w.role === 'Q1') how = Math.min(45, w.plannedMin); // the race is this week's main session
      if (how == null) continue;
      if (ease(plan, wk, w, how, note, { easy: d >= 1 })) { eased++; touched.add(wk); }
    }
  }
  for (const wk of touched) { sortWeek(wk); retotal(plan, wk); }
  const warnings = [];
  const target = trail ? week.targetHours * 60 : week.targetKm;
  const now = trail ? week.plannedMin : week.plannedKm;
  if (target > 0 && now > 1.1 * target) warnings.push(`Week ${week.n} is now ${Math.round((100 * now) / target)}% of its target ${trail ? 'time' : 'distance'}. Consider making another run of that week a rest day.`);
  if (week.kind === 'down') warnings.push(`Week ${week.n} is a down week, meant for recovery.`);
  if (week.phase === 'taper') warnings.push('This is a taper week; a hard race now can leave you tired for the main race.');
  const summary = `${title} added on ${day} ${date} (about ${Math.round(est)} min)${replaced.length ? `, replacing ${replaced.join(' and ')}` : ''}; ${eased} workout${eased === 1 ? '' : 's'} around it eased`;
  log(plan, { source, change, summary, at, warnings, weeks: [...touched].map((w) => w.n) });
  return { ok: true, plan, warnings, summary };
}

function log(plan, { source, change, summary, at, warnings, weeks = null }) {
  plan.edits = [...(plan.edits ?? []), { at: at ?? new Date().toISOString(), source, change: clone(change), summary, reason: change.reason ?? null, warnings, ...(weeks ? { weeks } : {}) }];
}

/**
 * Applies several changes in order as one step that can be undone together. Changes that fail are
 * skipped and reported; the others still apply.
 */
export function applyChanges(planIn, changes, opts = {}) {
  let plan = planIn;
  const results = [];
  for (const c of changes) {
    const r = applyChange(plan, c, opts);
    results.push({ change: c, ...r, plan: undefined });
    if (r.ok) plan = r.plan;
  }
  if (plan !== planIn) {
    const undo = [...(planIn.undo ?? []), { label: opts.label ?? results.filter((r) => r.ok).map((r) => r.summary).join('; '), weeks: planIn.weeks, edits: planIn.edits ?? [] }].slice(-UNDO_DEPTH);
    plan = { ...plan, undo };
  }
  return { plan, results };
}

export function canUndo(plan) {
  return Boolean(plan?.undo?.length);
}

export function undoLast(plan) {
  if (!canUndo(plan)) return plan;
  const last = plan.undo[plan.undo.length - 1];
  return { ...plan, weeks: last.weeks, edits: last.edits, undo: plan.undo.slice(0, -1) };
}

/** Edits made to weeks that a regeneration from `from` would rebuild. */
/** Tune-up races and time away that a rebuild from `from` keeps (they are applied again to the new weeks). */
export function adjustmentsKeptByRegen(plan, from) {
  return (plan.edits ?? []).filter((e) => (e.change?.op === 'tuneUp' && e.change.date >= from) || (e.change?.op === 'away' && e.change.to >= from)).map((e) => e.summary);
}

export function editsLostByRegen(plan, from) {
  const rebuilt = new Set(plan.weeks.filter((w) => w.start >= from).map((w) => w.n));
  // sessions changed only by a tune-up race or time away are not lost: those are put back after a rebuild
  return plan.weeks.filter((w) => rebuilt.has(w.n)).flatMap((w) => w.workouts).filter((w) => w.edited && !w.adjusted).length
    + (plan.edits ?? []).filter((e) => e.change?.op === 'rest' && rebuilt.has(Number(String(e.change.workout).match(/^w(\d+)-/)?.[1]))).length;
}

/**
 * Run matches to rewrite after workouts changed id: for each run matched to a key of idMap, its new
 * workout id. With `reverse`, maps back (used after undoing such an edit).
 */
export function matchUpdates(runs, idMap, { reverse = false } = {}) {
  const map = reverse ? Object.fromEntries(Object.entries(idMap).map(([k, v]) => [v, k])) : idMap;
  return runs.filter((r) => r.matchedWorkoutId && map[r.matchedWorkoutId] && map[r.matchedWorkoutId] !== r.matchedWorkoutId)
    .map((r) => ({ id: r.id, matchedWorkoutId: map[r.matchedWorkoutId] }));
}

/** The id maps of the edits an undo takes away, newest first. */
export function undoneIdMaps(planBefore, planAfter) {
  return (planBefore.edits ?? []).slice((planAfter.edits ?? []).length).filter((e) => e.idMap).map((e) => e.idMap).reverse();
}
