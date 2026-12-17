/* global Response */
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL, URL, URLSearchParams } from 'node:url';
import { removeFixture } from './fixture-files.mjs';

const script = fileURLToPath(import.meta.url);
const root = path.resolve(path.dirname(script), '..');
const compiled = process.env.ANIDL_NOSESS_TEST_COMPILED === '1';
const source = compiled ? path.join(root, 'lib') : root;
const ext = compiled ? 'js' : 'ts';
const require = createRequire(import.meta.url);
if (!compiled) require('tsx/cjs');
const load = (name) => require(path.join(source, `${name}.${ext}`));
const cookie = 'a11bad12-0eed-4c0a-ace2-0123456789ab';
const original = {
	'cr_token.yml': 'auth_type: web\naccess_token: fixture-saved-cr-access\nrefresh_token: fixture-saved-cr-refresh\n',
	'cr_token.yml.signin.lock': 'fixture-preserved-lock',
	'hd_new_token.yml': 'auth_type: api\nauthorisationToken: fixture-saved-hd-access\nrefreshToken: fixture-saved-hd-refresh\n'
};
const anonymous = 'fixture-anonymous-access';
const home = process.env.ANIDL_NOSESS_TEST_HOME;

if (home) {
	const [service, ...args] = JSON.parse(process.env.ANIDL_NOSESS_TEST_ARGS);
	process.argv = [process.execPath, path.join(source, `index.${ext}`), '--service', service, ...args];
	os.userInfo = () => ({ homedir: home });
	if (process.platform === 'win32') process.env.APPDATA = home;
	net.Socket.prototype.connect = () => assert.fail('Unexpected network in the --nosess fixture');
	const trace = (event) => fs.appendFileSync(path.join(home, 'trace'), event + '\n');
	for (const method of ['existsSync', 'statSync', 'readFileSync', 'writeFileSync', 'openSync', 'renameSync', 'unlinkSync']) {
		const call = fs[method];
		fs[method] = (...operands) => {
			if (operands.some((operand) => typeof operand === 'string' && /^(cr_token|hd_new_token)\.yml(?:\.|$)/.test(path.basename(operand)))) {
				trace('unexpected saved sign-in file access');
				assert.fail('A diagnostic command accessed a saved sign-in file');
			}
			return call(...operands);
		};
	}
	const { api } = load('modules/module.api-urls');
	api.basic_auth_token = api.web_basic_auth_token = Buffer.from('fixture-client:fixture-secret').toString('base64');
	api.crunchyAuthHeader = {};
	api.crunchyWebAuthHeader = {};
	api.hd_new_api = 'https://fixture-hidive.invalid/api';
	api.hd_new_apiKey = 'fixture-hidive-key';
	const { Req } = load('modules/module.fetch');
	const ok = (body) => ({ ok: true, res: Response.json(body) });
	Req.prototype.getData = async (address, options) => {
		const url = new URL(address);
		const endpoint = url.pathname;
		trace(endpoint);
		if (service === 'crunchy') {
			if (args.includes('--debug') && !options.quietDebug) load('modules/log').console.debug(options.headers);
			if (address === api.auth) {
				const grant = new URLSearchParams(options.body).get('grant_type');
				if (args.includes('--token')) {
					assert.equal(grant, 'etp_rt_cookie');
					assert(options.headers.Cookie.endsWith('etp_rt=' + cookie));
					return ok({ access_token: 'fixture-new-cr-access', refresh_token: 'fixture-new-cr-refresh', expires_in: 3600 });
				}
				assert.equal(grant, 'client_id');
				assert.equal(options.headers.Cookie, undefined);
				return ok({ access_token: anonymous, expires_in: 3600 });
			}
			if (address === api.profile) return ok({ email: 'fixture@example.invalid' });
			if (address === api.cms_auth) {
				assert.equal(options.headers.Authorization, `Bearer ${args.includes('--token') ? 'fixture-new-cr-access' : anonymous}`);
				return ok({ cms_web: { bucket: '/NZ/fixture', policy: 'fixture', signature: 'fixture', key_pair_id: 'fixture' } });
			}
			if (address.startsWith(api.search + '?')) {
				assert.equal(options.headers.Authorization, 'Bearer ' + anonymous);
				return ok({ total: 0, data: [] });
			}
		} else {
			if (endpoint === '/api/v2/login/guest/checkin') return ok({ authorisationToken: 'fixture-guest' });
			if (endpoint === '/api/v2/login') {
				assert.equal(options.headers.Authorization, 'Bearer fixture-guest');
				return ok({ authorisationToken: 'fixture-new-hd-access', refreshToken: 'fixture-new-hd-refresh' });
			}
			if (endpoint === '/api/v2/user/profile') {
				assert.equal(options.headers.Authorization, 'Bearer fixture-new-hd-access');
				return ok({ contactEmail: 'fixture@example.invalid' });
			}
			if (endpoint === '/api/v3/i18n/country-codes') return ok({ callerCountryCode: 'NZ' });
			if (url.hostname.endsWith('.algolia.net')) {
				assert.equal(options.headers.Authorization, undefined);
				const queries = JSON.parse(options.body).requests.map(({ params }) => JSON.parse(new URLSearchParams(params).get('facetFilters'))[0]);
				if (args.includes('fixture-grouped')) assert.deepEqual(queries, [args.includes('series') ? 'type:VOD_SERIES' : 'type:VOD_VIDEO']);
				return ok({ results: [] });
			}
		}
		assert.fail('Unexpected fixture endpoint ' + endpoint);
	};
	await import(pathToFileURL(process.argv[1]).href);
} else {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'anidl-nosess-'));
	const config = path.join(directory, 'config');
	const trace = path.join(directory, 'trace');
	const run = (service, args, code, expectedRequests) => {
		fs.writeFileSync(trace, '');
		const result = spawnSync(process.execPath, compiled ? [script] : ['--import', 'tsx', script], {
			encoding: 'utf8',
			timeout: 12_000,
			env: {
				...process.env,
				ANIDL_HOME: directory,
				isGUI: 'false',
				DOTENV_CONFIG_PATH: path.join(directory, '.env'),
				ANIDL_NOSESS_TEST_HOME: directory,
				ANIDL_NOSESS_TEST_ARGS: JSON.stringify([service, ...args, '--nosess'])
			}
		});
		const output = result.stdout + result.stderr;
		assert.equal(result.status, code, output + String(result.error ?? ''));
		assert.deepEqual(fs.readFileSync(trace, 'utf8').trim().split('\n').filter(Boolean), expectedRequests);
		for (const [file, contents] of Object.entries(original)) assert.equal(fs.readFileSync(path.join(config, file), 'utf8'), contents);
		const log = fs.readFileSync(path.join(directory, 'logs', service, 'latest.log'), 'utf8');
		for (const token of [anonymous, cookie, 'fixture-new-cr-access', 'fixture-new-cr-refresh', 'fixture-new-hd-access', 'fixture-new-hd-refresh']) {
			assert(!output.includes(token) && !log.includes(token));
		}
		return output;
	};
	try {
		fs.mkdirSync(config);
		for (const [file, contents] of Object.entries(original)) fs.writeFileSync(path.join(config, file), contents);
		fs.writeFileSync(
			path.join(config, 'cli-defaults.yml'),
			'global:\n  skipUpdate: true\n  token: fixture-cookie-config-path\n  username: fixture-config-user\n  password: fixture-config-password\n'
		);
		for (const service of ['crunchy', 'hidive']) {
			const check = run(service, ['--check-auth'], 1, []);
			const labels = service === 'crunchy' ? ['Android TV', 'Android phone', 'Browser cookie'] : ['API', 'Web', 'Android', 'Android TV'];
			for (const label of labels) assert(check.includes(label + ': Not present'), check);
			assert.match(run(service, ['--check-status', '--debug'], 1, []), /sign-in required|login required/i);
			const playback = run(service, ['-e', service === 'crunchy' ? 'FIXTURE13' : '13', '--vstream', 'androidtv', '--astream', 'android', '--dry-run'], 1, []);
			assert.match(playback, /Video endpoint "androidtv" has no (valid|saved)/);
			assert.match(playback, /Audio endpoint "android" has no (valid|saved)/);
		}
		const search = ['--search', 'fixture', '--debug'];
		assert.match(run('crunchy', search, 0, ['/auth/v1/token', '/index/v2', '/content/v2/discover/search']), /USER: Anonymous[\s\S]*Nothing Found/);
		assert.match(run('hidive', search, 0, ['/1/indexes/*/queries']), /Search Results/);
		assert.match(run('crunchy', ['--token', cookie, '--debug'], 0, ['/auth/v1/token', '/accounts/v1/me/profile', '/index/v2']), /Signed in.*Temporary session/);
		const signin = ['--auth', '--username', 'fixture@example.invalid', '--password', 'fixture-explicit-password'];
		assert.match(
			run('hidive', signin, 0, ['/api/v2/login/guest/checkin', '/api/v2/login', '/api/v2/user/profile', '/api/v3/i18n/country-codes']),
			/sign-in is temporary[\s\S]*Auth complete!/
		);
		fs.writeFileSync(
			path.join(config, 'cli-defaults.user.yml'),
			'global:\n  skipUpdate: true\n  q: 2\n  vstream: android\ncrunchyroll:\n  q: 4\nhidive:\n  q: 0\n  search-type: video\n  astream: api\nadn: {}\n'
		);
		const grouped = run('hidive', ['--search', 'fixture-grouped'], 0, ['/1/indexes/*/queries']);
		assert.match(grouped, /CLI config duplicates global defaults in crunchyroll\.q, hidive\.q\. Provider settings take precedence/);
		assert.equal(grouped.split('CLI config duplicates global defaults').length, 2, 'one visible warning per startup');
		assert.match(run('hidive', ['--search', 'fixture-grouped', '--search-type', 'series'], 0, ['/1/indexes/*/queries']), /Search Results/);
		const selectors = run('hidive', ['-e', '13', '--dry-run'], 1, []);
		assert.match(selectors, /Video endpoint "android" has no saved/);
		assert.match(selectors, /Audio endpoint "api" has no saved/);
	} finally {
		removeFixture(directory);
	}
	process.stdout.write('ok - --nosess diagnostics, anonymous access and temporary sign-in for Crunchyroll and HIDIVE\n');
}
