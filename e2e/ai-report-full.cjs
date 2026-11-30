// Optional browser check: the AI report with every kind of plan change and run note in it.
// Plan made 28 Oct 2026; runs of 1–10 Nov imported on 12 Nov; then a moved session, notes, time away and a tune-up race.
const { chromium } = require('playwright');
const fs = require('fs');
const fx = require('./fixtures.cjs');
(async () => {
  const browser = await chromium.launch();
  const page = await (await browser.newContext({ viewport: { width: 1400, height: 1000 }, timezoneId: 'Asia/Bangkok', acceptDownloads: true })).newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.clock.install({ time: new Date('2026-10-28T08:00:00+07:00') });
  await page.goto('http://localhost:8080/index.html#settings');
  await page.waitForSelector('.tabs');
  await page.fill('[data-path="race.date"]', '2027-06-26'); await page.fill('[data-path="race.distanceKm"]', '25');
  await page.fill('[data-path="race.elevationGainM"]', '2300');
  await page.click('#page-settings [data-tab="thresholds"]'); await page.fill('[data-draft="lthr"]', '171'); await page.fill('[data-draft="pace"]', '6:26');
  await page.click('[data-action="add-threshold"]'); await page.click('[data-action="save"]'); await page.waitForTimeout(300);
  await page.click('[data-page="history"]');
  await page.setInputFiles('#hist-files', [fx.tcx('2026-10-26'), fx.tcx('2026-10-28')]);
  await page.waitForFunction(() => document.querySelectorAll('.results li').length >= 2, null, { timeout: 60000 }); await page.waitForTimeout(400);
  await page.click('[data-page="plan"]'); await page.click('[data-act="generate"]'); await page.waitForTimeout(1500);
  if (await page.locator('[data-act="generate-override"]').count()) { await page.click('[data-act="generate-override"]'); await page.waitForTimeout(1500); }
  await page.clock.setFixedTime(new Date('2026-11-12T08:00:00+07:00')); await page.reload(); await page.waitForSelector('[data-page="history"]');
  await page.click('[data-page="history"]');
  await page.setInputFiles('#hist-files', [fx.tcx('2026-11-01'), fx.tcx('2026-11-04'), fx.tcx('2026-11-08'), fx.tm('2026-11-10')]);
  await page.waitForFunction(() => document.querySelectorAll('.results li').length >= 4, null, { timeout: 60000 }); await page.waitForTimeout(500);
  const row = (d) => page.locator('#page-history tr', { hasText: d }).first();
  // moved session
  await row('4 Nov 2026').locator('[data-align-run]').click(); await page.waitForTimeout(500);
  // notes
  await row('8 Nov 2026').locator('[data-notes]').click();
  await page.selectOption('form.run-notes [data-notes-field="rpe"]', '7');
  await page.check('form.run-notes input[data-notes-field="feel"][value="2"]');
  await page.fill('form.run-notes [data-notes-field="note"]', 'Hot and humid, legs heavy on the climbs');
  await page.click('form.run-notes button[type="submit"]'); await page.waitForTimeout(400);
  // time away and a tune-up race
  await page.click('[data-page="plan"]'); await page.waitForTimeout(400);
  await page.locator('details[data-adjust] > summary').click();
  await page.fill('[data-adj="from"]', '2026-11-23'); await page.fill('[data-adj="to"]', '2026-11-25');
  await page.click('[data-act="away"]'); await page.waitForTimeout(500);
  await page.fill('[data-adj="date"]', '2026-12-12'); await page.fill('[data-adj="km"]', '12'); await page.fill('[data-adj="gain"]', '600'); await page.fill('[data-adj="name"]', 'Club trail');
  await page.click('[data-act="tune-up"]'); await page.waitForTimeout(500);
  // report: whole plan
  await page.selectOption('[data-ai-range]', 'all');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('[data-act="ai-download"]')]);
  fs.mkdirSync('/tmp/e2e', { recursive: true });
  await dl.saveAs('/tmp/e2e/ai-report-full.md');
  const md = fs.readFileSync('/tmp/e2e/ai-report-full.md', 'utf8');
  const sec = (h) => { const i = md.indexOf(`## ${h}`); if (i < 0) return ''; const j = md.indexOf('\n## ', i + 3); return md.slice(i, j < 0 ? undefined : j); };
  const out = {};
  out.chars = md.length;
  out.sections = (md.match(/^## .*/gm) || []);
  out.weeks = (md.match(/^### Week/gm) || []).length;
  const weeks = sec('Weeks');
  out.movedOnWed = /Wed 2026-11-04 · Flat fartlek[^\n]*\[w1-Wed\] \(edited\)/.test(weeks);
  out.wedDone = /\[w1-Wed\][\s\S]{0,600}?Done: /.test(weeks);
  out.notesLine = /How it felt \(my notes\) — effort 7\/10 \(very hard\), felt weak: Hot and humid/.test(md);
  out.notesOnce = (md.match(/Hot and humid/g) || []).length;
  out.tuneUp = /Tune-up race: Club trail, 12 km, 600 m/.test(weeks);
  out.awayNote = /Eased: time away/.test(weeks) || /Time away/.test(sec('Changes made to the plan'));
  const changes = sec('Changes made to the plan');
  out.changes = changes.split('\n').filter((l) => l.startsWith('- '));
  out.missed = /missed/i.test(weeks);
  out.isoDatesOnly = !/\b\d{1,2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) 20\d\d\b/.test(md);
  out.undefinedText = (md.match(/undefined|NaN|\[object Object\]/g) || []).length;
  out.changeBlockFormat = /```plan-changes/.test(md);
  out.tuneUpWording = /A tune-up race, not a training session: 12 km with 600 m of climbing, expected about 1 h 50 min/.test(weeks);
  out.easedNotes = (weeks.match(/  - Note: Eased around the tune-up race/g) || []).length;
  out.returnNote = /  - Note: Eased: return after 23 Nov to 25 Nov/.test(weeks) || !/Easy run[^\n]*\[w4-/.test(weeks);
  out.verdict = (weeks.match(/Versus plan: [^\n]*; (on plan|a little short|a little long|well short|well over) \(\d+% of planned time\)/g) || []).length;
  out.readiness = (sec('Plan overview').match(/- Race readiness \(\d+ weeks to race\)[^\n]*Overall: [a-z ]+\./) || [''])[0];
  console.log(JSON.stringify(out, null, 1), errors);
  await browser.close();
  const ok = out.weeks > 20 && out.movedOnWed && out.wedDone && out.notesLine && out.notesOnce === 1 && out.tuneUp && out.awayNote
    && out.changes.length >= 3 && out.tuneUpWording && out.easedNotes >= 1 && out.verdict >= 3 && /longest run .* min of .* planned/.test(out.readiness) && out.undefinedText === 0 && out.changeBlockFormat && !errors.length;
  console.log(ok ? 'PASS' : 'FAIL'); process.exit(ok ? 0 : 1);
})();
