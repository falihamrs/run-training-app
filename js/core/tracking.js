// Milestone 5: match uploaded runs to planned workouts and measure compliance.
import { addDays, diffDays, nextMonday } from './dates.js';
import { generatePlan } from './plan/generate.js';
import { analyzeHistory } from './history.js';
import { applyChange } from './edits.js';

const isRunWorkout = (w) => w.role !== 'S';

/** Best planned workout for a run: same date first, then the day before or after. */
export function suggestMatch(plan, run, takenIds = new Set()) {
  if (!plan) return null;
  const all = plan.weeks.flatMap((w) => w.workouts);
  const near = all.filter((w) => isRunWorkout(w) && !takenIds.has(w.id) && Math.abs(diffDays(w.date, run.date)) <= 1);
  if (run.race) {
    const race = near.find((w) => w.code === 'RACE');
    if (race) return race.id;
  }
  const cands = near.filter((w) => w.code !== 'RACE');
  if (!cands.length) return null;
  const runMin = run.movingSec / 60;
  cands.sort((a, b) => Math.abs(diffDays(a.date, run.date)) - Math.abs(diffDays(b.date, run.date)) || Math.abs(a.plannedMin - runMin) - Math.abs(b.plannedMin - runMin));
  return cands[0].id;
}

export function runsByWorkout(runs) {
  const map = new Map();
  for (const r of runs) if (r.matchedWorkoutId) map.set(r.matchedWorkoutId, r);
  return map;
}

// Workout ids are only week number and weekday, so when a plan is replaced every old match has to be cleared
// or the run would attach itself to an unrelated workout in the new plan.
export function runsToUnlink(runs) {
  return runs.filter((r) => r.matchedWorkoutId).map((r) => r.id);
}

export function workoutStatus(workout, run, today) {
  if (workout.role === 'S') return 'strength';
  if (run) return 'done';
  if (workout.date < today) return 'missed';
  if (workout.date === today) return 'today';
  return 'upcoming';
}

export function weekProgress(week, runs, today, mode) {
  const end = addDays(week.start, 6);
  const inWeek = runs.filter((r) => r.date >= week.start && r.date <= end);
  const actualKm = inWeek.reduce((s, r) => s + r.distanceKm, 0);
  const actualMin = inWeek.reduce((s, r) => s + r.movingSec / 60, 0);
  const actualVertM = inWeek.reduce((s, r) => s + r.gainM, 0);
  // the week totals leave the race out, so add it back when comparing with what was actually run
  const race = week.workouts?.find((w) => w.role === 'RACE');
  const planned = (mode === 'trail' ? week.plannedMin : week.plannedKm) + (race ? (mode === 'trail' ? race.plannedMin : race.plannedKm) : 0);
  const actual = mode === 'trail' ? actualMin : actualKm;
  return {
    actualKm, actualMin, actualVertM, runs: inWeek.length,
    plannedKm: week.plannedKm, plannedMin: week.plannedMin, plannedVertM: week.plannedVertM,
    ratio: planned > 0 ? actual / planned : null,
    complete: end < today,
  };
}

/** Compare a matched run with its prescription. */
/**
 * How close a done workout came to the plan, by time on trail plans and by distance on road plans
 * (time when no distance is planned). Bands as in common training logs: within 20% on plan, 50–79% or
 * 121–150% a little off, beyond that well off; a past workout with no run is missed.
 * @returns {{ level:'green'|'yellow'|'orange'|'red'|null, ratio:number|null, basis:'time'|'distance'|null, label:string }}
 */
export function compliance(workout, run, today, mode) {
  const none = { level: null, ratio: null, basis: null, label: '' };
  if (!workout || workout.role === 'S') return none;
  if (!run) return workout.date < today && workout.role !== 'RACE' ? { level: 'red', ratio: 0, basis: null, label: 'missed' } : none;
  const byKm = mode !== 'trail' && workout.plannedKm > 0;
  const planned = byKm ? workout.plannedKm : workout.plannedMin;
  if (!(planned > 0)) return none;
  const ratio = (byKm ? run.distanceKm : run.movingSec / 60) / planned;
  const basis = byKm ? 'distance' : 'time';
  const pct = Math.round(ratio * 100);
  if (ratio >= 0.8 && ratio <= 1.2) return { level: 'green', ratio, basis, label: `on plan (${pct}% of planned ${basis})` };
  if (ratio >= 0.5 && ratio <= 1.5) return { level: 'yellow', ratio, basis, label: `${ratio < 1 ? 'a little short' : 'a little long'} (${pct}% of planned ${basis})` };
  return { level: 'orange', ratio, basis, label: `${ratio < 1 ? 'well short' : 'well over'} (${pct}% of planned ${basis})` };
}

export function compareRun(workout, run) {
  return {
    minDiff: Math.round(run.movingSec / 60 - workout.plannedMin),
    kmDiff: workout.plannedKm != null ? Math.round((run.distanceKm - workout.plannedKm) * 10) / 10 : null,
    vertDiff: workout.plannedVertM ? Math.round(run.gainM - workout.plannedVertM) : null,
    avgHr: run.avgHr ? Math.round(run.avgHr) : null,
  };
}

