// Local integration check: real Chart.js, isolated API/session fixtures, no AWS writes.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const {chromium} = require('playwright');

const screenshots = path.resolve(__dirname, '../../output/validation');
fs.mkdirSync(screenshots, {recursive: true});
const root = path.resolve(__dirname, '../../smartwater_dashboard');
const fixture = `
let accessToken = 'local-fixture';
let fixtureMode = 'normal';
const fixtureTime = Date.now();
async function apiFetch() {
  if (fixtureMode === 'error') throw new Error('Fixture API unavailable');
  return {items: Array.from({length: 12}, (_, i) => ({
    timestamp: fixtureTime - i * 600000, device: 'local-test',
    dissolved_oxygen: fixtureMode === 'missing' || i === 4 ? null : 5.8 + Math.sin(i) * .5,
    water_temp: 24 + Math.cos(i) * .7, ph: 7 + Math.sin(i) * .2,
    turbidity: 12 + Math.cos(i) * 2, tds: 280 + Math.sin(i) * 20,
    flow: 2 + Math.cos(i) * .1, air_temp: 27 + Math.sin(i), humidity: 75 + Math.cos(i) * 3
  })), nextCursor: null};
}
function openSession() {
  document.getElementById('sessionPanel').hidden = true;
  document.querySelector('.wrap').hidden = false;
  document.getElementById('tenantLabel').textContent = 'Aquaponia UTFPR · teste local';
  void updateTelemetry();
}
`;

const server = http.createServer((req, res) => {
  const pathname = new URL(req.url, 'http://localhost').pathname;
  if (pathname === '/fixture.js') {
    res.setHeader('content-type', 'application/javascript');
    res.end(fixture);
    return;
  }
  const filename = path.join(root, pathname === '/' ? 'index.html' : pathname);
  if (!filename.startsWith(root + path.sep) || !fs.existsSync(filename)) {
    res.writeHead(404).end();
    return;
  }
  let body = fs.readFileSync(filename);
  if (pathname === '/') body = body.toString()
    .replace(/  <script src="js\/config[^\n]+\n/, '')
    .replace(/  <script src="js\/auth[^\n]+\n/, '  <script src="/fixture.js" defer></script>\n')
    .replace(/  <script src="js\/led[^\n]+\n/, '');
  res.setHeader('content-type', filename.endsWith('.html') ? 'text/html; charset=utf-8'
    : filename.endsWith('.css') ? 'text/css' : 'application/javascript');
  res.end(body);
});

(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({headless: true, executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe'});
    const page = await browser.newPage({viewport: {width: 1280, height: 1100}, deviceScaleFactor: 1});
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('requestfailed', request => console.error('REQUEST FAILED:', request.url(), request.failure()?.errorText));
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    try {
      await page.waitForFunction(() => typeof Chart === 'function' && Object.keys(Chart.instances).length === 1);
    } catch (error) {
      console.error('INITIAL STATE:', await page.locator('body').innerText(), errors);
      throw error;
    }
    const card = name => page.getByRole('button', {name: new RegExp('^' + name)});
    const panels = page.locator('.comparison-panel');
    const state = () => page.evaluate(() => [...document.querySelectorAll('.comparison-panel canvas')].map(canvas => {
      const chart = Chart.getChart(canvas);
      return {labels: chart.data.datasets.map(d => d.label), axes: chart.data.datasets.map(d => d.yAxisID),
        colors: chart.data.datasets.map(d => d.borderColor),
        left: chart.options.scales.left.title.text,
        right: chart.options.scales.right?.title.text,
        min: chart.options.scales.x.min, max: chart.options.scales.x.max,
        gaps: chart.data.datasets.map(d => d.data.filter(p => p.y === null).length)};
    }));

    assert.equal(await panels.count(), 1);
    await card('TDS').click();
    let values = await state();
    assert.deepEqual(values[0].axes, ['left', 'right']);
    assert.equal(values[0].left, 'Oxigênio dissolvido (mg/L)');
    assert.equal(values[0].right, 'TDS (ppm)');
    assert.notEqual(values[0].colors[0], values[0].colors[1]);
    assert.equal(values[0].gaps[0], 1);
    for (const name of ['Temperatura da água', 'pH', 'Turbidez', 'Fluxo', 'Temperatura do ar', 'Umidade']) {
      await card(name).click();
    }
    values = await state();
    assert.equal(values.length, 4);
    assert.ok(values.every(panel => panel.labels.length === 2));
    assert.ok(values.every(panel => panel.min === values[0].min && panel.max === values[0].max));
    assert.equal(await page.locator('.metric[aria-pressed="true"]').count(), 8);
    await page.screenshot({path: path.join(screenshots, 'comparisons-light.png'), fullPage: true});
    const lightColors = values.map(panel => panel.colors);
    await page.getByRole('button', {name: 'Tema escuro'}).click();
    values = await state();
    assert.notDeepEqual(values.map(panel => panel.colors), lightColors);
    assert.equal(values.length, 4);
    await page.screenshot({path: path.join(screenshots, 'comparisons-dark.png'), fullPage: true});

    await card('Oxigênio dissolvido').click();
    values = await state();
    assert.deepEqual(values[0].axes, ['left']);
    assert.equal(values[0].left, 'TDS (ppm)');
    assert.equal(values[0].right, undefined);
    await card('Oxigênio dissolvido').click();
    values = await state();
    assert.equal(values.length, 4);
    assert.deepEqual(values[0].labels, ['TDS (ppm)', 'Oxigênio dissolvido (mg/L)']);
    await page.locator('#historyPeriod').selectOption('1');
    await page.waitForFunction(() => [...document.querySelectorAll('.comparison-panel .chart-area')].every(area => !area.hidden));
    assert.deepEqual((await state()).map(p => p.labels), values.map(p => p.labels));
    await page.setViewportSize({width: 390, height: 844});
    await page.screenshot({path: path.join(screenshots, 'comparisons-mobile.png'), fullPage: true});
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);

    await page.locator('.metric[aria-pressed="true"]').evaluateAll(buttons => buttons.forEach(button => button.click()));
    assert.equal(await panels.count(), 0);
    assert.equal(await page.evaluate(() => Object.keys(Chart.instances).length), 0);
    assert.equal(await page.locator('#historyEmpty').isVisible(), true);
    await card('Oxigênio dissolvido').click();
    assert.equal(await panels.count(), 1);
    await page.evaluate(async () => {fixtureMode = 'missing'; await updatePeriod();});
    assert.equal(await panels.locator('.chart-area').isVisible(), false);
    assert.match(await panels.locator('.history-status').innerText(), /Sem leituras/);
    await card('Temperatura da água').click();
    assert.equal(await panels.locator('.chart-area').isVisible(), true);
    assert.match(await panels.locator('.history-status').innerText(), /Oxigênio dissolvido/);
    await page.evaluate(async () => {fixtureMode = 'error'; await updatePeriod();});
    assert.match(await panels.locator('.history-status').innerText(), /Não foi possível/);
    await page.evaluate(async () => {fixtureMode = 'normal'; await updatePeriod();});
    assert.equal(await panels.locator('.chart-area').isVisible(), true);
    assert.deepEqual(errors, []);
    console.log('PASS: automatic panels, two-sensor capacity, axis assignment, gaps, removal/reuse, cleanup, period, themes, mobile, missing data and API recovery.');
  } finally {
    if (browser) await browser.close();
    server.close();
  }
})().catch(error => {console.error(error); process.exitCode = 1;});
