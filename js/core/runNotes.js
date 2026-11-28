// How a run felt: effort (RPE 0 to 10, modified Borg), a feeling on five steps and a short comment.
// Stored on the run record as { rpe, feel, note }; all optional.

export const RPE_LABELS = ['Rest', 'Very easy', 'Easy', 'Moderate', 'Somewhat hard', 'Hard', 'Hard', 'Very hard', 'Very hard', 'Extremely hard', 'Maximal'];
export const FEEL_LABELS = { 1: 'Very weak', 2: 'Weak', 3: 'Normal', 4: 'Good', 5: 'Strong' };
export const NOTE_MAX = 500;

/** Cleans input from a form; returns { value } or { error }. Empty fields become null. */
export function cleanNotes({ rpe, feel, note } = {}) {
  const r = rpe === '' || rpe == null ? null : Number(rpe);
  if (r != null && (!Number.isInteger(r) || r < 0 || r > 10)) return { error: 'Effort is a whole number from 0 to 10.' };
  const f = feel === '' || feel == null ? null : Number(feel);
  if (f != null && !FEEL_LABELS[f]) return { error: 'Choose a feeling from Very weak to Strong.' };
  const n = String(note ?? '').replace(/\s+$/g, '').replace(/^\s+/, '');
  if (n.length > NOTE_MAX) return { error: `Keep the comment under ${NOTE_MAX} characters.` };
  return { value: { rpe: r, feel: f, note: n || null } };
}

export const hasNotes = (run) => run?.rpe != null || run?.feel != null || Boolean(run?.note);

/** Short text such as "effort 7/10 (very hard), felt good: legs heavy on the climbs". */
export function notesText(run) {
  if (!hasNotes(run)) return '';
  const parts = [];
  if (run.rpe != null) parts.push(`effort ${run.rpe}/10 (${RPE_LABELS[run.rpe].toLowerCase()})`);
  if (run.feel != null) parts.push(`felt ${FEEL_LABELS[run.feel].toLowerCase()}`);
  return `${parts.join(', ')}${run.note ? `${parts.length ? ': ' : ''}${run.note}` : ''}`;
}

/** Compact label for tables, e.g. "7/10 · good". */
export function notesBadge(run) {
  const parts = [];
  if (run?.rpe != null) parts.push(`${run.rpe}/10`);
  if (run?.feel != null) parts.push(FEEL_LABELS[run.feel].toLowerCase());
  if (run?.note && !parts.length) parts.push('note');
  else if (run?.note) parts.push('…');
  return parts.join(' · ');
}
