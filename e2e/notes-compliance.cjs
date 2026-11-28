// Optional browser check: how-it-felt notes (History and Plan) and done-vs-planned colours.
// The plan is made on 28 Oct 2026 so the sample runs of 1–10 Nov fall inside its first weeks.
const { chromium } = require('playwright');
const fx = require('./fixtures.cjs');
(async () => {
  const browser = await chromium.launch();
  const page = await (await browser.newContext({ viewport: { width: 1400, height: 1000 }, timezoneId: 'Asia/Bangkok' })).newPage();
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
  // two weeks later: import the runs of 1–10 Nov; they are matched to the plan
  await page.clock.setFixedTime(new Date('2026-11-12T08:00:00+07:00')); await page.reload(); await page.waitForSelector('[data-page="history"]');
  await page.click('[data-page="history"]');
  await page.setInputFiles('#hist-files', [fx.tcx('2026-11-01'), fx.tcx('2026-11-04'), fx.tcx('2026-11-08'), fx.tm('2026-11-10')]);
  await page.waitForFunction(() => document.querySelectorAll('.results li').length >= 4, null, { timeout: 60000 }); await page.waitForTimeout(500);
  const out = {};
  out.matched = await page.locator('select[data-match]').evaluateAll((s) => s.filter((x) => x.value).length);

  // History: add notes to the run of 8 Nov
  const row = page.locator('#page-history tr', { hasText: '8 Nov 2026' }).first();
  await row.locator('[data-notes]').click();
  await page.selectOption('form.run-notes [data-notes-field="rpe"]', '11').catch(() => {});
  await page.selectOption('form.run-notes [data-notes-field="rpe"]', '7');
  await page.check('form.run-notes input[data-notes-field="feel"][value="2"]');
  await page.fill('form.run-notes [data-notes-field="note"]', 'Hot and humid, legs heavy on the climbs');
  await page.locator('form.run-notes').screenshot({ path: '/tmp/shots/notes_form.png' });
  await page.click('form.run-notes button[type="submit"]'); await page.waitForTimeout(400);
  out.badge = ((await page.locator('#page-history tr', { hasText: '8 Nov 2026' }).first().locator('td.felt').textContent()) || '').replace(/\s+/g, ' ').trim();
  out.formGone = await page.locator('#page-history form.run-notes').count();

  // Plan: colours and the note on the matched workout
  await page.click('[data-page="plan"]'); await page.waitForTimeout(500);
  for (const n of [1, 2]) { const d = page.locator(`details[data-week="${n}"]`); if (!(await d.getAttribute('open'))) await d.locator('summary').click(); }
  out.cmpTags = await page.locator('#page-plan .plan-main .workout .cmp').allTextContents();
  out.dots = await page.locator('#page-plan .daystrip .cmp-dot').count();
  out.felt = await page.locator('#page-plan .workout p.felt').allTextContents();
  out.feltShown = out.felt.some((t) => /effort 7\/10 \(very hard\), felt weak: Hot and humid/.test(t));
  // add a note from the Plan page to another done workout
  const add = page.locator('#page-plan .workout [data-notes]', { hasText: 'How did it feel?' }).first();
  out.canAdd = await add.count();
  await add.click();
  await page.fill('#page-plan form.run-notes [data-notes-field="note"]', 'Easy, felt fresh');
  await page.check('#page-plan form.run-notes input[data-notes-field="feel"][value="5"]');
  await page.click('#page-plan form.run-notes button[type="submit"]'); await page.waitForTimeout(400);
  out.feltAfter = (await page.locator('#page-plan .workout p.felt').allTextContents()).filter((t) => /fresh/.test(t)).length;
  await page.locator('details[data-week="1"]').screenshot({ path: '/tmp/shots/compliance_week.png' });
  // refusal path: an over-long note
  await page.locator('#page-plan .workout [data-notes]').first().click();
  await page.fill('#page-plan form.run-notes [data-notes-field="note"]', 'x'.repeat(600));
  out.maxlength = await page.locator('#page-plan form.run-notes [data-notes-field="note"]').evaluate((t) => t.value.length);
  await page.click('#page-plan form.run-notes [data-notes-cancel]');
  // persists after reload, and the AI report includes it
  await page.reload(); await page.waitForTimeout(800);
  await page.click('[data-page="history"]');
  out.badgeReload = ((await page.locator('#page-history tr', { hasText: '8 Nov 2026' }).first().locator('td.felt').textContent()) || '').replace(/\s+/g, ' ').trim();
  console.log(JSON.stringify(out, null, 1), errors);
  await browser.close();
  const ok = out.matched >= 2 && /7\/10 · weak · …/.test(out.badge) && out.formGone === 0 && out.cmpTags.length >= 2
    && out.cmpTags.some((t) => /missed|on plan|a little off|well off/.test(t)) && out.dots >= 2 && out.feltShown && out.canAdd === 1 && out.feltAfter === 1
    && out.maxlength === 500 && /7\/10/.test(out.badgeReload) && !errors.length;
  console.log(ok ? 'PASS' : 'FAIL'); process.exit(ok ? 0 : 1);
})();
