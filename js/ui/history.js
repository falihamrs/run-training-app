// History screen: upload TCX/GPX files, review runs, see the summary and threshold suggestions.
import { parseActivityFile } from '../core/tcx.js';
import { analyzeActivity } from '../core/analyze.js';
import { analyzeHistory, weeklyTrend } from '../core/history.js';
import { formatDuration, formatPace, parsePace } from '../core/units.js';
import { prescribedSnapshot } from '../core/targets.js';
import { runsByWorkout, suggestMatch } from '../core/tracking.js';
import { activityTzOffsetMin, addDays, diffDays } from '../core/dates.js';
import { MAX_INCLINE_PCT, MAX_SPLIT_GAIN_M, clearManualClimbPatch, convertValues, defaultBasis, lapSplits, manualClimbPatch, splitGains, splitsFor, validateSplitValues } from '../core/splits.js';
import { esc, fmtDate } from './util.js';
import { notesBadge, notesText } from '../core/runNotes.js';
import { notesFormHtml, readNotesForm } from './runNotesForm.js';

const fmtKm = (v) => (v == null ? '–' : v.toFixed(1));
const CONF = { high: 'High', medium: 'Medium', low: 'Low' };

export function mountHistory(el, { storage, getSettings, today, tzOffsetMin = null, onUseThreshold, getPlan = () => null, getContext = () => null, onMatchChange = () => {}, onAlign = null }) {
  const state = { runs: [], selfReport: null, results: [], busy: false, acceptOther: false, error: null, climb: null, notesFor: null, notesError: null, alignMsg: null };

  async function reload() {
    if (!storage) return;
    state.runs = await storage.listRuns();
    state.selfReport = await storage.loadSelfReport();
    if (state.climb) {
      const r = state.runs.find((x) => x.id === state.climb.id);
      if (r) state.climb.run = r; else state.climb = null; // the run being edited was deleted
    }
  }

  function matchOptions(r) {
    const plan = getPlan();
    if (!plan) return '';
    const used = new Map([...runsByWorkout(state.runs)].map(([k, v]) => [k, v.id]));
    // the run's plan week, plus 3 days either side (a session moved on the watch can land in the next week)
    const runWeek = plan.weeks.find((w) => r.date >= w.start && r.date <= addDays(w.start, 6));
    const opts = plan.weeks.flatMap((w) => w.workouts).filter((w) => w.role !== 'S' && (runWeek?.workouts.includes(w) || Math.abs(diffDays(w.date, r.date)) <= 3))
      .map((w) => `<option value="${esc(w.id)}" ${r.matchedWorkoutId === w.id ? 'selected' : ''}>${esc(w.date.slice(5))} ${esc(w.code)}${used.has(w.id) && used.get(w.id) !== r.id ? ' (taken)' : ''}</option>`).join('');
    const w = r.matchedWorkoutId ? plan.weeks.flatMap((x) => x.workouts).find((x) => x.id === r.matchedWorkoutId) : null;
    const offer = w && w.date !== r.date && onAlign ? `<br><span class="small muted">planned ${esc(fmtDate(w.date, 'day'))}</span> <button type="button" class="link small" data-align-run="${r.id}">move it to ${esc(fmtDate(r.date, 'day'))} in the plan</button>` : '';
    const msg = state.alignMsg?.runId === r.id ? `<br><span class="small ${state.alignMsg.kind === 'error' ? 'bad-text' : state.alignMsg.kind === 'warn' ? '' : 'ok'}" role="status">${esc(state.alignMsg.text)}</span>` : '';
    return `<select data-match="${r.id}" aria-label="Planned workout"><option value="">not matched</option>${opts}</select>${offer}${msg}`;
  }

  function summary(opts = {}) {
    const s = getSettings();
    const lthr = [...(s.thresholds || [])].sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom)).find((t) => t.lthr)?.lthr ?? null;
    return analyzeHistory(state.runs, { planStart: opts.planStart ?? s.schedule.startDate, asOf: today, lthr, selfReport: state.selfReport, mode: s.race.mode, tzOffsetMin: tzOffsetMin ?? -new Date().getTimezoneOffset() });
  }

  // One line for the whole import. Files that are not runs (walks, hikes, "Other") are skipped on purpose,
  // so they are grey with an "Add anyway" button; only real problems are red.
  function resultsHtml() {
    const rs = state.results;
    if (!rs.length) return '';
    const sum = (k) => rs.reduce((n, r) => n + (r[k] ?? 0), 0);
    const added = sum('added');
    const dup = sum('dup');
    const matched = sum('matched');
    const skipFiles = rs.filter((r) => r.kind === 'skip');
    const bad = rs.filter((r) => r.kind === 'bad');
    const sports = [...new Set(skipFiles.flatMap((r) => r.notRun))];
    const parts = [`<strong>${added} run${added === 1 ? '' : 's'} added</strong>${matched ? ` (${matched} matched to the plan)` : ''}`];
    if (dup) parts.push(`${dup} already in your history`);
    if (skipFiles.length) parts.push(`${skipFiles.length} file${skipFiles.length === 1 ? '' : 's'} skipped: not a run (${esc(sports.join(', '))})`);
    const unusable = rs.filter((r) => r.kind === 'unusable');
    if (unusable.length) parts.push(`${unusable.length} file${unusable.length === 1 ? '' : 's'} not usable (${esc([...new Set(unusable.flatMap((r) => r.rejected))].join(', '))})`);
    if (bad.length) parts.push(`<span class="bad-text">${bad.length} could not be read</span>`);
    const li = (r) => {
      const i = rs.indexOf(r);
      const again = r.kind === 'skip' && r.file && !state.busy ? ` <button type="button" class="link" data-skip-add="${i}" title="Count this activity as a run">Add anyway</button>` : '';
      return `<li class="${r.kind}">${esc(r.name)}: ${esc(r.message)}${again}</li>`;
    };
    const rest = rs.filter((r) => r.kind !== 'bad');
    const addAll = skipFiles.some((r) => r.file) && !state.busy ? ' <button type="button" class="link" data-skip-all>Add them anyway</button> <span class="muted small">Walks and hikes added this way count as runs.</span>' : '';
    return `<p class="import-summary" role="status">${parts.join(' · ')}.${addAll}</p>
      ${bad.length ? `<ul class="results">${bad.map(li).join('')}</ul>` : ''}
      ${rest.length ? `<details class="results-detail" ${rest.length <= 3 ? 'open' : ''}><summary class="small muted">Details for ${rest.length} file${rest.length === 1 ? '' : 's'}</summary><ul class="results">${rest.map(li).join('')}</ul></details>` : ''}`;
  }

  function uploadCard() {
    return `<section class="card"><h2>Add activities</h2>
      <p class="muted">Choose one or many .tcx or .gpx files exported from Strava or Coros. Files are read in your browser and never uploaded anywhere.</p>
      <p><input type="file" id="hist-files" multiple accept=".tcx,.gpx,.xml" ${state.busy || !storage ? 'disabled' : ''}></p>
      <label class="inline"><input type="checkbox" data-opt="acceptOther" ${state.acceptOther ? 'checked' : ''}> Also accept activities labelled Other or with no sport (trail runs are sometimes exported that way)</label>
      ${state.busy ? '<p class="muted">Reading files…</p>' : ''}
      ${resultsHtml()}
    </section>`;
  }

  function selfReportCard() {
    const r = state.selfReport || {};
    return `<section class="card"><h2>No files? Tell me what you run now</h2>
      <p class="muted">Used only when there are no uploaded runs. The plan starts at 80 % of what you enter.</p>
      <div class="grid">
        <label class="field"><span class="lbl">Weekly distance (km)</span><input type="number" min="0" step="1" data-sr="weeklyKm" value="${esc(r.weeklyKm ?? '')}"></label>
        <label class="field"><span class="lbl">Runs per week</span><input type="number" min="0" max="7" data-sr="runsPerWeek" value="${esc(r.runsPerWeek ?? '')}"></label>
        <label class="field"><span class="lbl">Longest recent run (km)</span><input type="number" min="0" step="0.5" data-sr="longestRunKm" value="${esc(r.longestRunKm ?? '')}"></label>
        <label class="field"><span class="lbl">Easy pace (m:ss per km)</span><input type="text" placeholder="6:30" data-sr="easyPace" value="${esc(r.easyPaceSecPerKm != null ? formatPace(r.easyPaceSecPerKm) : '')}"></label>
      </div></section>`;
  }

  /** Weekly trend bars for the last 16 weeks: time and climbing for trail, distance for road. The current week is paler. */
  function trendsCard() {
    if (!state.runs.length) return '';
    const trail = getSettings().race.mode === 'trail';
    const rows = weeklyTrend(state.runs, today, 16);
    const W = 760, L = 44, R = 8, T = 12, H = 110, B = 24;
    const bw = (W - L - R) / rows.length;
    const chart = (key, unit, fmt) => {
      const max = Math.max(...rows.map((r) => r[key]));
      const step = max > 2000 ? 1000 : max > 400 ? 200 : max > 100 ? 50 : max > 40 ? 20 : max > 10 ? 5 : max > 4 ? 2 : 1;
      const top = Math.max(step, Math.ceil(max / step) * step);
      const y = (v) => T + H - (v / top) * H;
      const grid = [0, 0.5, 1].map((f) => `<line x1="${L}" x2="${W - R}" y1="${y(top * f)}" y2="${y(top * f)}" class="ov-grid"/><text x="${L - 6}" y="${y(top * f) + 4}" text-anchor="end" class="ov-txt">${Math.round(top * f * 10) / 10}</text>`).join('');
      const bars = rows.map((r, i) => {
        const x = L + i * bw;
        const tip = `Week of ${fmtDate(r.start, 'day')}${r.current ? ' (this week so far)' : ''}: ${fmt(r[key])}, ${r.runs} run${r.runs === 1 ? '' : 's'}`;
        return `<g class="tr-week" tabindex="0" role="img" aria-label="${esc(tip)}"><title>${esc(tip)}</title>
          <rect x="${x}" y="${T}" width="${bw}" height="${H}" fill="transparent"/>
          ${r[key] > 0 ? `<rect x="${x + 1}" y="${y(r[key])}" width="${Math.max(1, bw - 2)}" height="${T + H - y(r[key])}" class="${r.current ? 'ov-plan' : 'ov-done'}" rx="2"/>` : ''}</g>`;
      }).join('');
      const ticks = rows.map((r, i) => (i % 4 === 0 || i === rows.length - 1 ? `<text x="${L + i * bw + bw / 2}" y="${T + H + 16}" text-anchor="middle" class="ov-txt">${esc(fmtDate(r.start, 'short'))}</text>` : '')).join('');
      return `<svg viewBox="0 0 ${W} ${T + H + B}" class="overview-svg" role="group" aria-label="${esc(unit)} per week, last 16 weeks">${grid}${bars}${ticks}</svg>`;
    };
    const h = (v) => `${Math.round(v * 10) / 10} h`;
    const m = (v) => `${Math.round(v)} m`;
    const k = (v) => `${Math.round(v * 10) / 10} km`;
    const full = rows.filter((r) => !r.current);
    const avg = (arr, key) => (arr.length ? arr.reduce((s, r) => s + r[key], 0) / arr.length : 0);
    const key = trail ? 'hours' : 'km';
    const [recent, earlier] = [avg(full.slice(-4), key), avg(full.slice(-8, -4), key)];
    const f = trail ? h : k;
    const change = earlier > 0 ? `Last 4 full weeks average ${f(recent)} a week, ${recent >= earlier ? 'up' : 'down'} from ${f(earlier)} in the 4 weeks before.` : `Last 4 full weeks average ${f(recent)} a week.`;
    const charts = trail
      ? `<p class="small muted">Hours per week</p>${chart('hours', 'Hours', h)}<p class="small muted">Climbing per week (m)</p>${chart('vertM', 'Climbing', m)}`
      : `<p class="small muted">Kilometres per week</p>${chart('km', 'Kilometres', k)}`;
    const table = `<details class="ov-table"><summary class="small">Show as table</summary><table><thead><tr><th>Week of</th><th>Runs</th><th>km</th><th>Hours</th><th>Climb m</th><th>Longest km</th></tr></thead><tbody>${rows.map((r) => `<tr><td>${esc(fmtDate(r.start, 'day'))}${r.current ? ' (so far)' : ''}</td><td>${r.runs}</td><td>${r.km.toFixed(1)}</td><td>${r.hours.toFixed(1)}</td><td>${Math.round(r.vertM)}</td><td>${r.longestKm.toFixed(1)}</td></tr>`).join('')}</tbody></table></details>`;
    return `<section class="card trends"><h2>Trends <span class="muted small">last 16 weeks</span></h2>
      <p class="small">${change} <span class="ov-key done"></span> Full week <span class="ov-key plan"></span> This week so far</p>${charts}${table}</section>`;
  }

  function summaryCard(h) {
    if (!h.runCount && h.source !== 'self-report') {
      return `<section class="card"><h2>Summary</h2><p class="muted">${esc(h.notes[0] || 'No runs yet.')}</p></section>`;
    }
    const trail = getSettings().race.mode === 'trail';
    const stat = (label, value) => `<div class="stat"><div class="lbl">${label}</div><div>${value}</div></div>`;
    const weekRows = h.weekly.map((w) => `<tr><td>${esc(fmtDate(w.start, 'day'))}</td><td>${w.runs}</td><td>${w.km.toFixed(1)}</td><td>${w.hours.toFixed(1)}</td><td>${Math.round(w.vertM)}</td></tr>`).join('');
    return `<section class="card"><h2>Summary${h.source === 'self-report' ? ' (from your own numbers)' : ''}</h2>
      <div class="stats">
        ${stat('Weekly distance', `${fmtKm(h.baselineWeeklyKm)} km`)}
        ${h.source === 'files' ? stat('Weekly time', `${h.baselineWeeklyHours.toFixed(1)} h`) : ''}
        ${h.source === 'files' ? stat('Weekly climbing', `${Math.round(h.baselineWeeklyVertM)} m`) : ''}
        ${stat('Runs per week', h.runsPerWeek || '–')}
        ${stat('Longest run', h.longestRunKm ? `${fmtKm(h.longestRunKm)} km` : '–')}
        ${stat('Easy pace', h.easyPaceSecPerKm ? `${formatPace(h.easyPaceSecPerKm)} /km` : '–')}
        ${trail && h.trailPaceMinPerKmEffort ? stat('Trail pace', `${h.trailPaceMinPerKmEffort.toFixed(1)} min per effort-km`) : ''}
        ${trail && h.climbSpeedAtZ2 ? stat('Climb speed easy', `${Math.round(h.climbSpeedAtZ2)} m/h`) : ''}
        ${trail && h.climbSpeedAtZ4 ? stat('Climb speed hard', `${Math.round(h.climbSpeedAtZ4)} m/h`) : ''}
      </div>
      ${h.returnFromBreak ? '<p class="notice warn">A break was detected, so the baseline is lower than your best weeks.</p>' : ''}
      ${h.notes.filter((n) => !n.startsWith('Break')).map((n) => `<p class="muted">${esc(n)}</p>`).join('')}
      ${h.weekly.length ? `<details><summary>Weekly table (${h.windowWeeks} full weeks, Monday to Sunday)</summary>
        <table class="list"><thead><tr><th>Week of</th><th>Runs</th><th>km</th><th>Hours</th><th>Climb m</th></tr></thead><tbody>${weekRows}</tbody></table></details>` : ''}
    </section>`;
  }

  function suggestionCard(h) {
    if (h.source !== 'files') return '';
    const l = h.suggestions.lthr;
    const p = h.suggestions.thresholdPaceSecPerKm;
    const line = (label, val, s) => `<tr><td>${label}</td><td>${val}</td><td><span class="tag ${s.confidence === 'low' ? 'coros' : ''}">${CONF[s.confidence]}</span></td></tr>`;
    return `<section class="card"><h2>Threshold suggestions</h2>
      <p class="muted">Estimated from your hardest sustained efforts. Treat them as a starting point: a proper 30-minute test gives better numbers.</p>
      <table class="list"><thead><tr><th></th><th>Estimate</th><th>Confidence</th></tr></thead><tbody>
        ${line('LTHR', l.value ? `${l.value} bpm` : 'not found', l)}
        ${line('Threshold pace', p.value ? `${formatPace(p.value)} /km` : 'not found', p)}
      </tbody></table>
      ${(l.value || p.value) ? '<p><button type="button" class="primary" data-act="use-threshold">Use as a new threshold entry</button></p>' : ''}
      ${(l.confidence === 'low' || p.confidence === 'low') ? '<p class="muted">Low confidence means no clear hard effort was found. Do a 30-minute all-out-but-even run and upload it.</p>' : ''}
    </section>`;
  }

  function runsCard() {
    if (!state.runs.length) return '';
    const rows = [...state.runs].reverse().map((r) => `<tr>
      <td>${esc(fmtDate(r.date))}</td><td>${r.distanceKm.toFixed(1)}</td><td>${formatDuration(r.movingSec)}</td>
      <td>${formatPace(r.avgPaceSecPerKm)}${r.indoor ? ' <span class="tag" title="No GPS in the file. Its pace is not used for threshold pace.">indoor</span>' : ''}</td><td>${r.avgHr ? Math.round(r.avgHr) : '–'}</td><td>${Math.round(r.gainM)}${r.manualClimb ? ' <span class="tag">typed</span>' : ''} <button type="button" class="link" data-climb="${r.id}" aria-label="Edit climbing for the run on ${esc(r.date)}">edit</button></td><td>${esc(r.terrain)}</td>${getPlan() ? `<td>${matchOptions(r)}</td>` : ''}
      <td class="felt">${notesBadge(r) ? `<span title="${esc(notesText(r))}">${esc(notesBadge(r))}</span> ` : ''}<button type="button" class="link" data-notes="${r.id}" aria-label="How the run on ${esc(fmtDate(r.date))} felt">${notesBadge(r) ? 'edit' : 'add'}</button></td>
      <td><label class="inline"><input type="checkbox" data-race="${r.id}" ${r.race ? 'checked' : ''}> race</label></td>
      <td><button type="button" class="link danger-link" data-del="${r.id}">Delete</button></td></tr>${state.notesFor === r.id ? `<tr class="notes-row"><td colspan="${getPlan() ? 12 : 11}">${notesFormHtml(r, { error: state.notesError })}</td></tr>` : ''}`).join('');
    return `<section class="card"><h2>Activities (${state.runs.length})</h2>
      <div class="scroll"><table class="list"><thead><tr><th>Date</th><th>km</th><th>Time</th><th>Pace</th><th>HR</th><th>Climb m</th><th>Terrain</th>${getPlan() ? '<th>Planned workout</th>' : ''}<th>How it felt</th><th></th><th></th></tr></thead><tbody>${rows}</tbody></table></div></section>`;
  }

  // Editor for typed climbing: one row per km split, as treadmill incline (%) or metres.
  function climbTotalText() {
    const c = state.climb;
    const total = splitGains(c.splits, c.values, c.unit).reduce((a, b) => a + b, 0);
    return `Total climbing: ${Math.round(total)} m (${Math.round(total / c.run.distanceKm)} m per km)`;
  }

  function climbCard() {
    const c = state.climb;
    if (!c) return '';
    const r = c.run;
    const pct = c.unit === 'pct';
    const device = r.manualClimb?.device?.gainM ?? r.gainM;
    const laps = c.basis === 'laps';
    const clock = (sec) => `${Math.floor(sec / 60)}:${String(Math.round(sec % 60)).padStart(2, '0')}`;
    const rows = c.splits.map((s, i) => `<tr>
      <td>${s.n}${laps ? ` <span class="muted small">${clock(s.lapSec ?? s.sec)} · ${Math.round(s.distM)} m</span>` : s.distM < 995 ? ` <span class="muted small">(${Math.round(s.distM)} m)</span>` : ''}</td>
      <td>${s.sec > 0 && s.distM > 0 ? formatPace((s.sec / s.distM) * 1000) : '–'}</td>
      <td>${s.avgHr ? Math.round(s.avgHr) : '–'}</td>
      <td><input type="number" inputmode="decimal" min="0" max="${pct ? MAX_INCLINE_PCT : MAX_SPLIT_GAIN_M}" step="${pct ? 0.5 : 1}" data-climb-val="${i}" value="${esc(String(c.values[i] ?? ''))}" aria-label="${pct ? 'Incline in percent' : 'Climbing in metres'} for km ${s.n}" style="width:6em"></td></tr>`).join('');
    return `<section class="card" id="climb-editor"><h2>Climbing for ${esc(fmtDate(r.date))} · ${r.distanceKm.toFixed(1)} km</h2>
      <p class="muted">For a treadmill run, type the incline you used in each ${laps ? 'lap' : 'kilometre'}.${c.hasLaps && laps ? ' The rows are the laps your watch recorded, so a workout with intervals shows each interval as its own row.' : ''} For an outdoor run with a wrong elevation reading, switch to metres. The watch file says ${Math.round(device)} m; what you type here replaces it.${c.hasStream ? '' : ' This run has no detailed data (it came from a backup), so the splits use its average pace.'}</p>
      <div class="grid">
        <label class="field"><span class="lbl">Enter as</span><select data-climb-unit><option value="pct" ${pct ? 'selected' : ''}>Incline (%)</option><option value="m" ${pct ? '' : 'selected'}>Metres climbed</option></select></label>
        ${c.hasLaps ? `<label class="field"><span class="lbl">Rows</span><select data-climb-basis><option value="laps" ${laps ? 'selected' : ''}>Watch laps (${c.lapCount})</option><option value="km" ${laps ? '' : 'selected'}>1 km splits</option></select></label>` : ''}
        <label class="field"><span class="lbl">Same value for every ${laps ? 'lap' : 'split'}</span><span class="row"><input type="number" inputmode="decimal" min="0" step="${pct ? 0.5 : 1}" data-climb-fill style="width:6em" aria-label="Value for every split"> <button type="button" data-climb-do="fill">Fill all</button></span></label>
      </div>
      <div class="scroll"><table class="list"><thead><tr><th>${laps ? 'Lap' : 'Km'}</th><th>Pace</th><th>HR</th><th>${pct ? 'Incline %' : 'Climb m'}</th></tr></thead><tbody>${rows}</tbody></table></div>
      <p><strong id="climb-total">${esc(climbTotalText())}</strong></p>
      ${c.error ? `<p class="notice error">${esc(c.error)}</p>` : ''}
      <p class="row"><button type="button" class="primary" data-climb-do="save">Save climbing</button> <button type="button" data-climb-do="cancel">Cancel</button>
      ${r.manualClimb ? '<button type="button" data-climb-do="reset">Back to the watch value</button>' : ''}</p>
    </section>`;
  }

  async function openClimb(id) {
    const run = state.runs.find((r) => r.id === id);
    if (!run) return;
    let stream = null;
    try { stream = await storage.getStream(id); } catch { stream = null; }
    const saved = run.manualClimb;
    const basis = saved ? saved.basis ?? 'km' : defaultBasis(run);
    const splits = splitsFor(run, stream, basis);
    const lapRows = lapSplits(run, stream);
    state.climb = {
      id, run, stream, splits, hasStream: Boolean(stream?.t?.length > 1), error: null,
      basis: splits === lapRows ? 'laps' : basis === 'laps' && lapRows ? 'laps' : 'km', hasLaps: Boolean(lapRows), lapCount: lapRows?.length ?? 0,
      unit: saved?.unit ?? 'pct',
      values: splits.map((_, i) => (saved?.values?.[i] ? saved.values[i] : '')),
    };
    render();
    el.querySelector('#climb-editor')?.scrollIntoView({ block: 'nearest' });
  }

  function render() {
    const h = summary();
    el.innerHTML = `${storage ? '' : '<p class="notice error">Storage is not available, so uploaded runs cannot be kept.</p>'}
      ${state.error ? `<p class="notice error">${esc(state.error)}</p>` : ''}
      ${uploadCard()}${summaryCard(h)}${trendsCard()}${suggestionCard(h)}${state.runs.length ? '' : selfReportCard()}${runsCard()}${climbCard()}`;
    el._summary = h;
  }

  async function importFiles(files, { acceptOther = state.acceptOther, replace = false } = {}) {
    state.busy = true;
    if (!replace) state.results = [];
    render();
    await reload();
    const taken = new Set(runsByWorkout(state.runs).keys());
    // a file imported again takes the place of its old line instead of being added at the end
    const record = (r) => {
      const i = replace ? state.results.findIndex((x) => x.name === r.name) : -1;
      if (i >= 0) state.results[i] = r; else state.results.push(r);
    };
    for (const file of files) {
      try {
        if (file.size > 30 * 1024 * 1024) throw new Error('This file is too large to be a run (over 30 MB).');
        const acts = parseActivityFile(await file.text(), file.name);
        let added = 0, skipped = 0, matched = 0, rejected = [];
        const notRun = [];
        for (const act of acts) {
          const sport = String(act.sport).toLowerCase();
          const isRun = /run|trail/.test(sport) || (acceptOther && (sport === 'other' || sport === 'unknown'));
          if (!isRun) { notRun.push(act.sport); continue; }
          act.sport = 'Running';
          // the offset in force when the run happened (daylight saving), or the run's own zone if recorded far away
          const lon = act.points?.find((pt) => pt.lon != null)?.lon ?? null;
          const tz = tzOffsetMin ?? activityTzOffsetMin(-new Date(act.startTime).getTimezoneOffset(), lon);
          const r = analyzeActivity(act, { tzOffsetMin: tz, fileName: file.name });
          if (!r.ok) { rejected.push(r.error); continue; }
          const res = await storage.addRun(r.run, r.stream);
          if (res.added) {
            added++;
            const plan = getPlan();
            const wid = plan ? suggestMatch(plan, r.run, taken) : null;
            if (wid) {
              const workout = plan.weeks.flatMap((w) => w.workouts).find((w) => w.id === wid);
              taken.add(wid);
              await storage.updateRun(res.id, { matchedWorkoutId: wid, prescribedSnapshot: prescribedSnapshot(workout, getContext()) });
              matched++;
            }
          } else skipped++;
        }
        const parts = [];
        if (added) parts.push(`${added} run${added > 1 ? 's' : ''} added`);
        if (matched) parts.push(`${matched} matched to the plan`);
        if (skipped) parts.push('already in your history');
        if (notRun.length) parts.push(`not a run (sport "${[...new Set(notRun)].join('", "')}")`);
        if (rejected.length) parts.push(`could not be used (${rejected.join(', ')})`);
        // ok: something was added; skip: not a run (can be added anyway); unusable: a run that is too short or has
        // no distance (grey, nothing to add); bad: the file could not be read at all
        const kind = added > 0 || skipped > 0 ? 'ok' : !acts.length ? 'bad' : rejected.length ? 'unusable' : notRun.length ? 'skip' : 'bad';
        record({ name: file.name, file, kind, added, dup: skipped, matched, notRun, rejected, message: parts.join('; ') || (acts.length ? 'nothing to add' : 'no activity found in this file. It may be cut off or have no track points; export it again.') });
      } catch (err) {
        record({ name: file.name, kind: 'bad', message: err.message });
      }
    }
    state.busy = false;
    await reload();
    render();
  }

  el.addEventListener('change', async (e) => {
    const t = e.target;
    if (t.dataset.match != null) state.alignMsg = null;
    if (t.closest?.('form.run-notes')) return;
    if (t.id === 'hist-files' && t.files?.length) return importFiles([...t.files]);
    if (t.dataset.opt === 'acceptOther') { state.acceptOther = t.checked; return; }
    if (t.dataset.match !== undefined) {
      const id = Number(t.dataset.match);
      const wid = t.value || null;
      const plan = getPlan();
      for (const other of state.runs) if (wid && other.matchedWorkoutId === wid && other.id !== id) await storage.updateRun(other.id, { matchedWorkoutId: null, prescribedSnapshot: null });
      const workout = wid ? plan.weeks.flatMap((w) => w.workouts).find((w) => w.id === wid) : null;
      await storage.updateRun(id, { matchedWorkoutId: wid, prescribedSnapshot: workout ? prescribedSnapshot(workout, getContext()) : null });
      await reload(); render(); onMatchChange();
      return;
    }
    if (t.dataset.climbUnit != null && state.climb) {
      // keep the same climbing when switching between percent and metres
      const c = state.climb;
      const gains = splitGains(c.splits, c.values, c.unit);
      c.unit = t.value === 'm' ? 'm' : 'pct';
      c.values = c.splits.map((s, i) => (gains[i] > 0 ? (c.unit === 'm' ? Math.round(gains[i]) : Math.round((gains[i] / s.distM) * 1000) / 10) : ''));
      c.error = null;
      return render();
    }
    if (t.dataset.climbBasis != null && state.climb) {
      // switching rows keeps the same climbing, spread over the new rows by distance
      const c = state.climb;
      const before = c.splits;
      c.basis = t.value === 'laps' ? 'laps' : 'km';
      c.splits = splitsFor(c.run, c.stream, c.basis);
      c.values = convertValues(before, c.values, c.unit, c.splits);
      c.error = null;
      return render();
    }
    if (t.dataset.climbVal != null || t.dataset.climbFill != null) return;
    if (t.dataset.race) { await storage.updateRun(Number(t.dataset.race), { race: t.checked }); await reload(); render(); return; }
    if (t.dataset.sr) {
      const sr = { ...(state.selfReport || {}) };
      if (t.dataset.sr === 'easyPace') {
        const v = parsePace(t.value);
        sr.easyPaceSecPerKm = v ?? null;
      } else sr[t.dataset.sr] = t.value === '' ? null : Number(t.value);
      state.selfReport = sr;
      await storage.saveSelfReport(sr);
      render();
    }
  });

  // typing in the climbing editor updates the total without redrawing, so the cursor stays put
  el.addEventListener('input', (e) => {
    const t = e.target;
    if (t.dataset.climbVal == null || !state.climb) return;
    state.climb.values[Number(t.dataset.climbVal)] = t.value;
    state.climb.error = null;
    const out = el.querySelector('#climb-total');
    if (out) out.textContent = climbTotalText();
  });

  el.addEventListener('submit', async (e) => {
    const form = e.target.closest?.('form.run-notes');
    if (!form) return;
    e.preventDefault();
    const r = readNotesForm(form);
    if (r.error) { state.notesError = r.error; return render(); }
    await storage.updateRun(r.id, r.value);
    state.notesFor = null; state.notesError = null;
    await reload(); render(); onMatchChange();
    el.querySelector(`[data-notes="${r.id}"]`)?.focus();
  });

  el.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-del],[data-act],[data-climb],[data-climb-do],[data-skip-add],[data-skip-all],[data-notes],[data-notes-cancel],[data-align-run]');
    if (!b) return;
    if (b.dataset.alignRun) {
      const id = Number(b.dataset.alignRun);
      const run = state.runs.find((x) => x.id === id);
      const res = await onAlign(run.matchedWorkoutId);
      state.alignMsg = { runId: id, kind: res.ok ? (res.warn ? 'warn' : 'ok') : 'error', text: res.text };
      await reload(); render(); onMatchChange();
      el.querySelector(`[data-match="${id}"]`)?.focus();
      return;
    }
    if (b.dataset.notes) { state.notesFor = Number(b.dataset.notes); state.notesError = null; render(); el.querySelector('form.run-notes select')?.focus(); return; }
    if (b.dataset.notesCancel != null) { const id = state.notesFor; state.notesFor = null; render(); el.querySelector(`[data-notes="${id}"]`)?.focus(); return; }
    if (b.dataset.skipAdd != null) { const r = state.results[Number(b.dataset.skipAdd)]; return r?.file ? importFiles([r.file], { acceptOther: true, replace: true }) : undefined; }
    if (b.dataset.skipAll != null) { const fs = state.results.filter((r) => r.kind === 'skip' && r.file).map((r) => r.file); return fs.length ? importFiles(fs, { acceptOther: true, replace: true }) : undefined; }
    if (b.dataset.climb) return openClimb(Number(b.dataset.climb));
    if (b.dataset.climbDo) {
      const c = state.climb;
      if (!c) return;
      const act = b.dataset.climbDo;
      if (act === 'cancel') { state.climb = null; return render(); }
      if (act === 'fill') {
        const v = el.querySelector('[data-climb-fill]')?.value ?? '';
        c.values = c.splits.map(() => v);
        c.error = validateSplitValues(c.values, c.unit);
        return render();
      }
      if (act === 'reset') {
        const patch = clearManualClimbPatch(c.run);
        if (patch) await storage.updateRun(c.id, patch);
      } else if (act === 'save') {
        c.error = validateSplitValues(c.values, c.unit);
        // an untouched editor must not wipe the climbing the watch measured
        if (!c.error && c.values.every((v) => v === '' || v == null)) c.error = 'Nothing typed yet. Type a value (0 counts), or press Cancel.';
        if (c.error) return render();
        await storage.updateRun(c.id, manualClimbPatch(c.run, c.stream, c.values, c.unit, c.basis));
      } else return;
      state.climb = null;
      await reload(); render(); onMatchChange();
      return;
    }
    if (b.dataset.del) {
      await storage.deleteRun(Number(b.dataset.del));
      await reload();
        render();
    } else if (b.dataset.act === 'use-threshold') {
      const h = el._summary;
      onUseThreshold?.({ lthr: h.suggestions.lthr.value, paceSecPerKm: h.suggestions.thresholdPaceSecPerKm.value });
    }
  });

  return { refresh: async () => { await reload(); render(); }, getSummary: async (opts) => { await reload(); return summary(opts); }, getRuns: () => state.runs };
}
