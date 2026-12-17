import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import dns from 'node:dns';
import fs from 'node:fs';
import output from 'node:console';
import http from 'node:http';
import http2 from 'node:http2';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { createRequire } from 'node:module';
import { fileURLToPath, URL } from 'node:url';
import { format } from 'node:util';
import vm from 'node:vm';
import ts from 'typescript';
import { removeFixture } from './fixture-files.mjs';

const { AbortSignal } = globalThis;

// Public, test-only localhost certificate and key. The certificate is trusted only
// by the child process; production trust settings are never changed.
const key = `-----BEGIN PRIVATE KEY-----
MIIEvAIBADANBgkqhkiG9w0BAQEFAASCBKYwggSiAgEAAoIBAQCnyBxXk2KQDRlx
vHJ2QROa/IqdZp1CbFUIUWU7Irc031UzE3x9x48Y0NVU3FL/vJK43rPSLo/CWPgm
OMm4DftQBOKfZyNBtzkR8FSkiCO7IBXMiH/qy5LYwGg/1xV1T7WMgNmVE9oWjHjZ
HntE49bqnfWF8pWY+89fbLOV/qKksMggpy/6/4dxXg/I8tmH1rM+3Ve0VG60cU6P
h3WpAIjx8DH1NzKIyVMcqvLN2qF3JTOg9n3/O+EW1Ag8kfoovB1BVwFBF+0bUXqf
P4Flgm5l7rB9480F9NuIIg5AMUPVGObjD00Ch5C6Uv9FbFhhhEBuyTc2iuKrAFnt
kJgHNUalAgMBAAECggEACXOGkzFYe0Rdo1BKA1rRm6ivt0OlRq1bEeOh5/Wh697L
yhuGJwCzkSKMbeIWY9UPz82txAB+9SP1YJPQ2ycgeca4rGGPNR+43YeUAQuxNZSO
Xc3vpL6QeFjIVpZLXWce0zob55+taJlDonlq2Lvb6q34u3GplytSKG4zZJbqOwwp
3/NIJGWpEB8F74bCb9072Fb+iF6inGZ3JAbY06u1lfsFmAz+aEnrakcaBhZUqSx6
V1M2J1blhpHx07EwVb6/KWt7WwGvvtkXPshBNm/sTEg49V+fRtPwA/FnPCQWPr/s
uub22H5ZowP0yPAzJWIP7Clj2lTbwCHNI45ADEPbmQKBgQDhIIPrBOI+7zdJ8uvG
kd34Em5TsNztDSMorP8iq5Kst0rEyvvo+Cl6mShimq1amG+7svjAVlijbwppl+1G
LIe6hBqUQ7SdlNSSKvb5pyltIFKyCuu6fkAP2yvqzljfEWn45T0ydfE6z+BIVPg5
RbNm4MsUG9RJ6FZX9fYKo5S1DQKBgQC+ymKtiWoRIptntzm3BQrDa53z89pSnl84
l0crIiTo/hWRSb4FSzBGVzK6R0vxu5gMX6078tbfUMNeWhkCEiVy1S8yV9OhUGBd
2EJ/aLLbtUBfxDeQRW7xTYzPag50e2pQu1Lo9DU+yBlhAySPnP0oGw0P96mkHbnr
rt6od4Sh+QKBgDds8O2As075SCxtoTyvFu4HY6A5L/swu9I83Uek5CSfr8nJi8Gs
r1GeuYGlQT7HvuKASpvX5lS+dtrOa71WI0h5U63jCWmuhbNC3rFSRXG3foSVCbpN
cOo2dJaHnPu2Zte/YJS20uA+46ILQV2gWm3etEDMJTTY/cEELkIqSedVAoGAVZVH
iny3nZQejfm85AJY/6xIoGPkrWbpY+NIQ2r/j5xaZF/l404FC6iV0sWkpXz3CaXp
eZjHFkmOOcbErQ8iyU4j67tF7Xi2oaIewjRe9vtpMww7uHXM/GVDIs96SHoMCMbe
vCy/rbfo2oGkZt+PF+x6gY0hBcNn4PcCXiOu1VECgYA+AKjrcQvmnW4ItA8tH2Ay
A2fo0C764648JOavjD+tTkcjTEDZa2W7F941MXdXB/RrkVjK+G6YB/oeKj0FUV5z
RMTrarp4bXNiYOycu8tScu7AkCcwJhq+P4Mb/uICrvOCygNHziGlBObMUu7vPkHh
qFXpsvxpZfBhBx+mFQjtqg==
-----END PRIVATE KEY-----
`;
const cert = `-----BEGIN CERTIFICATE-----
MIIDITCCAgmgAwIBAgIUO5DnOeIApTSKRi+jTqEGkaZvgz0wDQYJKoZIhvcNAQEL
BQAwFDESMBAGA1UEAwwJbG9jYWxob3N0MCAXDTI2MTEyODE4MjU1NVoYDzIxMjYx
MTA0MTgyNTU1WjAUMRIwEAYDVQQDDAlsb2NhbGhvc3QwggEiMA0GCSqGSIb3DQEB
AQUAA4IBDwAwggEKAoIBAQCnyBxXk2KQDRlxvHJ2QROa/IqdZp1CbFUIUWU7Irc0
31UzE3x9x48Y0NVU3FL/vJK43rPSLo/CWPgmOMm4DftQBOKfZyNBtzkR8FSkiCO7
IBXMiH/qy5LYwGg/1xV1T7WMgNmVE9oWjHjZHntE49bqnfWF8pWY+89fbLOV/qKk
sMggpy/6/4dxXg/I8tmH1rM+3Ve0VG60cU6Ph3WpAIjx8DH1NzKIyVMcqvLN2qF3
JTOg9n3/O+EW1Ag8kfoovB1BVwFBF+0bUXqfP4Flgm5l7rB9480F9NuIIg5AMUPV
GObjD00Ch5C6Uv9FbFhhhEBuyTc2iuKrAFntkJgHNUalAgMBAAGjaTBnMB0GA1Ud
DgQWBBQWFH/Mo48EgyitMXb19vlsyYly/TAfBgNVHSMEGDAWgBQWFH/Mo48Egyit
MXb19vlsyYly/TAPBgNVHRMBAf8EBTADAQH/MBQGA1UdEQQNMAuCCWxvY2FsaG9z
dDANBgkqhkiG9w0BAQsFAAOCAQEAosc+rYMk07zat+88WB/7rGZFE0/jwOuK4Pqe
nXGgdm+nx6QdGF369vODOyuFb6nWM2hte6wBrEWM0va4YotiAqjrhoCch1Ko4c9G
XzaTgT0aZWrIXPZKOxkz0kc7l0OjJAj5lShdTO93gaEA7OG/vzJLIG9cB0643J+D
q5al4hVZEfqvhL3vViD14fVHydk7yr+/Ki3xlCp/MG+mIoYFLkNlw8rqbgpAPQBs
dcHB3nLAuHg/2xg16ro491EMeR66XgpOYXqoUa7bAc+bCwMCt4fBM9/r3P8f/vRe
WUgAIHsK4aVjx4JhKQkZoOedkL8FbWyB5EGTJWfPhJx4s1FQUA==
-----END CERTIFICATE-----
`;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

