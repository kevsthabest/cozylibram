// App version tests: parseSwVersion extracts the running version from sw.js text.
const { JSDOM } = require('jsdom');
const fs = require('fs');
const path = require('path');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const dom = new JSDOM(html, { url: 'http://localhost:8000/', runScripts: 'dangerously' });
const window = dom.window;
window.fetch = async () => { throw new Error('no network in appversion tests'); };

require('./harness').loadApp(window);

let pass = 0, fail = 0;
const ok = (name, cond) => { cond ? pass++ : fail++; console.log((cond ? 'PASS' : 'FAIL') + ' - ' + name); };

const parse = window.parseSwVersion;
ok('parseSwVersion is defined', typeof parse === 'function');
ok('parses v54 from sw.js text',
  parse("const CACHE = 'cozy-libram-v54';") === 'v54');
ok('parses other versions', parse('x cozy-libram-v9 y') === 'v9');
ok('returns null when absent', parse('no version here') === null);
ok('handles empty string', parse('') === null);
ok('handles null/undefined', parse(null) === null && parse(undefined) === null);

// The real sw.js parses to the same version the service worker cache uses.
const swText = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8');
const cacheName = (/const CACHE = '([^']+)'/.exec(swText) || [])[1];
ok('sw.js CACHE name matches parsed version',
  cacheName === 'cozy-libram-' + parse(swText));

// Settings view renders the App section with version + update controls.
window.renderSettings();
const doc = window.document;
ok('App section shows version element', !!doc.getElementById('ap-ver'));
ok('update button exists', !!doc.getElementById('ap-update'));
ok('update status element exists', !!doc.getElementById('ap-status'));
ok('cached CSS diagnostic element exists', !!doc.getElementById('ap-css'));
ok('server CSS diagnostic element exists', !!doc.getElementById('ap-css-srv'));

// Every script in index.html (classic or module tag) must be in the SW
// precache list (an omission silently breaks offline use and update
// atomicity). R1 repoint: the enumeration covers both tag forms.
const htmlScripts = [...html.matchAll(/<script(?: type="module")? src="js\/([^"]+\.js)"><\/script>/g)].map(m => m[1]);
const jsArray = (swText.match(/const JS = \[([^\]]*)\]/) || ['', ''])[1];
const precached = [...jsArray.matchAll(/'([^']+\.js)'/g)].map(m => m[1]);
const missing = htmlScripts.filter(s => !precached.includes(s));
ok('all index.html scripts are precached in sw.js', missing.length === 0);
if (missing.length) console.log('  missing from sw.js: ' + missing.join(', '));

// Reverse check (v106): every precached script must exist on disk. A stale
// entry 404s, cache.addAll rejects, and the service worker never installs —
// the device silently stays on the old version.
const stale = precached.filter(f => !fs.existsSync(path.join(__dirname, '..', 'js', f)));
ok('every precached script exists on disk', stale.length === 0);
if (stale.length) console.log('  stale in sw.js: ' + stale.join(', '));

// v491: stale-bundle probe — parseAppVersion pulls the version out of a
// js/181-appversion.js response; checkBootVersion compares it to the running
// bundle and raises the existing update banner on mismatch.
const parseAv = window.parseAppVersion;
ok('parseAppVersion is defined', typeof parseAv === 'function');
ok('parseAppVersion reads the real file',
  parseAv(fs.readFileSync((process.env.COZYLIBRAM_DIR || path.join(__dirname, '..')) + '/js/181-appversion.js', 'utf8')) === window.eval('APP_VERSION'));
ok('parseAppVersion handles whitespace variants',
  parseAv("const APP_VERSION  =  'v123';") === 'v123');
ok('parseAppVersion returns null when absent',
  parseAv('no version here') === null && parseAv(null) === null);

// checkBootVersion: the harness fetch throws ("no network"), so the probe
// must skip silently with no banner and no throw.
const cbv = window.checkBootVersion;
ok('checkBootVersion is defined', typeof cbv === 'function');

(async () => {
  await cbv();
  ok('checkBootVersion skips silently when the probe fails',
    !doc.getElementById('app-update-banner'));

  // checkBootVersion runs once per launch — second call is a no-op.
  let bannerCalls = 0;
  window.fetch = async () => ({
    ok: true,
    text: async () => "const APP_VERSION = 'v999';"
  });
  const origBanner = window._showUpdateBanner;
  window._showUpdateBanner = () => { bannerCalls++; };
  // Reset the once-guard so this test exercises the banner path.
  window.eval('bootVersionChecked = false;');
  await cbv();
  window._showUpdateBanner = origBanner;
  ok('checkBootVersion raises the banner when the server is newer', bannerCalls === 1);


  // Settings must describe this tab, not a newer worker's network script.
  let versionFetches = 0;
  window.fetch = async () => {
    versionFetches++;
    return { ok: true, text: async () => "const CACHE = 'cozy-libram-v999';" };
  };
  ok('running version is this bundle and needs no network',
    await window.runningAppVersion() === window.eval('APP_VERSION') &&
    versionFetches === 0);

  // Some workers skip waiting, and an install failure is a terminal state
  // without a waiting worker. Keep those outcomes distinct from no update.
  const makeWorker = state => Object.assign(new window.EventTarget(), { state });
  const reg = new window.EventTarget();
  reg.active = makeWorker('activated');
  const status = doc.createElement('span');
  Object.defineProperty(window.navigator, 'serviceWorker', {
    configurable: true, value: { getRegistration: async () => reg }
  });

  reg.update = async () => {};
  await window.checkForAppUpdate(status);
  ok('no new worker reports no new update', status.textContent === 'No new update found.');

  reg.update = async () => {
    const failed = makeWorker('installing');
    reg.installing = failed;
    reg.dispatchEvent(new window.Event('updatefound'));
    reg.installing = null;
    failed.state = 'redundant';
    failed.dispatchEvent(new window.Event('statechange'));
  };
  await window.checkForAppUpdate(status);
  ok('failed install is reported even after the installing slot is empty',
    /didn.t install/i.test(status.textContent));

  reg.update = async () => { throw new Error('offline'); };
  await window.checkForAppUpdate(status);
  ok('update request failure is reported', status.textContent === 'Could not check: offline');

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  if (fail) process.exit(1);
})();
