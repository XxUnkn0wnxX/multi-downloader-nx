import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import output from 'node:console';
import { URL } from 'node:url';
import ts from 'typescript';

const { AbortController, AbortSignal, Response, TextDecoder } = globalThis;
const events = [];
let body = Buffer.from('synthetic-license');
let type = 'application/octet-stream';
let status = 200;
let backupStatus = 200;
let responseHeaders = {};
let parseFailure = false;
let stalled = false;
let sessionCount = 0;
const syntheticKey = { kid: 'synthetic-key-id', key: 'synthetic-key' };
const fakeWidevine = {
	createSession(pssh, mode) {
		const id = ++sessionCount;
		events.push({ kind: 'session', id, pssh: pssh.toString(), mode });
		return {
			generateChallenge: () => Buffer.from(`synthetic-challenge-${id}`),
			parseLicense(license) {
				events.push({ kind: 'parse', id, length: license.length });
				if (parseFailure) throw new Error('synthetic invalid license');
				return [syntheticKey, undefined];
			}
		};
	}
};
const deps = {
	fs: {
		existsSync: (name) => name.endsWith('/widevine'),
		readdirSync: () => ['synthetic.wvd'],
		lstatSync: () => ({ size: 13, isFile: () => true }),
		readFileSync: (_name, options) => (options ? 'WVD-synthetic' : Buffer.from('WVD-synthetic'))
	},
	path,
	'./module.cfg-loader': { workingDir: '/synthetic' },
	'./log': { console: { error() {}, info() {} } },
	'./module.fetch': {
		Req: class {
			async getData(url, options) {
				events.push({ kind: 'request', url, options });
				if (stalled) return new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(new Error('synthetic cancellation')), { once: true }));
				const responseStatus = url === backup ? backupStatus : status;
				return { ok: responseStatus === 200, res: new Response(body, { status: responseStatus, headers: { 'content-type': type, ...responseHeaders } }) };
			}
		}
	},
	'node-playready': {},
	widevine: { Widevine: { initWVD: () => fakeWidevine }, LicenseType: { STREAMING: 1, OFFLINE: 2 } }
};
const code = ts.transpileModule(fs.readFileSync(new URL('../modules/cdm.ts', import.meta.url), 'utf8'), {
	compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true }
}).outputText;
const module = { exports: {} };
vm.runInNewContext(code, { module, exports: module.exports, require: (id) => deps[id] ?? {}, Buffer, AbortSignal, TextDecoder }, { filename: 'modules/cdm.ts' });
const { getOfflineKeysWVD, getKeysWVD } = module.exports;
const pssh = Buffer.from('synthetic-pssh').toString('base64');
const url = 'https://www.example.test/license/v1/download/license/widevine?specConform=true';
const backup = 'https://license.example.test/v1/download/license/widevine?specConform=true';
const headers = {
	Authorization: 'Bearer synthetic-account-token',
	'User-Agent': 'FixturePhone/1',
	'x-cr-content-id': 'synthetic-content',
	'x-cr-video-token': 'synthetic-download-token',
	'content-type': 'application/octet-stream'
};
const keys = await getOfflineKeysWVD(pssh, url, headers, undefined, undefined, backup);
assert.equal(keys.length, 1);
assert.equal(keys[0], syntheticKey);
assert.equal(events[0].mode, 2);
assert.equal(events[0].pssh, 'synthetic-pssh');
const request = events.find((event) => event.kind === 'request');
assert.equal(request.url, url);
assert.equal(request.options.method, 'POST');
assert.equal(request.options.requireHttp2, true);
assert.equal(request.options.redirect, 'manual');
assert.equal(request.options.headers['User-Agent'], headers['User-Agent']);
assert.equal(request.options.headers.Authorization, headers.Authorization);
assert.equal(request.options.headers['x-cr-content-id'], 'synthetic-content');
assert.equal(request.options.headers['x-cr-video-token'], 'synthetic-download-token');
assert.equal(request.options.headers.Accept, 'application/octet-stream');
assert.equal(request.options.headers['Content-Type'], 'application/octet-stream');
assert.equal(Object.keys(request.options.headers).filter((name) => name.toLowerCase() === 'content-type').length, 1);
assert.equal(Buffer.from(request.options.body).toString(), 'synthetic-challenge-1');
assert.equal(events.filter((event) => event.kind === 'request').length, 1);
events.length = 0;
type = 'text/html';
const failures = [];
const recordFailure = (reason) => failures.push(reason);
assert.equal((await getOfflineKeysWVD(pssh, url, headers, undefined, recordFailure, backup)).length, 0);
assert.match(failures.at(-1), /did not return a binary license/);
assert(!events.some((event) => event.kind === 'parse'));
assert.equal(events.filter((event) => event.kind === 'request').length, 1);
type = 'application/octet-stream';
for (const [primaryStatus, primaryHeaders] of [
	[401, {}],
	[403, {}],
	[429, {}],
	[503, { 'retry-after': '60' }],
	[503, { 'cf-mitigated': 'challenge' }]
]) {
	events.length = 0;
	status = primaryStatus;
	responseHeaders = primaryHeaders;
	assert.equal((await getOfflineKeysWVD(pssh, url, headers, undefined, recordFailure, backup)).length, 0);
	assert.match(failures.at(-1), new RegExp(`HTTP ${primaryStatus}`));
	assert.equal(events.filter((event) => event.kind === 'request').length, 1);
}
responseHeaders = {};
for (const gatewayStatus of [502, 503, 504]) {
	events.length = 0;
	status = gatewayStatus;
	assert.equal((await getOfflineKeysWVD(pssh, url, headers, undefined, recordFailure, backup))[0], syntheticKey);
	const [primaryRequest, backupRequest] = events.filter((event) => event.kind === 'request');
	assert.equal(events.filter((event) => event.kind === 'request').length, 2);
	assert.equal(primaryRequest.url, url);
	assert.equal(backupRequest.url, backup);
	assert.deepEqual({ ...backupRequest.options.headers }, { ...primaryRequest.options.headers });
	assert.equal(backupRequest.options.requireHttp2, true);
	assert.equal(backupRequest.options.redirect, 'manual');
	assert.equal(backupRequest.options.signal, primaryRequest.options.signal);
	assert.notDeepEqual(backupRequest.options.body, primaryRequest.options.body);
	const [primarySession, backupSession] = events.filter((event) => event.kind === 'session');
	assert.equal(primarySession.mode, 2);
	assert.equal(backupSession.mode, 2);
	assert.equal(events.find((event) => event.kind === 'parse').id, backupSession.id);
}
events.length = 0;
backupStatus = 503;
assert.equal((await getOfflineKeysWVD(pssh, url, headers, undefined, recordFailure, backup)).length, 0);
assert.match(failures.at(-1), /HTTP 503/);
assert.equal(events.filter((event) => event.kind === 'request').length, 2);
backupStatus = 200;
status = 200;
body = Buffer.alloc(2 * 1024 * 1024 + 1, 1);
assert.equal((await getOfflineKeysWVD(pssh, url, headers)).length, 0);
body = Buffer.from('synthetic-license');
parseFailure = true;
assert.equal((await getOfflineKeysWVD(pssh, url, headers, undefined, recordFailure)).length, 0);
assert.match(failures.at(-1), /Widevine could not validate/);
parseFailure = false;
events.length = 0;
assert.equal((await getOfflineKeysWVD(undefined, url, headers)).length, 0);
assert.equal(events.length, 0);
const cancelled = new AbortController();
cancelled.abort();
assert.equal((await getOfflineKeysWVD(pssh, url, headers, cancelled.signal)).length, 0);
assert.equal(events.length, 0, 'a cancelled license does not make a request');
const controller = new AbortController();
stalled = true;
const pending = getOfflineKeysWVD(pssh, url, headers, controller.signal, undefined, backup);
controller.abort();
assert.equal((await pending).length, 0);
assert.equal(events.filter((event) => event.kind === 'request').length, 1, 'a cancelled license is not retried');
assert(!events.some((event) => event.kind === 'parse'));
stalled = false;
events.length = 0;
const streaming = await getKeysWVD(pssh, 'https://license.example.test/streaming', headers);
assert.equal(streaming[0], syntheticKey);
assert.equal(events[0].mode, 1, 'streaming continues to use a streaming license challenge');
events.length = 0;
const ownedRequests = [];
const owner = (provider) => ({
	argv: {},
	async getData(target, options) {
		ownedRequests.push({ provider, target, options });
		return { ok: true, res: new Response(Buffer.from('synthetic-license'), { headers: { 'content-type': 'application/octet-stream' } }) };
	}
});
const [ownedOffline, ownedStreaming] = await Promise.all([
	getOfflineKeysWVD(pssh, url, headers, undefined, undefined, backup, owner('crunchy')),
	getKeysWVD(pssh, 'https://license.example.test/streaming', headers, undefined, owner('hidive'))
]);
assert.equal(ownedOffline[0], syntheticKey);
assert.equal(ownedStreaming[0], syntheticKey);
assert.deepEqual(ownedRequests.map(({ provider }) => provider).sort(), ['crunchy', 'hidive']);
assert(ownedRequests.find(({ provider }) => provider === 'crunchy').options.requireHttp2);
assert.equal(ownedRequests.find(({ provider }) => provider === 'hidive').options.traceHttp, true);
assert(!events.some(({ kind }) => kind === 'request'), 'licenses use their owning provider requests');
status = 403;
assert.equal((await getKeysWVD(pssh, 'https://license.example.test/streaming', headers, recordFailure)).length, 0);
assert.match(failures.at(-1), /HTTP 403/);
output.log('Crunchyroll offline Widevine license contracts passed');
