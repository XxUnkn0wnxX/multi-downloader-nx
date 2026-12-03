import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { require as requireTs } from 'tsx/cjs/api';
import YAML from 'yaml';
import log4js from 'log4js';

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'anidl-hidive-slots-'));
const previousDir = process.env.contentDirectory;
process.env.contentDirectory = work;
try {
	const cfg = requireTs('../modules/module.cfg-loader.ts', import.meta.url);
	const dir = path.join(work, 'config');
	fs.mkdirSync(dir, { recursive: true });
	const file = path.join(dir, 'hd_new_token.yml');
	const api = { version: 'fixture-provider-version', authorisationToken: 'fixture-account-a-token', refreshToken: 'fixture-api-refresh' };
	const web = {
		auth_type: 'web',
		authorisationToken: 'fixture-account-b-token',
		refreshToken: 'fixture-web-refresh',
		web_auth_profile: { browser: 'firefox', deviceType: 'Firefox on Linux', userAgent: 'fixture-firefox' }
	};
	const old = YAML.stringify(api);
	fs.writeFileSync(file, old);
	assert.deepEqual(cfg.loadNewHDToken(), api);
	assert.deepEqual(cfg.loadNewHDToken('web'), {});
	assert.equal(fs.readFileSync(file, 'utf8'), old);
	assert(cfg.saveNewHDToken(web));
	const rotated = { ...api, auth_type: 'api', refreshToken: 'fixture-rotated' };
	assert(cfg.saveNewHDToken(rotated, api));
	assert.deepEqual(cfg.loadNewHDSessions(), { active: 'web', sessions: { api: rotated, web } });
	assert(!cfg.saveNewHDToken(rotated, api));
	const chrome = { ...web, authorisationToken: 'fixture-new-web-account', web_auth_profile: { browser: 'chrome', deviceType: 'Chrome on Windows', userAgent: 'fixture-chrome' } };
	assert(cfg.saveNewHDToken(chrome));
	assert(!cfg.saveNewHDToken(web, web));
	const replacement = { ...chrome, viewing_profile_id: 'fixture-selected-profile', web_sign_in_id: 'fixture-explicit-sign-in' };
	assert(cfg.saveNewHDToken(replacement));
	assert(!cfg.saveNewHDToken(chrome, chrome), 'an explicit replacement can reuse the same token values');
	assert.deepEqual(cfg.loadNewHDToken(), replacement);
	assert(cfg.saveNewHDToken(chrome));
	assert.deepEqual(cfg.loadNewHDToken('api'), rotated);
	assert.deepEqual(cfg.loadNewHDToken(), chrome);
	assert(!cfg.saveNewHDToken(chrome, rotated));
	const next = { ...rotated, authorisationToken: 'fixture-different-api-account' };
	assert(cfg.saveNewHDToken(next));
	assert.deepEqual(cfg.loadNewHDSessions(), { active: 'api', sessions: { api: next, web: chrome } });
	const android = {
		auth_type: 'android',
		authorisationToken: 'fixture-android-access',
		refreshToken: 'fixture-android-refresh',
		viewing_profile_id: 'fixture-android-viewer',
		android_device_id: 'fixture-provider-device',
		android_sign_in_id: 'fixture-android-sign-in'
	};
	assert(cfg.saveNewHDToken(android));
	assert.deepEqual(cfg.loadNewHDSessions(), { active: 'android', sessions: { api: next, web: chrome, android } });
	const androidReplacement = { ...android, android_sign_in_id: 'fixture-android-replacement' };
	assert(cfg.saveNewHDToken(androidReplacement));
	const renewedAndroid = { ...androidReplacement, authorisationToken: 'fixture-renewed-access' };
	assert(!cfg.saveNewHDToken(renewedAndroid, android), 'the older Android acquisition cannot overwrite its replacement');
	assert(!cfg.saveNewHDToken(renewedAndroid, { ...androidReplacement, android_device_id: 'fixture-different-device' }));
	assert(cfg.saveNewHDToken(next));
	assert(cfg.saveNewHDToken(renewedAndroid, androidReplacement));
	assert.deepEqual(cfg.loadNewHDSessions(), { active: 'api', sessions: { api: next, web: chrome, android: renewedAndroid } });
	const androidtv = { auth_type: 'androidtv', authorisationToken: 'fixture-tv-access', refreshToken: 'fixture-tv-refresh' };
	assert(cfg.saveNewHDToken(androidtv));
	assert.deepEqual(cfg.loadNewHDToken(), androidtv);
	const sessions = { api: next, web: chrome, android: renewedAndroid, androidtv };
	assert.deepEqual(cfg.loadNewHDSessions(), { active: 'androidtv', sessions });
	for (const [slot, saved] of Object.entries(sessions)) {
		const rotated = { ...saved, authorisationToken: `fixture-renewed-${slot}` };
		assert(cfg.saveNewHDToken(rotated, saved));
		sessions[slot] = rotated;
		assert.deepEqual(cfg.loadNewHDSessions(), { active: 'androidtv', sessions });
	}
	assert(cfg.saveNewHDToken(android));
	assert.deepEqual(cfg.loadNewHDSessions(), { active: 'android', sessions: { ...sessions, android } });
	assert.equal(YAML.parse(fs.readFileSync(file, 'utf8')).version, 1);
	fs.writeFileSync(file, YAML.stringify(web));
	assert.deepEqual(cfg.loadNewHDToken('web'), web);
	assert(cfg.saveNewHDToken(chrome, web));
	assert.deepEqual(cfg.loadNewHDToken('api'), {});
	for (const invalid of ['invalid: [', 'version: 99\nsessions: {}\n', YAML.stringify({ version: 1, active: 'web', sessions: { web: next } })]) {
		fs.writeFileSync(file, invalid);
		assert(!cfg.saveNewHDToken(next));
		assert.equal(fs.readFileSync(file, 'utf8'), invalid);
	}
} finally {
	await new Promise((resolve) => log4js.shutdown(resolve));
	if (previousDir === undefined) delete process.env.contentDirectory;
	else process.env.contentDirectory = previousDir;
	fs.rmSync(work, { recursive: true, force: true });
}
process.stdout.write('ok - HIDIVE legacy migration, independent session slots, stale writes and malformed file protection\n');