if (process.env.ANIDL_HTTP2_FIXTURE_CHILD !== '1') {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anidl-http2-'));
	try {
		const caFile = path.join(dir, 'localhost-ca.pem');
		fs.writeFileSync(caFile, cert);
		const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], {
			cwd: root,
			env: { ...process.env, NODE_OPTIONS: '', NODE_TLS_REJECT_UNAUTHORIZED: '1', NODE_EXTRA_CA_CERTS: caFile, ANIDL_HTTP2_FIXTURE_CHILD: '1' },
			stdio: 'inherit',
			timeout: 30000
		});
		if (child.error) throw child.error;
		assert.equal(child.status, 0, `fixture child exited with ${child.status} (${child.signal ?? 'no signal'})`);
	} finally {
		removeFixture(dir);
	}
} else {
	dns.setDefaultResultOrder('ipv4first');
	const require = createRequire(import.meta.url);
	const source = fs.readFileSync(path.join(root, 'modules/module.fetch.ts'), 'utf8');
	const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText;
	const exports = {};
	const module = { exports };
	const argv = {};
	const debugMessages = [];
	const stubs = {
		'./module.cfg-loader': { loadCfg: () => ({ cli: {} }) },
		'./module.app-args': { appArgv: () => argv },
		'./log': { console: { ...output, debug: (message) => debugMessages.push(`[DEBUG] ${format(message)}`) } }
	};
	vm.runInThisContext(`(function(exports, module, require) { ${code}\n})`, { filename: 'module.fetch.ts' })(exports, module, (id) => stubs[id] ?? require(id));
	const { Req, requestPreview } = module.exports;
	const sockets = new Set();
	const servers = [];
	const sessions = new Set();
	const watch = (server) => {
		servers.push(server);
		server.on('connection', (socket) => {
			sockets.add(socket);
			socket.on('close', () => sockets.delete(socket));
		});
		return server;
	};
	const listen = (server) =>
		new Promise((resolve, reject) => {
			server.once('error', reject);
			server.listen(0, '127.0.0.1', () => resolve(server.address().port));
		});
	const h2Requests = [];
	const h2 = watch(http2.createSecureServer({ key, cert }));
	h2.on('session', (session) => {
		sessions.add(session);
		session.on('close', () => sessions.delete(session));
	});
	h2.on('stream', (stream, headers) => {
		let body = '';
		stream.setEncoding('utf8');
		stream.on('data', (chunk) => {
			body += chunk;
		});
		stream.on('end', () => {
			h2Requests.push({ authorization: headers.authorization, body });
			stream.respond({ ':status': 200 });
			stream.end('h2-ok');
		});
	});
	const h1Requests = [];
	const h1Bytes = [];
	const makeH1 = (alpn) => {
		const server = watch(
			https.createServer({ key, cert, ...(alpn ? { ALPNProtocols: ['http/1.1'] } : {}) }, (req, res) => {
				h1Requests.push({ authorization: req.headers.authorization, url: req.url });
				req.resume();
				res.end('h1-ok');
			})
		);
		server.on('secureConnection', (socket) => socket.on('data', (chunk) => h1Bytes.push(chunk.toString())));
		return server;
	};
	const h1 = makeH1(true);
	const noAlpn = makeH1(false);
	const dual = watch(http2.createSecureServer({ key, cert, allowHTTP1: true }, (request, response) => response.end(request.httpVersion)));
	dual.on('session', (session) => {
		sessions.add(session);
		session.on('close', () => sessions.delete(session));
	});
	const connects = [];
	const proxy = watch(http.createServer());
	proxy.on('connect', (req, client, head) => {
		connects.push(req.url);
		const target = new URL(`http://${req.url}`);
		// Reject any target except these loopback fixtures.
		if (!['localhost', '127.0.0.1'].includes(target.hostname) || !allowedPorts.has(Number(target.port))) return client.destroy();
		const upstream = net.connect(Number(target.port), '127.0.0.1', () => {
			client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
			if (head.length) upstream.write(head);
			client.pipe(upstream).pipe(client);
		});
		sockets.add(upstream);
		upstream.on('close', () => sockets.delete(upstream));
		upstream.on('error', () => client.destroy());
		client.on('error', () => upstream.destroy());
	});
	const allowedPorts = new Set();
	try {
		const h2Port = await listen(h2);
		const h1Port = await listen(h1);
		const noAlpnPort = await listen(noAlpn);
		const dualPort = await listen(dual);
		const proxyPort = await listen(proxy);
		for (const port of [h2Port, h1Port, noAlpnPort, dualPort]) allowedPorts.add(port);
		const url = (port, hostname = 'localhost') => `https://${hostname}:${port}/synthetic`;
		const auth = {
			requireHttp2: true,
			method: 'POST',
			headers: { authorization: 'Bearer synthetic-auth' },
			body: 'synthetic-body',
			quietErrors: true,
			signal: AbortSignal.timeout(4000)
		};
		const req = new Req();
		let result = await req.getData(url(h2Port), auth);
		assert.equal(result.ok, true, 'direct strict H2 succeeds');
		assert.equal(await result.res.text(), 'h2-ok');
		assert.deepEqual(h2Requests, [{ authorization: 'Bearer synthetic-auth', body: 'synthetic-body' }]);
		for (const [label, port] of [
			['H1 ALPN', h1Port],
			['no ALPN', noAlpnPort]
		]) {
			const count = h1Bytes.length;
			result = await req.getData(url(port), { ...auth, signal: AbortSignal.timeout(4000) });
			assert.equal(result.ok, false, `direct strict ${label} rejected`);
			assert.equal(h1Bytes.length, count, `direct strict ${label} sent no HTTP bytes`);
		}
		result = await req.getData(url(h2Port, '127.0.0.1'), { ...auth, signal: AbortSignal.timeout(4000) });
		assert.equal(result.ok, false, 'strict H2 verifies hostname against certificate');
		assert.equal(h2Requests.length, 1, 'invalid certificate did not deliver credentials');
		result = await req.getData(url(h1Port), { quietErrors: true, signal: AbortSignal.timeout(4000) });
		assert.equal(result.ok, true, 'ordinary direct H1 works');
		assert.equal(await result.res.text(), 'h1-ok');
		argv.proxy = `http://127.0.0.1:${proxyPort}`;
		result = await req.getData(url(h2Port), { ...auth, useProxy: true, signal: AbortSignal.timeout(4000) });
		assert.equal(result.ok, true, 'proxied strict H2 succeeds');
		assert.equal(await result.res.text(), 'h2-ok');
		assert.equal(h2Requests.length, 2);
		assert.deepEqual(h2Requests[1], { authorization: 'Bearer synthetic-auth', body: 'synthetic-body' });
		result = await req.getData(url(h2Port, '127.0.0.1'), { ...auth, useProxy: true, signal: AbortSignal.timeout(4000) });
		assert.equal(result.ok, false, 'proxied strict H2 verifies hostname against certificate');
		assert.equal(h2Requests.length, 2, 'proxied invalid certificate did not deliver credentials');
		for (const [label, port] of [
			['H1 ALPN', h1Port],
			['no ALPN', noAlpnPort]
		]) {
			const count = h1Bytes.length;
			result = await req.getData(url(port), { ...auth, useProxy: true, signal: AbortSignal.timeout(4000) });
			assert.equal(result.ok, false, `proxied strict ${label} rejected`);
			assert.equal(h1Bytes.length, count, `proxied strict ${label} sent no HTTP bytes`);
		}
		result = await req.getData(url(h1Port), { useProxy: true, quietErrors: true, signal: AbortSignal.timeout(4000) });
		assert.equal(result.ok, true, 'ordinary proxied H1 works');
		assert.equal(await result.res.text(), 'h1-ok');
		assert.equal(h1Requests.length, 2, 'only ordinary H1 requests reached responder');
		assert(h1Requests.every((request) => request.authorization === undefined));
		for (const useProxy of [false, true]) {
			for (const [options, expected] of [
				[{ mediaHttp1: true }, '1.1'],
				[{}, '2.0'],
				[{ mediaHttp1: true, requireHttp2: true }, '2.0'],
				[{ mediaHttp1: true, method: 'POST' }, '2.0']
			]) {
				const result = await req.getData(url(dualPort), { ...options, useProxy, signal: AbortSignal.timeout(4000) });
				assert.equal(result.ok, true);
				assert.equal(await result.res.text(), expected);
			}
			const untrusted = await req.getData(url(dualPort, '127.0.0.1'), { mediaHttp1: true, useProxy, quietErrors: true, signal: AbortSignal.timeout(4000) });
			assert.equal(untrusted.ok, false, 'media verifies the TLS hostname');
		}
		assert(
			connects.includes(`localhost:${h2Port}`) && connects.includes(`localhost:${h1Port}`) && connects.includes(`localhost:${noAlpnPort}`),
			'proxy exercised all three target protocols'
		);
		Object.assign(argv, { debug: true, service: 'crunchy', offlineLic: true });
		const traceReq = new Req();
		const traced = await traceReq.getData(`https://localhost:${h2Port}/playback/v1/token/synthetic-content/synthetic-session?sig=synthetic-signature`, {
			...auth,
			quietDebug: true,
			signal: AbortSignal.timeout(4000)
		});
		assert.equal(await traced.res.text(), 'h2-ok');
		assert.equal(debugMessages.length, 2);
		const id = debugMessages[0].match(/^\[DEBUG\] \[HTTP #(\d+)\]/)?.[1];
		assert(id);
		assert.match(debugMessages[0], /POST .*synthetic-content\/\[redacted\].*HTTP\/2 required/);
		assert(debugMessages[1].startsWith(`[DEBUG] [HTTP #${id}] ← HTTP 200`));
		assert(debugMessages.every((line) => !/synthetic-(?:session|signature|auth|body)/.test(line)));
		debugMessages.length = 0;
		const ordinary = await traceReq.getData(url(h1Port), { signal: AbortSignal.timeout(4000) });
		assert.equal(await ordinary.res.text(), 'h1-ok');
		assert(
			debugMessages.some((line) => line.includes('FETCH OPTIONS')),
			'experimental debug preserves the legacy fetch dump'
		);
		assert(debugMessages.some((line) => line.includes('← HTTP 200')));
		debugMessages.length = 0;
		const bulk = await traceReq.getData(url(h1Port), { traceHttp: false, signal: AbortSignal.timeout(4000) });
		assert.equal(await bulk.res.text(), 'h1-ok');
		assert(
			debugMessages.some((line) => line.includes('FETCH OPTIONS')),
			'routine requests retain normal debug output'
		);
		assert(!debugMessages.some((line) => line.includes('[HTTP #')), 'routine requests opt out of extra numbered traces');
		debugMessages.length = 0;
		assert.equal((await traceReq.getData('http://localhost/synthetic', auth)).ok, false);
		assert(debugMessages.some((line) => line.includes('blocked before dispatch')));
		debugMessages.length = 0;
		argv.offlineLic = false;
		for (const quietDebug of [true, false]) {
			const standalone = await traceReq.getData(`https://localhost:${h2Port}/v1/token/fixture-content/opaque%2Fsynthetic-session?quality=1080&variant=en`, {
				method: 'DELETE',
				quietDebug,
				traceHttp: true,
				headers: {
					Authorization: 'Bearer synthetic-auth',
					Cookie: 'cookie=synthetic-cookie',
					'User-Agent': 'FixtureAndroidTV/1'
				},
				signal: AbortSignal.timeout(4000)
			});
			assert.equal(standalone.ok, true);
			await standalone.res.text();
			const traces = debugMessages.filter((line) => line.includes('[HTTP #'));
			assert.equal(traces.length, 2);
			assert.equal(
				debugMessages.some((line) => line.includes('FETCH OPTIONS')),
				!quietDebug
			);
			assert(traces[0].includes('/v1/token/fixture-content/opaque%2Fsynthetic-session?quality=1080&variant=en'));
			assert.match(traces[0], /user-agent: FixtureAndroidTV\/1/);
			assert.match(traces[1], /← HTTP 200/);
			assert(traces.every((line) => !/synthetic-(?:auth|cookie)/.test(line)));
			debugMessages.length = 0;
		}
		assert.equal((await traceReq.getData('http://localhost/synthetic', auth)).ok, false);
		assert.equal(debugMessages.length, 0, 'the experimental trace requires both flags');
		const playback = `https://localhost:${h2Port}/v3/fixture/video/play?queue=0`;
		const cleanup = `https://localhost:${h2Port}/v1/token/fixture/temporary-token`;
		const closeOptions = { method: 'DELETE', headers: { 'User-Agent': 'FixturePhone/1' }, redirect: 'manual', quietDebug: true, debugMethodAndHeaders: true };
		for (const dryRun of [false, true]) {
			argv.dryRun = dryRun;
			argv.offlineLic = false;
			const res = await traceReq.getData(playback, { quietDebug: true, traceHttp: true });
			assert.equal(await res.res.text(), 'h2-ok');
			assert.equal(debugMessages.length, 2);
			assert(debugMessages[0].includes(`→ GET ${playback} `));
			assert.match(debugMessages[1], /← HTTP 200.*\(\d+ ms\)/);
			assert(debugMessages.every((line) => line.includes('[Dry-Run]') === dryRun));
			debugMessages.length = 0;
			for (const offlineLic of [false, true]) {
				argv.offlineLic = offlineLic;
				const closed = await traceReq.getData(cleanup, closeOptions);
				assert.equal(await closed.res.text(), 'h2-ok');
				const marker = debugMessages.findIndex((line) => line.includes('FETCH OPTIONS:'));
				assert(marker >= 0);
				assert.equal(debugMessages.length, offlineLic ? 4 : 2, 'one options dump plus the existing offline request and response');
				assert.equal(debugMessages[marker].includes('[Dry-Run]'), dryRun);
				assert.match(debugMessages[marker + 1], /method: 'DELETE'/);
				assert.match(debugMessages[marker + 1], /FixturePhone\/1/);
				assert.doesNotMatch(debugMessages[marker + 1], /redirect|signal/);
				assert(!debugMessages.some((line) => line.includes('temporary-token')));
				debugMessages.length = 0;
			}
		}
		// Programmatic previews and downloads can use the same client with conflicting CLI defaults.
		await Promise.all(
			[true, false].map((dryRun) =>
				requestPreview.run(dryRun, async () => {
					await Promise.resolve();
					const target = playback + '&preview=' + dryRun;
					const result = await traceReq.getData(target, { quietDebug: true, traceHttp: true, debugMethodAndHeaders: true, headers: closeOptions.headers });
					assert.equal(await result.res.text(), 'h2-ok');
					const index = debugMessages.findIndex((line) => line.includes(target));
					assert(index >= 0);
					assert.equal(debugMessages[index].includes('[Dry-Run]'), dryRun);
					assert.equal(debugMessages[index + 1].includes('[Dry-Run]'), dryRun);
					assert.match(debugMessages[index + 2], /method: 'GET'/);
					assert.match(debugMessages[index + 2], /FixturePhone/);
					const tag = debugMessages[index].match(/\[HTTP #\d+\]/)[0];
					assert.equal(debugMessages.find((line) => line.includes(tag + ' ←')).includes('[Dry-Run]'), dryRun);
				})
			)
		);
		assert.equal(requestPreview.getStore(), undefined);
		debugMessages.length = 0;
		assert.equal((await traceReq.getData('http://localhost/synthetic', auth)).ok, false);
		assert.equal(debugMessages.length, 1);
		assert.match(debugMessages[0], /\[Dry-Run\] Request blocked before dispatch/);
		debugMessages.length = 0;
		argv.debug = false;
		const quiet = new Req();
		await (await quiet.getData(cleanup, closeOptions)).res.text();
		await (await quiet.getData(playback, { traceHttp: true })).res.text();
		assert.equal(debugMessages.length, 0, 'request diagnostics require debug even in previews');
		output.log('ok - strict HTTP/2 auth and HTTP/1.1 media transport, direct and CONNECT');
	} finally {
		for (const session of sessions) session.destroy();
		for (const socket of sockets) socket.destroy();
		await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
	}
}
