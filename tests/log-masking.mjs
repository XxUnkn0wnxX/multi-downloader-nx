import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { removeFixture } from './fixture-files.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'anidl-log-mask-'));
try {
	fs.mkdirSync(path.join(work, 'config'));
	fs.writeFileSync(
		path.join(work, 'config/cr_token.yml'),
		`version: 1\nactive: androidtv\nsessions:\n  androidtv:\n    auth_type: device\n    access_token: fixture-tv-access\n    refresh_token: fixture-tv-refresh\n  android:\n    auth_type: android\n    access_token: fixture-phone-access\n    refresh_token: fixture-phone-refresh\n  legacy:\n    access_token: fixture-legacy-access\n    refresh_token: fixture-legacy-refresh\n  web:\n    auth_type: web\n    access_token: 'fixture/a+b web'\n    refresh_token: fixture-web-refresh\n`
	);
	fs.writeFileSync(path.join(work, 'config/hd_new_token.yml'), 'authorisationToken: fixture-hd-access\nrefreshToken: fixture-hd-refresh\n');
	fs.writeFileSync(path.join(work, 'config/hd_token.yml'), 'authorisationToken: fixture-hd-old-access\nrefreshToken: fixture-hd-old-refresh\n');
	const script = path.join(work, 'exercise.cjs');
	fs.writeFileSync(
		script,
		`
const cfg = require(${JSON.stringify(path.join(root, 'modules/module.cfg-loader.ts'))});
const { console: log } = require(${JSON.stringify(path.join(root, 'modules/log.ts'))});
const log4js = require(${JSON.stringify(path.join(root, 'node_modules/log4js'))});
cfg.loadCRSessions(); cfg.loadNewHDToken(); cfg.loadHDToken();
log.debug({ method: 'DELETE', headers: { Authorization: 'Bearer fixture-phone-access', 'User-Agent': 'FixturePhone/1' } });
const { registerLogCredentials } = require(${JSON.stringify(path.join(root, 'modules/module.log-mask.ts'))});
registerLogCredentials('test:short', { access_token: 'a', refresh_token: '1234' }, ['access_token', 'refresh_token']);
registerLogCredentials('test:unicode', { access_token: '\\ud800' }, ['access_token']);
log.info('short data 12345 a 1234');
const candidate = { auth_type: 'device', access_token: 'fixture-tv-access-rotated', refresh_token: 'fixture-tv-new-refresh' };
cfg.saveCRTokenAtomic(candidate);
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const Helper = require(${JSON.stringify(path.join(root, 'modules/module.helper.ts'))}).default;
const { startHttpTrace } = require(${JSON.stringify(path.join(root, 'modules/module.fetch.ts'))});
startHttpTrace('GET', 'https://endeavor.pubnubapi.com/v2/subscribe/fixture-subscribe-key/fixture-approval-channel/0?uuid=fixture-subscriber', 'direct')('HTTP 200');
async function verifyPrompt(chunks, expected, stars, tty = true) {
  const source = new PassThrough();
  source.isTTY = tty;
  source.setRawMode = (enabled) => { source.isRaw = enabled; };
  const destination = new PassThrough();
  let screen = '';
  destination.on('data', chunk => { screen += chunk; });
  const answer = Helper.password('Password: ', source, destination);
  for (const chunk of chunks) source.write(chunk);
  source.end();
  assert.equal(await answer, expected);
  assert.equal(screen, 'Password: ' + stars + '\\n');
  if (tty) assert.equal(source.isRaw, false);
}
async function verifyPromptAbort() {
  const source = new PassThrough();
  source.isTTY = true;
  source.setRawMode = (enabled) => { source.isRaw = enabled; };
  const destination = new PassThrough();
  const controller = new AbortController();
  const answer = Helper.password('Profile PIN: ', source, destination, controller.signal);
  controller.abort();
  assert.equal(await answer, undefined);
  assert.equal(source.isRaw, false);
}
const previousHD = cfg.loadNewHDToken();
const rotatedHD = { auth_type: 'api', authorisationToken: 'fixture-hd-new-access', refreshToken: 'fixture-hd-new-refresh' };
assert.equal(cfg.saveNewHDToken(rotatedHD, previousHD), true);
log.debug('HIDIVE API access=%s refresh=%s', rotatedHD.authorisationToken, rotatedHD.refreshToken);
const replacementHD = { ...rotatedHD, auth_type: 'web', authorisationToken: 'fixture-hd-web-1111', refreshToken: 'fixture-hd-web-2222', web_auth_profile: { userAgent: 'fixture-firefox' } };
assert.equal(cfg.saveNewHDToken(replacementHD), true);
log.debug('HIDIVE web access=%s refresh=%s agent=%s', replacementHD.authorisationToken, replacementHD.refreshToken, replacementHD.web_auth_profile.userAgent);
assert.equal(cfg.saveNewHDToken(previousHD, previousHD), false);
assert.equal(cfg.saveNewHDToken(previousHD, { ...replacementHD, auth_type: 'api' }), false);
assert.equal(cfg.saveNewHDToken(previousHD, { ...replacementHD, web_auth_profile: { userAgent: 'fixture-chrome' } }), false);
assert.deepEqual(cfg.loadNewHDToken(), replacementHD);
log.info('url=%s agent=%s', 'https://example.test/path?value=fixture%2Fa%2Bb%20web&keep=other', 'Example/1.0');
log.warn('values', { tv: 'fixture-tv-access', rotated: 'fixture-tv-access-rotated', phone: 'fixture-phone-refresh', web: 'fixture-web-refresh', hd: 'fixture-hd-access', hdNew: 'fixture-hd-new-refresh', legacy: 'fixture-legacy-access', hdOld: 'fixture-hd-old-refresh' });
log.debug('form=fixture%2Fa%2Bb+web settings=preserved');
Promise.all([
  verifyPrompt(['a', 'bc', '\\x7f', 'xyz', '\\r'], 'abxyz', '***\\b \\b***'),
  verifyPrompt(['paste-✓', '\\r'], 'paste-✓', '*******'),
  verifyPrompt(['x', '\\x03'], undefined, '*'),
  verifyPrompt(['piped-secret\\n'], 'piped-secret', '', false),
  verifyPromptAbort()
]).then(() => cfg.saveRefreshedCRToken({ ...candidate, access_token: 'fixture-native-refreshed', refresh_token: 'fixture-native-refresh' }, candidate)).then((saved) => {
  if (!saved) throw new Error('native refresh save failed');
  log.info('native fixture-native-refreshed fixture-native-refresh');
  log4js.shutdown(() => {});
});
`
	);
	const result = spawnSync(process.execPath, ['--import', path.join(root, 'node_modules/tsx/dist/loader.mjs'), script], {
		cwd: root,
		env: { ...process.env, ANIDL_HOME: work, isGUI: 'false' },
		encoding: 'utf8'
	});
	assert.equal(result.status, 0, result.stderr);
	const file = fs.readFileSync(path.join(work, 'logs/latest.log'), 'utf8');
	for (const output of [result.stdout, file]) {
		assert.match(output, /https:\/\/example\.test\/path\?value=\*\*\*\*%20web&keep=other agent=Example\/1\.0/);
		assert.match(output, /form=\*\*\*\*\+web settings=preserved/);
		for (const token of [
			'fixture-tv-access',
			'fixture-tv-access-rotated',
			'fixture-phone-refresh',
			'fixture-phone-access',
			'fixture-web-refresh',
			'fixture-hd-access',
			'fixture-hd-new-refresh',
			'fixture-native-refreshed',
			'fixture-native-refresh',
			'fixture-legacy-access',
			'fixture-hd-old-refresh',
			'fixture%2Fa%2Bb',
			'fixture-subscribe-key',
			'fixture-approval-channel',
			'fixture-subscriber'
		])
			assert(!output.includes(token), token);
		assert.match(output, /rotated: '\*\*\*\*ated'/);
		assert.match(output, /Authorization: 'Bearer \*\*\*\*cess'/);
		assert.match(output, /'User-Agent': 'FixturePhone\/1'/);
		assert.match(output, /HIDIVE API access=\*\*\*\*cess refresh=\*\*\*\*resh/);
		assert.match(output, /HIDIVE web access=\*\*\*\*1111 refresh=\*\*\*\*2222 agent=fixture-firefox/);
		assert(!output.includes('fixture-hd-web-'));
		assert.match(output, /native \*\*\*\*shed \*\*\*\*resh/);
		assert.match(output, /short data 12345 \*\*\*\* \*\*\*\*/);
		assert.match(output, /endeavor\.pubnubapi\.com\/v2\/subscribe\/\[redacted\]\/\[redacted\]\/0/);
		assert.match(output, /\[WARN\]/);
		assert.match(output, /\[DEBUG\]/);
	}
	process.stdout.write('log masking: console and file passed\n');
} finally {
	removeFixture(work);
}