/** Advice from completed weeks: low compliance and missed weeks (spec section 10). */
/**
 * Advice from how the finished weeks went. Each piece says what "Regenerate from next Monday" would
 * actually start from, using the same baseline the regeneration uses (your last four full weeks).
 */
export function planAdvice(plan, runs, today) {
  const out = [];
  if (!plan) return out;
  const trail = plan.mode === 'trail';
  const done = plan.weeks.filter((w) => addDays(w.start, 6) < today && w.kind !== 'taper' && !w.locked);
  const prog = done.map((w) => ({ w, p: weekProgress(w, runs, today, plan.mode) }));
  if (!prog.length) return out;

  // what regeneration would start from, against the last loading week that was planned
  const h = analyzeHistory(runs, { planStart: nextMonday(today), asOf: today, mode: plan.mode });
  const lastLoad = [...plan.weeks].filter((w) => w.start <= today && w.kind === 'load').pop() ?? prog.at(-1).w;
  const loadTarget = trail ? lastLoad.targetHours : lastLoad.targetKm;
  const base = trail ? h.baselineWeeklyHours ?? 0 : h.baselineWeeklyKm ?? 0;
  const pct = loadTarget > 0 ? Math.round((100 * base) / loadTarget) : null;
  const fmt = (v) => (trail ? `${Math.round(v * 4) / 4} h` : `${Math.round(v)} km`);
  const restart = pct != null
    ? `Regenerating from next Monday would restart at about ${fmt(base)} a week, ${pct}% of your last loading week (${fmt(loadTarget)})${h.returnFromBreak ? ', reduced because of the break' : ''}, and build up from there.`
    : 'Regenerating from next Monday rebuilds the plan from what you really run now.';

  let missed = 0;
  for (let i = prog.length - 1; i >= 0; i--) { if (prog[i].p.runs === 0) missed++; else break; }
  if (missed >= 1) {
    out.push({ code: 'missed', level: 'warn', restartPct: pct, text: `You missed ${missed === 1 ? 'last week' : `${missed} weeks in a row`}. ${restart}`, action: 'regen' });
    return out;
  }
  const last2 = prog.slice(-2);
  if (last2.length === 2 && last2.every((x) => x.p.ratio != null && x.p.ratio < 0.7)) {
    out.push({ code: 'low', level: 'warn', restartPct: pct, text: `You completed under 70% of the planned ${trail ? 'time' : 'distance'} two weeks in a row. ${restart}`, action: 'regen' });
    return out;
  }
  // well above plan: the plan never speeds up by itself, so say so
  const last3 = prog.slice(-3);
  if (last3.length === 3 && last3.every((x) => x.p.ratio != null && x.p.ratio >= 1.2)) {
    const avg = Math.round((100 * last3.reduce((s, x) => s + x.p.ratio, 0)) / 3);
    const raceSoon = diffDays(today, plan.raceDate) < 28;
    out.push({
      code: 'high', level: 'info', restartPct: pct,
      text: `You ran about ${avg}% of the planned ${trail ? 'time' : 'distance'} for three weeks. The plan does not speed up on its own, to protect you from doing too much too soon. ${raceSoon ? 'With the race this close, keep to the plan and let the taper work.' : `If it feels easy and you are recovering well, regenerating from next Monday would start at about ${fmt(base)} a week instead of the planned ${fmt(loadTarget)}. Otherwise keep to the plan; extra easy running is fine, extra hard running is not.`}`,
      action: raceSoon ? null : 'regen',
    });
  }
  return out;
}

/**
 * Regenerate from the next Monday. Past weeks stay locked; the new weeks continue the numbering.
 * @returns {{status, messages, plan}} same shape as generatePlan
 */
