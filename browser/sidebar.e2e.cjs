// Stock Chromium exercises the packaged extension. The mocked readiness response
// lets this test drive tab routing without claiming that stock Chrome isolates cookies.
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const {createInterface} = require('node:readline');
const {chromium} = require('playwright-core');

async function run() {
  const fixture = spawn('python3', ['-B', '-c', [
    'from workspace import serve, sidebar, Path',
    'import tempfile',
    'with serve(True) as host, tempfile.TemporaryDirectory() as root:',
    ' profile = Path(root) / "profile"',
    ' folder = sidebar.prepare(profile, host, True)',
    ' print(host, profile, folder, sep="\\t", flush=True)',
    ' input()',
  ].join('\n')], {cwd:__dirname, stdio:['pipe','pipe','inherit']});
  const exited = once(fixture, 'exit');
  let context;
  try {
    const [line] = await Promise.race([once(createInterface({input:fixture.stdout}), 'line'),
      exited.then(() => { throw Error('Fixture failed'); })]);
    const [host, profile, folder] = line.split('\t');
    const origin = 'http://' + host;
    context = await chromium.launchPersistentContext(profile, {
      executablePath:process.argv[2], headless:false, chromiumSandbox:true,
      ignoreDefaultArgs:['--disable-extensions'],
      args:['--load-extension=' + folder, '--disable-extensions-except=' + folder,
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost', '--proxy-server=http://127.0.0.1:1'],
    });
    context.setDefaultTimeout(9000);
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const extension = new URL(worker.url()).host;
    await context.route(origin + '/check/*', route => route.fulfill({body:'ready', contentType:'text/plain'}));
    const a = context.pages()[0], b = await context.newPage();
    for (const [slot,page] of [['a',a],['b',b]]) {
      page.on('pageerror',error => console.error(error.message));
      await page.goto(origin + '/' + slot);
      await page.locator('html[data-strip="extension"] #pin').waitFor();
      await page.locator('#status[data-ready]').waitFor();
    }
    await a.bringToFront();
    if (process.env.PORTA_HOME_SCREENSHOT) await a.screenshot({path:process.env.PORTA_HOME_SCREENSHOT});
    await a.locator('#newSite').click();
    await a.locator('#siteName').fill('資料');
    await a.locator('#siteUrl').fill('example.org');
    await a.locator('#saveSite .primary').click();
    await b.locator('.siteTitle', {hasText:'資料'}).waitFor();
    await a.locator('.site[data-slot="b"] button').click();
    await b.waitForFunction(() => document.visibilityState === 'visible');
    assert.equal(b.url(), origin + '/b');
    assert.equal(a.url(), origin + '/a');
    await b.locator('#pin').click();
    await b.locator('html.external').waitFor({state:'attached'});
    // Navigate B away and ensure selection still addresses the same two tabs.
    await b.goto(origin + '/home.css');
    const panel = await context.newPage();
    await panel.goto('chrome-extension://' + extension + '/panel.html');
    await panel.locator('.siteTitle', {hasText:'資料'}).waitFor();
    await panel.locator('.site[data-slot="a"] button').click();
    await a.waitForFunction(() => document.visibilityState === 'visible');
    assert.equal(b.url(), origin + '/home.css');
    await panel.locator('.site[data-slot="b"] button').click();
    await b.waitForFunction(() => document.visibilityState === 'visible');
    assert.equal(b.url(), origin + '/home.css');
    console.log('PASS packaged sidebar, shared saved links, native panel opening and A/B switching (fixture readiness)');
  } finally {
    await context?.close();
    fixture.stdin.end('\n');
    await exited;
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
