const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {chromium} = require('playwright');
const screenshots = path.resolve(__dirname, '../../output/validation');
fs.mkdirSync(screenshots, {recursive: true});
const root = path.resolve(__dirname, '../../smartwater_dashboard');
const fixture = `
let accessToken = 'local-fixture';
let savedSettings;
let savedVersion = 0;
let postedSettings;
let fixtureCanEdit = true;
let fixtureFailure = false;
let fixtureUnavailable = false;
let configPostCount = 0;
async function apiFetch(route, options = {}) {
  if (route === '/users') {
    if (options.method === 'POST') {window.savedRole = JSON.parse(options.body);return {};}
    return {users:[{email:'admin@example.org',id:'1',role:'admin',locked:true,active:true,self:true},
      {email:'user@example.org',id:'2',role:'visitor',active:true}]};
  }
  if (route === '/settings') {
    if (fixtureUnavailable) throw Object.assign(new Error('Not deployed'), {status: 404});
    if (!savedSettings) savedSettings = {...measurement.values};
    if (options.method === 'POST') {
      configPostCount++;
      if (fixtureFailure) throw Object.assign(new Error('Outra sessão alterou os parâmetros. Reabra a configuração.'), {status: 409});
      const body = JSON.parse(options.body);
      postedSettings = body;
      savedSettings = body.settings;
      savedVersion++;
    }
    return {role: fixtureCanEdit ? "admin" : "visitor", version: savedVersion, settings: {...savedSettings}, canEdit: fixtureCanEdit, reported: null, deviceSynced: false};
  }
  return {items: Array.from({length: 12}, (_, i) => ({timestamp: Date.now() - i * 600000,
    dissolved_oxygen: 5.8 + Math.sin(i) * .5, water_temp: 24, ph: 7, turbidity: null,
    tds: 280, flow: null, air_temp: 27, humidity: 75})), nextCursor: null};
}
async function openSession() {
  document.getElementById('sessionPanel').hidden = true;
  document.querySelector('.wrap').hidden = false;
  document.getElementById('tenantLabel').textContent = 'Aquaponia UTFPR · teste local';
  await measurement.load();
  await updateTelemetry();
}
`;
const server = http.createServer((req, res) => {
  const pathname = new URL(req.url, 'http://localhost').pathname;
  if (pathname === '/fixture.js') {res.setHeader('content-type', 'application/javascript'); res.end(fixture); return;}
  const filename = path.join(root, pathname === '/' ? 'index.html' : pathname);
  if (!filename.startsWith(root + path.sep) || !fs.existsSync(filename)) {res.writeHead(404).end(); return;}
  let body = fs.readFileSync(filename);
  if (pathname === '/') body = body.toString()
    .replace(/  <script src="js\/config[^\n]+\n/, '')
    .replace(/  <script src="js\/auth[^\n]+\n/, '  <script src="/fixture.js" defer></script>\n')
    .replace(/  <script src="js\/led[^\n]+\n/, '');
  res.setHeader('content-type', filename.endsWith('.html') ? 'text/html; charset=utf-8' : filename.endsWith('.css') ? 'text/css' : 'application/javascript');
  res.end(body);
});

(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({headless: true, executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe'});
    const page = await browser.newPage({viewport: {width: 1280, height: 1000}});
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto('http://127.0.0.1:' + server.address().port);
    await page.waitForFunction(() => typeof Chart === 'function' && Object.keys(Chart.instances).length === 1);
    const serverDefaults = JSON.parse(execFileSync('python', ['-c', "import sys,json;sys.path.insert(0,'backend');from measurement_settings import DEFAULT_SETTINGS;print(json.dumps(DEFAULT_SETTINGS))"], {cwd: path.resolve(root, '..'), encoding: 'utf8'}));
    assert.deepEqual(await page.evaluate(() => measurement.values), serverDefaults);
    await page.click('#usersButton');
    await page.waitForSelector('#userList select');
    assert.equal(await page.locator('#userList select').first().isDisabled(),true);
    await page.fill('#userSearch','user@');
    assert.equal(await page.locator('#userList label:visible').count(),1);
    await page.locator('#userList select').last().selectOption('operator');
    page.once('dialog', d => d.accept());
    await page.click('#usersSave');
    await page.waitForFunction(() => window.savedRole?.role === 'operator');
    await page.click('#usersClose');
    const open = async () => {
      await page.locator('#measurementButton').click();
      await page.waitForFunction(() => document.getElementById('measurementDialog').open && !document.getElementById('measurementSave').disabled);
    };
    const field = name => page.locator('#setting-' + name);
    const unit = name => field(name).locator('..').locator('select');
    const dialogOpen = () => page.locator('#measurementDialog').evaluate(dialog => dialog.open);

    assert.ok(await page.evaluate(() => {
      const button = document.getElementById('measurementButton');
      return !!(document.querySelector('.dash-head').compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING)
        && !!(button.compareDocumentPosition(document.getElementById('sensors')) & Node.DOCUMENT_POSITION_FOLLOWING);
    }));
    await open();
    assert.equal(await field('publish_interval_ms').inputValue(), '30');
    assert.equal(await page.locator('#measurementDialog').evaluate(dialog => dialog.matches(':modal')), true);
    await assert.rejects(page.locator('.metric').first().click({timeout: 400}));
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.getElementById('measurementDialog').contains(document.activeElement)), true);
    await page.screenshot({path: path.join(screenshots, 'settings-light.png'), fullPage: true});
    await field('publish_interval_ms').fill('10');
    await unit('publish_interval_ms').selectOption('60000');
    await field('od_critical').fill('6');
    await field('od_warning').fill('7');
    await field('ph_voltage_1_mv').fill('2200');
    await field('ph_voltage_2_mv').fill('2400');
    await page.locator('#measurementSave').click();
    assert.equal(await dialogOpen(), false);
    assert.equal(await page.evaluate(() => postedSettings.settings.publish_interval_ms), 600000);
    assert.equal(await page.evaluate(() => postedSettings.settings.ph_voltage_1_mv), 2200);
    assert.match(await page.locator('#measurementState').innerText(), /Aguardando confirmação/);
    assert.equal(await page.locator('.metric').first().locator('.pill').innerText(), 'Crítico');
    assert.equal(await page.evaluate(() => document.body.classList.contains('settings-open')), false);

    await open();
    await field('publish_interval_ms').fill('99');
    await page.locator('#measurementClose').click();
    assert.equal(await page.locator('#measurementConfirm').evaluate(dialog => dialog.matches(':modal')), true);
    await page.locator('#measurementContinue').click();
    assert.equal(await dialogOpen(), true);
    assert.equal(await field('publish_interval_ms').inputValue(), '99');
    await page.locator('#measurementClose').click();
    await page.locator('#measurementDiscard').click();
    assert.equal(await dialogOpen(), false);
    await open();
    assert.equal(await field('publish_interval_ms').inputValue(), '10');

    const countBefore = await page.evaluate(() => configPostCount);
    await field('ph_voltage_2_mv').fill('2200');
    await page.locator('#measurementSave').click();
    assert.equal(await page.evaluate(() => configPostCount), countBefore);
    assert.match(await page.locator('#measurementError').innerText(), /pontos de pH/);
    await field('ph_voltage_2_mv').fill('2400');
    await field('publish_interval_ms').fill('1');
    await unit('publish_interval_ms').selectOption('3600000');
    await field('stale_after_ms').fill('1');
    await unit('stale_after_ms').selectOption('60000');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#measurementConfirm').evaluate(dialog => dialog.open), true);
    await page.keyboard.press('Escape');
    assert.equal(await dialogOpen(), true);
    await page.locator('#measurementClose').click();
    await page.locator('#measurementConfirmSave').click();
    assert.equal(await dialogOpen(), false);
    assert.equal(await page.evaluate(() => measurement.staleAfter()), 3960000);

    await page.evaluate(() => {fixtureFailure = true;});
    await open();
    await field('od_reference_mv').fill('300');
    await page.locator('#measurementSave').click();
    assert.equal(await dialogOpen(), true);
    assert.match(await page.locator('#measurementError').innerText(), /Outra sessão/);
    assert.equal(await field('od_reference_mv').inputValue(), '300');
    await page.locator('#measurementClose').click();
    await page.locator('#measurementDiscard').click();
    await page.evaluate(() => {fixtureFailure = false;});

    await page.getByRole('button', {name: 'Tema escuro', exact: true}).click();
    await open();
    await page.screenshot({path: path.join(screenshots, 'settings-dark.png'), fullPage: true});
    await page.setViewportSize({width: 390, height: 844});
    await page.screenshot({path: path.join(screenshots, 'settings-mobile.png')});
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    const saveBox = await page.locator('#measurementSave').boundingBox();
    assert.ok(saveBox.y + saveBox.height <= 844);
    await page.locator('#measurementClose').click();
    await page.locator('#measurementDiscard').click();
    await page.evaluate(() => {fixtureCanEdit = false;});
    await page.locator('#measurementButton').click();
    await page.waitForFunction(() => document.getElementById('measurementNotice').textContent.includes('somente'));
    assert.equal(await page.locator('#measurementSave').isDisabled(), true);
    await page.locator('#measurementClose').click();
    await page.locator('#measurementDiscard').click();
    await page.evaluate(() => {fixtureUnavailable = true;});
    await page.locator('#measurementButton').click();
    await page.waitForFunction(() => document.getElementById('measurementNotice').textContent.includes('ainda não'));
    assert.equal(await page.locator('#measurementSave').isDisabled(), true);
    assert.deepEqual(errors, []);
    console.log('PASS: button placement, native modal/inert background, focus, units, save, pending confirmation, thresholds, discard, close/save, Escape, validation, API conflict, stale margin, themes/mobile, read-only access and undeployed API.');
  } finally {
    if (browser) await browser.close();
    server.close();
  }
})().catch(error => {console.error(error); process.exitCode = 1;});
