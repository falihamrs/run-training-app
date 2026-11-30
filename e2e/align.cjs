// Optional browser check: a session run on another day than planned (as after moving it on the watch).
// The plan is made on 28 Oct 2026; the run of Wed 4 Nov matches Tuesday's fartlek, and can be moved there.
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
  await page.clock.setFixedTime(new Date('2026-11-12T08:00:00+07:00')); await page.reload(); await page.waitForSelector('[data-page="history"]');
  await page.click('[data-page="history"]');
  await page.setInputFiles('#hist-files', [fx.tcx('2026-11-04'), fx.tcx('2026-11-08')]);
  await page.waitForFunction(() => document.querySelectorAll('.results li').length >= 2, null, { timeout: 60000 }); await page.waitForTimeout(500);
  const out = {};
  const row = (d) => page.locator('#page-history tr', { hasText: d }).first();
  out.matchBefore = await row('4 Nov 2026').locator('select[data-match]').inputValue();
  out.offer = ((await row('4 Nov 2026').locator('[data-align-run]').textContent().catch(() => '')) || '').trim();
  out.noOfferSameDay = await row('8 Nov 2026').locator('[data-align-run]').count();
  // the dropdown lists the whole plan week of the run: 8 Nov can pick the session of Tue 3 Nov (5 days earlier)
  out.optionsFor8 = await row('8 Nov 2026').locator('select[data-match] option').allTextContents();
  // plan page shows the same offer
  await page.click('[data-page="plan"]'); await page.waitForTimeout(400);
  const w1 = page.locator('details[data-week="1"]'); if (!(await w1.getAttribute('open'))) await w1.locator('summary').click();
  out.planOffer = ((await page.locator('#page-plan .align-offer').first().textContent().catch(() => '')) || '').replace(/\s+/g, ' ').trim();
  // move it from History
  await page.click('[data-page="history"]'); await page.waitForTimeout(300);
  await row('4 Nov 2026').locator('[data-align-run]').click(); await page.waitForTimeout(500);
  out.msg = ((await row('4 Nov 2026').locator('[role=status]').textContent().catch(() => '')) || '').trim();
  out.matchAfter = await row('4 Nov 2026').locator('select[data-match]').inputValue();
  out.offerAfter = await row('4 Nov 2026').locator('[data-align-run]').count();
  await page.click('[data-page="plan"]'); await page.waitForTimeout(400);
  if (!(await w1.getAttribute('open'))) await w1.locator('summary').click();
  out.strip = await page.locator('details[data-week="1"] .daystrip .day').evaluateAll((cells) => Object.fromEntries(cells.map((c) => [c.dataset.day, [...c.querySelectorAll('.item')].map((i) => i.textContent.trim())])));
  out.planOfferAfter = await page.locator('#page-plan .align-offer').count();
  out.doneOnWed = ((await page.locator('#page-plan .workout', { hasText: 'Wed 4/11' }).first().textContent().catch(() => '')) || '').includes('Done:');
  // undo puts the session back and the run stays matched to it
  await page.click('[data-act="undo"]'); await page.waitForTimeout(500);
  await page.click('[data-page="history"]'); await page.waitForTimeout(400);
  out.matchUndo = await row('4 Nov 2026').locator('select[data-match]').inputValue();
  console.log(JSON.stringify(out, null, 1), errors);
  await browser.close();
  const ok = out.matchBefore === 'w1-Tue' && /move it to Wed 4 Nov/.test(out.offer) && out.noOfferSameDay === 0 && out.optionsFor8.some((t) => /^11-03/.test(t))
    && /Run on Wed 4 Nov/.test(out.planOffer) && /^Saved/.test(out.msg) && out.matchAfter === 'w1-Wed' && out.offerAfter === 0
    && (out.strip.Wed || []).some((t) => /^FAR/.test(t)) && !(out.strip.Tue || []).length && out.planOfferAfter === 0 && out.doneOnWed
    && out.matchUndo === 'w1-Tue' && !errors.length;
  console.log(ok ? 'PASS' : 'FAIL'); process.exit(ok ? 0 : 1);
})();
