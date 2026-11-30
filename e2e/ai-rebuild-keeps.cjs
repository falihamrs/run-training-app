// Optional browser check: AI setting changes rebuild the plan but keep the tune-up race and time away;
// the preview says what the rebuild changes; readiness shows the longest scheduled long run.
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
  fs.mkdirSync('/tmp/e2e', { recursive: true });
  const answer = 'Set two climbing days.\n\n```plan-changes\n{ "changes": [\n { "op": "setting", "field": "terrain.Sun", "value": "hills", "reason": "long runs climb" },\n { "op": "setting", "field": "terrain.Thu", "value": "incline", "reason": "treadmill" },\n { "op": "scaleWeek", "week": 5, "factor": 0.9, "reason": "go easy" }\n] }\n```\n';
  fs.writeFileSync('/tmp/e2e/ai-rebuild.md', answer);
  const out = {};
  out.confirm = '';
  await page.click('[data-act="regen"]').catch(() => {});
  out.confirm = ((await page.locator('#page-plan .notice.warn', { hasText: 'Regenerate from' }).first().textContent().catch(() => '')) || '').replace(/\s+/g, ' ').trim();
  await page.click('[data-act="cancel-regen"]').catch(() => {});
  await page.locator('#ai-feedback > summary').click();
  await page.setInputFiles('[data-ai-file]', '/tmp/e2e/ai-rebuild.md');
  await page.waitForSelector('.ai-items li'); await page.waitForTimeout(800);
  out.warn = ((await page.locator('#ai-feedback .notice.warn').textContent().catch(() => '')) || '').replace(/\s+/g, ' ').trim();
  out.impact = await page.locator('#ai-feedback ul.impact li').allTextContents();
  await page.click('[data-act="ai-apply"]'); await page.waitForTimeout(2500);
  out.result = ((await page.locator('#ai-feedback [role=status]').first().textContent().catch(() => '')) || '').replace(/\s+/g, ' ').trim();
  for (const n of [6]) { const d = page.locator(`details[data-week="${n}"]`); if (!(await d.getAttribute('open'))) await d.locator('summary').click(); }
  out.w6 = await page.locator('details[data-week="6"] .daystrip .item').allTextContents();
  out.rdPeak = ((await page.locator('.readiness [data-rd="long"] .rd-foot').textContent().catch(() => '')) || '').trim();
  console.log(JSON.stringify(out, null, 1), errors);
  await browser.close();
  const ok = /kept and applied again/.test(out.confirm) && /1 tune-up race and 1 time away are kept/.test(out.warn) && out.impact.length >= 3
    && out.impact.some((l) => /^Climbing placed: \d+% .*\(now \d+%\)/.test(l)) && /Kept after the rebuild: .*Tune-up race: Club trail/.test(out.result)
    && /^Applied 3 changes/.test(out.result) && out.w6.some((t) => /^BR/.test(t)) && /Peak in this plan: 170 min/.test(out.rdPeak) && !errors.length;
  console.log(ok ? 'PASS' : 'FAIL'); process.exit(ok ? 0 : 1);
})();
