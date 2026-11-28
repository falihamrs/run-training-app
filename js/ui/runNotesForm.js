// The small "How did it feel?" form, used on the History and Plan pages.
import { FEEL_LABELS, NOTE_MAX, RPE_LABELS, cleanNotes } from '../core/runNotes.js';
import { esc, fmtDate } from './util.js';

export function notesFormHtml(run, { error = null } = {}) {
  const rpe = run.rpe ?? '';
  const feelOpts = Object.entries(FEEL_LABELS).map(([v, t]) => `<label class="inline"><input type="radio" name="feel-${run.id}" data-notes-field="feel" value="${v}" ${Number(run.feel) === Number(v) ? 'checked' : ''}> ${t}</label>`).join('');
  return `<form class="run-notes" data-notes-form="${run.id}" aria-label="How the run on ${esc(fmtDate(run.date))} felt">
    <div class="row">
      <label>Effort (0 to 10)
        <select data-notes-field="rpe"><option value="" ${rpe === '' ? 'selected' : ''}>–</option>${RPE_LABELS.map((t, i) => `<option value="${i}" ${rpe === i ? 'selected' : ''}>${i} · ${t}</option>`).join('')}</select>
      </label>
      <fieldset class="feel"><legend>How did you feel?</legend>${feelOpts}<label class="inline"><input type="radio" name="feel-${run.id}" data-notes-field="feel" value="" ${run.feel == null ? "checked" : ""}> Not set</label></fieldset>
    </div>
    <label class="note-label">Comment <span class="muted small">(what helped or got in the way: sleep, heat, legs, fuelling…)</span>
      <textarea data-notes-field="note" rows="2" maxlength="${NOTE_MAX}">${esc(run.note ?? '')}</textarea></label>
    ${error ? `<p class="notice error small" role="alert">${esc(error)}</p>` : ''}
    <p class="row"><button type="submit" class="primary">Save</button> <button type="button" data-notes-cancel>Cancel</button></p>
  </form>`;
}

/** Reads the form; returns { id, value } or { id, error }. */
export function readNotesForm(form) {
  const get = (f) => form.querySelector(`[data-notes-field="${f}"]${f === 'feel' ? ':checked' : ''}`)?.value ?? '';
  const r = cleanNotes({ rpe: get('rpe'), feel: get('feel'), note: get('note') });
  return { id: Number(form.dataset.notesForm), ...r };
}
