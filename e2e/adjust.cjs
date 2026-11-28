// Optional browser check: "Adjust for life" — time away and a tune-up race, then undo.
const { chromium } = require('playwright');
const fx = require('./fixtures.cjs');
(async () => {
  const browser = await chromium.launch();
  const page = await (await browser.newContext({ viewport: { width: 1400, height: 1000 }, timezoneId: 'Asia/Bangkok' })).newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.clock.install({ time: new Date('2026-11-11T08:00:00+07:00') });
  await page.goto('http://localhost:8080/index.html#settings');
  await page.waitForSelector('.tabs');
  await page.fill('[data-path="race.date"]', '2027-06-26'); await page.fill('[data-path="race.distanceKm"]', '25');
  await page.fill('[data-path="race.elevationGainM"]', '2300');
  await page.click('#page-settings [data-tab="thresholds"]'); await page.fill('[data-draft="lthr"]', '171'); await page.fill('[data-draft="pace"]', '6:26');
  await page.click('[data-action="add-threshold"]'); await page.click('[data-action="save"]'); await page.waitForTimeout(300);
  await page.click('[data-page="history"]');
  await page.setInputFiles('#hist-files', fx.all());
  await page.waitForFunction(() => document.querySelectorAll('.results li').length >= 11, null, { timeout: 60000 }); await page.waitForTimeout(500);
  await page.click('[data-page="plan"]'); await page.click('[data-act="generate"]'); await page.waitForTimeout(1500);
  if (await page.locator('[data-act="generate-override"]').count()) { await page.click('[data-act="generate-override"]'); await page.waitForTimeout(1500); }
  const out = {};
  const strip = async (n) => page.locator(`details[data-week="${n}"] .daystrip .item`).allTextContents();
  await page.locator('details[data-week="5"] > summary').click();
  await page.locator('details[data-week="7"] > summary').click();
  out.w5Before = await strip(5);
  await page.locator('details[data-adjust] > summary').click();
  // the plan starts Mon 16 Nov 2026, so week 5 is 14–20 Dec: rest completely Mon–Wed
  await page.fill('[data-adj="from"]', '2026-12-14');
  await page.fill('[data-adj="to"]', '2026-12-16');
  await page.click('[data-act="away"]'); await page.waitForTimeout(500);
  out.awayMsg = ((await page.locator('details[data-adjust] [role=status]').textContent().catch(() => '')) || '').trim();
  out.w5After = await strip(5);
  out.stillOpen = await page.locator('details[data-adjust][open]').count();
  // tune-up race on Saturday of week 7 (2 Jan 2027)
  out.w7Before = await strip(7);
  await page.fill('[data-adj="date"]', '2027-01-02');
  await page.fill('[data-adj="km"]', '12');
  await page.fill('[data-adj="gain"]', '600');
  out.placeholder = await page.locator('[data-adj="min"]').getAttribute('placeholder');
  await page.fill('[data-adj="name"]', 'Club trail');
  await page.click('[data-act="tune-up"]'); await page.waitForTimeout(500);
  out.tuneMsg = ((await page.locator('details[data-adjust] [role=status]').textContent().catch(() => '')) || '').trim();
  out.w7After = await strip(7);
  out.summary = ((await page.locator('details[data-adjust] > summary').textContent()) || '').replace(/\s+/g, ' ').trim();
  await page.locator('details[data-adjust]').screenshot({ path: '/tmp/shots/adjust.png' });
  // refusal: too close to the race
  await page.fill('[data-adj="date"]', '2027-06-20'); await page.fill('[data-adj="km"]', '10');
  await page.click('[data-act="tune-up"]'); await page.waitForTimeout(300);
  out.refused = ((await page.locator('details[data-adjust] [role=status]').textContent().catch(() => '')) || '').trim();
  await page.click('[data-act="undo"]'); await page.waitForTimeout(400);
  out.w7Undone = await strip(7);
  await page.reload(); await page.waitForTimeout(800);
  await page.locator('details[data-week="5"] > summary').click();
  out.w5Reload = await strip(5);
  console.log(JSON.stringify(out, null, 1), errors);
  await browser.close();
  const ok = /^Saved/.test(out.awayMsg) && out.w5After.length < out.w5Before.length && out.stillOpen === 1
    && /^Saved/.test(out.tuneMsg) && out.w7After.some((t) => /^BR/.test(t)) && /about \d+/.test(out.placeholder || '')
    && /2 weeks before/.test(out.refused) && JSON.stringify(out.w7Undone) === JSON.stringify(out.w7Before)
    && JSON.stringify(out.w5Reload) === JSON.stringify(out.w5After) && /1 tune-up race planned/.test(out.summary) && !errors.length;
  console.log(ok ? 'PASS' : 'FAIL'); process.exit(ok ? 0 : 1);
})();
