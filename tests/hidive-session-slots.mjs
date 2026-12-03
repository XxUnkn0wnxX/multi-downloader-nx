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