export function regenerateFrom(oldPlan, settings, history, { today, now = null, runs = [] } = {}) {
  const newStart = nextMonday(today);
  const keep = oldPlan.weeks.filter((w) => w.start < newStart).map((w) => ({ ...w, locked: true }));
  const s = { ...settings, schedule: { ...settings.schedule, startDate: newStart } };
  // a plan that is already under way is never refused for a low baseline; it gets a warning instead
  // carry the periodisation over: each remaining week keeps its phase, and the session ladders continue
  const future = oldPlan.weeks.filter((w) => w.start >= newStart);
  const phaseIdx = { base: 0, build: 0, peak: 0, taper: 0 };
  const ptr = {};
  for (const w of keep) {
    phaseIdx[w.phase] = (phaseIdx[w.phase] ?? 0) + 1;
    for (const x of w.workouts) if (['THR', 'VO2', 'CLB', 'HIL', 'DWN', 'FAR', 'TMP', 'HIKE', 'MP'].includes(x.code)) ptr[x.code] = Math.min(8, (ptr[x.code] ?? 0) + 1);
  }
  const resume = future.length ? { phases: future.map((w) => w.phase), phaseIdx, ptr } : null;
  const r = generatePlan(s, history, { today, id: oldPlan.id, now, allowShort: true, overrideEntry: true, resume });
  if (!r.plan) return r;
  const offset = keep.length;
  const weeks = r.plan.weeks.map((w) => {
    const n = w.n + offset;
    const workouts = w.workouts.map((x) => ({ ...x, week: n, id: x.id === 'race' ? 'race' : x.id.replace(/^w\d+/, `w${n}`) }));
    return { ...w, n, workouts };
  });
  // the log of changes carries over, and the regeneration itself can be undone
  const undo = [...(oldPlan.undo ?? []), { label: `Regenerate from ${newStart}`, weeks: oldPlan.weeks, edits: oldPlan.edits ?? [] }].slice(-10);
  // tune-up races and time away are about the calendar, not about how the plan was built: put them back
  // into the rebuilt weeks (the parts that fall before the new start are still in the kept weeks)
  const isAdjust = (e) => (e.change?.op === 'tuneUp' && e.change.date >= newStart) || (e.change?.op === 'away' && e.change.to >= newStart);
  const oldEdits = oldPlan.edits ?? [];
  let plan = { ...r.plan, startDate: keep.length ? oldPlan.startDate : r.plan.startDate, weeks: [...keep, ...weeks], regeneratedAt: now, edits: oldEdits.filter((e) => !isAdjust(e)), undo };
  const kept = [];
  const dropped = [];
  for (const e of oldEdits.filter(isAdjust)) {
    const change = e.change.op === 'away' && e.change.from < newStart ? { ...e.change, from: newStart } : e.change;
    const res = applyChange(plan, change, { today, source: 'manual', runs, at: e.at });
    if (res.ok) {
      plan = res.plan;
      const last = plan.edits[plan.edits.length - 1];
      plan.edits[plan.edits.length - 1] = { ...last, change: e.change, reason: e.reason ?? null };
      kept.push(res.summary);
    } else dropped.push(`${e.summary} (${res.error})`);
  }
  return { ...r, plan, kept, dropped };
}

/**
 * What a rebuild from `from` changes, for showing before it is applied: per-week planned volume that moves
 * by 15% or more, the busiest week, the longest long run, how much of the climbing target is placed, and
 * the down weeks. Returns plain sentences.
 */
export function rebuildImpact(oldPlan, newPlan, from) {
  if (!oldPlan || !newPlan) return [];
  const trail = newPlan.mode === 'trail';
  const fut = (p) => p.weeks.filter((w) => w.start >= from);
  const [a, b] = [fut(oldPlan), fut(newPlan)];
  if (!b.length) return [];
  const vol = (w) => (trail ? w.plannedMin / 60 : w.plannedKm ?? 0);
  const unit = trail ? 'h' : 'km';
  const f1 = (v) => Math.round(v * 10) / 10;
  const out = [];
  const byStart = new Map(a.map((w) => [w.start, w]));
  const moved = b.map((w) => ({ w, old: byStart.get(w.start) })).filter(({ w, old }) => old && Math.abs(vol(w) - vol(old)) >= Math.max(0.15 * vol(old), trail ? 0.25 : 3));
  if (moved.length) {
    const shown = moved.slice(0, 4).map(({ w, old }) => `week ${w.n} ${f1(vol(old))} → ${f1(vol(w))} ${unit}`);
    out.push(`Planned volume changes by 15% or more in ${moved.length} of ${b.length} weeks: ${shown.join(', ')}${moved.length > 4 ? ' and more' : ''}.`);
  } else out.push('Weekly volume stays within 15% of the current plan.');
  const busiest = (ws) => ws.reduce((m, w) => (vol(w) > vol(m) ? w : m), ws[0]);
  const [pa, pb] = [busiest(a.length ? a : b), busiest(b)];
  out.push(`Busiest week: ${f1(vol(pb))} ${unit} in week ${pb.n} (now ${f1(vol(pa))} ${unit} in week ${pa.n}).`);
  const longest = (ws) => Math.max(0, ...ws.flatMap((w) => w.workouts).filter((x) => x.role === 'L').map((x) => x.plannedMin));
  const firstLong = (ws) => ws.find((w) => w.workouts.some((x) => x.role === 'L' && x.plannedMin === longest(ws)))?.n;
  if (longest(b)) out.push(`Longest long run: ${longest(b)} min in week ${firstLong(b)} (now ${longest(a)} min${a.length ? ` in week ${firstLong(a)}` : ''}).`);
  if (trail) {
    const placed = (ws) => { const t = ws.reduce((s, w) => s + (w.targetVertM ?? 0), 0); return t ? Math.round((100 * ws.reduce((s, w) => s + (w.plannedVertM ?? 0), 0)) / t) : null; };
    if (placed(b) != null) out.push(`Climbing placed: ${placed(b)}% of the weekly targets (now ${placed(a)}%).`);
  }
  const downs = (ws) => ws.filter((w) => w.kind === 'down').map((w) => w.n).join(', ');
  if (downs(a) !== downs(b)) out.push(`Down weeks move: ${downs(b) || 'none'} (now ${downs(a) || 'none'}).`);
  return out;
}
