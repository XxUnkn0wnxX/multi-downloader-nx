import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import output from 'node:console';
import { createCipheriv } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import fileSystem from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { setImmediate, setTimeout } from 'node:timers';
import { fileURLToPath, URL } from 'node:url';
import vm from 'node:vm';
import ts from 'typescript';
import { removeFixture } from './fixture-files.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const { AbortController, Response } = globalThis;
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'anidl-aria2-test-'));
const logs = [];
const jobs = [];
const nativeRequests = [];
let failOn;
let proxyAll = false;
let failPartWrite = 0;
let shortWrites = 0;
let failRollback = false;
let failUnlink = false;
let fixedUUID;
const fsWaits = [];
const encrypted = new Map();

function compile(name, dependencies, globals = {}) {
	const file = path.join(root, 'modules', name);
	const { outputText } = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
		compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true }
	});
	const module = { exports: {} };
	vm.runInNewContext(
		outputText,
		{ module, exports: module.exports, require: (id) => dependencies[id] ?? require(id), Buffer, URL, process, setTimeout, ...globals },
		{ filename: file }
	);
	return module.exports;
}

const body = (uri) => Buffer.from(`${new URL(uri).pathname.slice(1)}|`);
const childProcess = {
	execFile(executable, _args, _options, reply) {
		const help = ' -i, --input-file=FILE\n -x, --max-connection-per-server=NUM\n --stop-with-process=PID\n --check-certificate[=true|false]\n --follow-metalink=true|false\n';
		reply(null, executable === 'unsupported-fixture' ? '' : help);
	},
	spawn(_executable, args, options) {
		assert.deepEqual(Array.from(options.stdio), ['pipe', 'ignore', 'ignore']);
		assert(!args.some((arg) => arg.includes('private-fixture-query')));
		const dir = args.find((arg) => arg.startsWith('--dir=')).slice('--dir='.length);
		const child = new EventEmitter();
		child.stdin = {
			on() {},
			end(input) {
				const lines = input.trimEnd().split('\n');
				const items = [];
				for (let index = 0; index < lines.length; index += 2) items.push({ uri: lines[index], name: lines[index + 1].trim().slice(4) });
				jobs.push({ args, dir, urls: items.map(({ uri }) => uri) });
				let code = 0;
				for (const item of items.reverse()) {
					fs.writeFileSync(path.join(dir, item.name), body(item.uri));
					if (new URL(item.uri).pathname === failOn) {
						code = 7;
						break;
					}
				}
				setImmediate(() => child.emit('close', code));
			}
		};
		return child;
	}
};

const aria2 = compile('module.aria2.ts', { 'node:child_process': childProcess });
const { parseHlsTransferPlaylist } = compile('module.crunchy-manifests.ts', {
	'./module.transform-mpd': {},
	'./module.crunchy-video-catalog': {},
	'./log': { console: output }
});
const { default: Download } = compile(
	'hls-download.ts',
	{
		crypto: { ...require('node:crypto'), randomUUID: () => fixedUUID ?? require('node:crypto').randomUUID() },
		'fs/promises': {
			...fileSystem,
			async open(file, flags) {
				const handle = await fileSystem.open(file, flags);
				return {
					stat: () => handle.stat(),
					sync: () => handle.sync(),
					close: () => handle.close(),
					async truncate(bytes) {
						if (failRollback) throw new Error('fixture disk failure during rollback');
						await handle.truncate(bytes);
					},
					async write(buffer, offset, length, position) {
						if (failPartWrite > 0 && buffer.toString() === '3|') {
							failPartWrite--;
							await handle.write(buffer, offset, 1, position);
							throw new Error('fixture disk failure after partial write');
						}
						if (shortWrites > 0 && length > 1) {
							shortWrites--;
							return handle.write(buffer, offset, 1, position);
						}
						return handle.write(buffer, offset, length, position);
					}
				};
			},
			async unlink(file) {
				if (failUnlink && file.endsWith('.resume')) throw Object.assign(new Error('fixture checkpoint is locked'), { code: 'EBUSY' });
				await fileSystem.unlink(file);
			}
		},
		'./module.aria2': aria2,
		'./module.fetch': {
			startHttpTrace() {
				throw new Error('Routine aria2 queue items should not emit automatic numbered traces');
			},
			Req: class {
				get argv() {
					return { proxyAll };
				}
				get experimentalHttpTrace() {
					return true;
				}
				async getData(uri, options) {
					nativeRequests.push({ uri, headers: options.headers, mediaHttp1: options.mediaHttp1, traceHttp: options.traceHttp });
					const name = new URL(uri).pathname;
					if (name === failOn) {
						const res = new Response(null, { status: 503, statusText: 'Service Unavailable' });
						return { ok: false, res, error: { res } };
					}
					return { ok: true, res: new Response(encrypted.get(name) ?? body(uri)) };
				}
			}
		},
		'./log': { console: Object.fromEntries(['info', 'error', 'warn'].map((level) => [level, (...lines) => logs.push(lines.join(' '))])) },
		'./module.helper': { formatTime: () => '', question: async () => 'n' }
	},
	{
		setTimeout: (callback, delay) => {
			fsWaits.push(delay);
			setImmediate(callback);
		}
	}
);

const uri = (segment) => `https://media.example.invalid/${segment}?signed=private-fixture-query`;
const playlist = { segments: Array.from({ length: 5 }, (_, index) => ({ uri: uri(index), ...(index === 0 ? { map: { uri: uri('init') } } : {}) })) };
const suppliedUserAgent = 'AniDL synthetic media client/1.0';
const download = (output, options) => new Download({ output, threads: 2, aria2c: 'aria2-fixture', m3u8json: playlist, mediaHttp1: true, ...options }).download();
const receipt = (output) => JSON.parse(fs.readFileSync(`${output}.resume`, 'utf8'));

try {
	const install = path.join(work, 'installation');
	const pathBin = path.join(work, 'path-tools');
	const shadow = path.join(work, 'first-path-entry');
	const searchPath = [shadow, pathBin].join(path.delimiter);
	const toolEnv = { PATH: searchPath, Path: searchPath, PATHEXT: process.env.PATHEXT ?? '' };
	const makeTool = (filename) => {
		fs.mkdirSync(path.dirname(filename), { recursive: true });
		fs.writeFileSync(filename, 'synthetic tool', { mode: 0o755 });
		return filename;
	};
	const { loadBinCfg } = compile(
		'module.cfg-loader.ts',
		{
			'./module.log-mask': { registerLogCredentials() {} },
			'./module.working-dir': { applicationDir: install, workingDir: work, cfgDir: path.join(work, 'config'), ensureDataRoot() {} },
			'./log': { console: output },
			'./module.crunchy-session-store': {},
			lookpath: { lookpath: (candidate) => require('lookpath').lookpath(candidate, { env: toolEnv }) }
		},
		{ process: { env: { PATH: searchPath }, platform: process.platform } }
	);
	const binConfig = path.join(work, 'config', 'bin-path.yml');
	fs.mkdirSync(path.dirname(binConfig));
	const ext = process.platform === 'win32' ? '.exe' : '';
	const defaults = {
		ffmpeg: `ffmpeg${ext}`,
		mkvmerge: `mkvmerge${ext}`,
		mp4decrypt: `mp4decrypt${ext}`,
		aria2c: `aria2c${ext}`,
		shaka: `shaka-packager${ext}`
	};
	fs.mkdirSync(path.join(shadow, defaults.shaka), { recursive: true });
	const pathTools = Object.fromEntries(Object.entries(defaults).map(([key, name]) => [key, makeTool(path.join(pathBin, name))]));
	for (const source of ['{}\n', '', '# Discover all tools automatically.\n']) {
		fs.writeFileSync(binConfig, source);
		assert.deepEqual({ ...(await loadBinCfg()) }, pathTools);
	}
	fs.writeFileSync(binConfig, 'aria2c: ""\nshaka: "tools/custom-shaka"\n');
	const customShaka = makeTool(path.join(work, 'tools', 'custom-shaka'));
	assert.deepEqual({ ...(await loadBinCfg()) }, { ...pathTools, aria2c: undefined, shaka: customShaka });
	const rootTool = path.join(work, 'bin', defaults.ffmpeg);
	const installedTool = path.join(install, defaults.mkvmerge);
	const rootShaka = path.join(work, 'bin', defaults.shaka);
	fs.unlinkSync(pathTools.ffmpeg);
	fs.unlinkSync(pathTools.mkvmerge);
	makeTool(rootTool);
	makeTool(installedTool);
	makeTool(rootShaka);
	fs.mkdirSync(path.join(work, 'bin', defaults.mkvmerge)); // A tools directory is not an executable.
	fs.writeFileSync(binConfig, '{}\n');
	const resolved = await loadBinCfg();
	assert.equal(resolved.ffmpeg, rootTool);
	assert.equal(resolved.mkvmerge, installedTool);
	assert.equal(resolved.shaka, pathTools.shaka, 'PATH wins even with a matching tool in bin/');
	fs.writeFileSync(binConfig, `shaka: 'bin/${defaults.shaka}'\n`);
	assert.equal((await loadBinCfg()).shaka, rootShaka, 'an explicit configured path wins over PATH');
	const nativeShaka = `packager${ext}`;
	const pathNativeShaka = makeTool(path.join(pathBin, nativeShaka));
	fs.writeFileSync(binConfig, '{}\n');
	assert.equal((await loadBinCfg()).shaka, pathTools.shaka, 'the existing Shaka name wins when both names are on PATH');
	fs.unlinkSync(pathTools.shaka);
	assert.equal((await loadBinCfg()).shaka, pathNativeShaka, 'the native packager name on PATH wins over the data-root tool');
	fs.writeFileSync(binConfig, `shaka: 'bin/${defaults.shaka}'\n`);
	assert.equal((await loadBinCfg()).shaka, rootShaka, 'an explicit Shaka path still wins over the native name on PATH');
	fs.writeFileSync(binConfig, 'shaka: ""\n');
	assert.equal((await loadBinCfg()).shaka, undefined, 'an empty setting disables both Shaka names');
	fs.writeFileSync(binConfig, '{}\n');
	fs.unlinkSync(pathNativeShaka);
	const rootNativeShaka = makeTool(path.join(work, 'bin', nativeShaka));
	const installedShaka = makeTool(path.join(install, defaults.shaka));
	assert.equal((await loadBinCfg()).shaka, rootShaka, 'the existing name wins when both names are in the data root');
	fs.unlinkSync(rootShaka);
	assert.equal((await loadBinCfg()).shaka, rootNativeShaka, 'the native name in the data root wins over the installation tool');
	fs.unlinkSync(rootNativeShaka);
	assert.equal((await loadBinCfg()).shaka, installedShaka);
	fs.unlinkSync(installedShaka);
	const installedNativeShaka = makeTool(path.join(install, nativeShaka));
	assert.equal((await loadBinCfg()).shaka, installedNativeShaka, 'the native name is detected beside the executable');

	assert.equal(aria2.isAria2Url(uri(0)), true);
	for (const invalid of ['file:///test', 'https://user:pass@media.example.invalid/a', `${uri(0)}\n  out=unsafe`, `${uri(0)}\t${uri(1)}`]) {
		assert.equal(aria2.isAria2Url(invalid), false);
	}
	const scopedRequests = [];
	const observedMedia = [];
	const redirectedMedia = 'https://redirect.example.invalid/audio/main/frfr/0?fixture=destination';
	const observeMediaRequest = (event) => {
		observedMedia.push(event);
		if (event.part === 'initialization') throw new Error('a diagnostic callback must not interrupt a transfer');
	};
	const proxied = {
		argv: { proxyAll: true },
		async getData(target, options) {
			scopedRequests.push({ target, headers: options.headers });
			const redirect = target === uri(0);
			const res = new Response(body(target), { status: 206 });
			Object.defineProperties(res, {
				url: { value: redirect ? redirectedMedia : target },
				redirected: { value: redirect }
			});
			return { ok: true, res };
		}
	};
	const direct = {
		argv: { proxyAll: false },
		async getData() {
			throw new Error('An aria2-eligible transfer should not use the native client');
		}
	};
	const jobCount = jobs.length;
	const nativeCount = nativeRequests.length;
	const logCount = logs.length;
	const [proxiedResult, directResult] = await Promise.all([
		download(path.join(work, 'provider-proxy.m4s'), { request: proxied, userAgent: 'proxy-fixture', observeMediaRequest }),
		download(path.join(work, 'provider-direct.m4s'), { request: direct, userAgent: 'direct-fixture', observeMediaRequest })
	]);
	assert.equal(proxiedResult.ok, true);
	assert.equal(directResult.ok, true);
	const transferLogs = logs.slice(logCount);
	assert.equal(transferLogs.filter((line) => line === 'Downloading track initialization data (codec & container metadata)...').length, 2);
	assert.equal(transferLogs.filter((line) => line === 'Track initialization data saved.').length, 2);
	assert.equal(transferLogs.filter((line) => line === 'Downloader: aria2c').length, 1);
	assert.equal(scopedRequests.length, 6, 'proxied provider sends initialization and media through its own request');
	assert(scopedRequests.every(({ headers }) => headers['User-Agent'] === 'proxy-fixture'));
	assert.equal(nativeRequests.length, nativeCount, 'the shared request client is not used');
	for (const backend of ['native', 'aria2c']) {
		const events = observedMedia.filter((event) => event.backend === backend);
		assert.equal(events.length, 6);
		assert.equal(events[0].part, 'initialization');
		assert.equal(events[0].url, uri('init'));
		assert(events.slice(1).every((event) => event.part === 'media'));
		assert.deepEqual(
			events
				.slice(1)
				.map((event) => event.url)
				.sort(),
			playlist.segments.map((segment) => segment.uri).sort()
		);
	}
	const observedRedirect = observedMedia.find((event) => event.backend === 'native' && event.url === uri(0));
	assert.equal(observedRedirect.response.url, redirectedMedia);
	assert.equal(observedRedirect.response.status, 206);
	assert.equal(observedRedirect.response.redirected, true);
	assert(observedMedia.filter((event) => event.backend === 'aria2c').every((event) => event.response === undefined));
	assert(
		jobs.slice(jobCount).every(({ args }) => args.includes('--user-agent=direct-fixture')),
		'only the direct provider may use aria2'
	);
	jobs.length = jobCount;
	const track = path.join(work, 'track.m4s');
	failOn = '/4';
	assert.equal((await download(track, { userAgent: suppliedUserAgent })).ok, false);
	assert.equal(fs.readFileSync(track, 'utf8'), 'init|0|1|2|3|');
	const { playlist: identity, ...checkpoint } = receipt(track);
	assert.match(identity, /^[a-f0-9]{64}$/);
	assert.deepEqual(checkpoint, { completed: 4, total: 5, bytes: 13 });
	assert.deepEqual(
		jobs.map(({ urls }) => urls.length),
		[1, 4, 1]
	);
	assert(jobs.slice(0, 3).every(({ args }) => args.includes(`--user-agent=${suppliedUserAgent}`)));
	assert.deepEqual(jobs[0].urls, [uri('init')], 'aria2 applies the supplied User-Agent to initialization media');
	assert.deepEqual(jobs[1].urls, [uri(0), uri(1), uri(2), uri(3)], 'aria2 applies the supplied User-Agent to media parts');
	assert(jobs[1].args.includes('--max-concurrent-downloads=2'));
	assert(jobs[1].args.includes('--max-tries=10'));
	assert(jobs[1].args.includes('--retry-wait=1'));
	assert(jobs[1].args.includes('--split=4'));
	assert(jobs[1].args.includes('--max-connection-per-server=4'));
	assert(jobs[1].args.includes('--follow-metalink=false'));
	assert(!jobs[1].args.some((arg) => arg.startsWith('--follow-torrent')));
	assert.equal(nativeRequests.length, 0);
	assert(!logs.some((line) => line.includes('private-fixture-query')));
	assert(jobs.every(({ dir }) => path.dirname(dir) === path.dirname(track)));
	assert(jobs.every(({ dir }) => !fs.existsSync(dir)));
	const otherQuality = {
		segments: playlist.segments.map((segment) => ({ ...segment, uri: segment.uri + '&quality=other' }))
	};
	assert.equal((await download(track, { m3u8json: otherQuality, override: 'c' })).ok, false);
	assert.equal(fs.readFileSync(track, 'utf8'), 'init|0|1|2|3|');
	assert.equal(receipt(track).playlist, identity);
	fs.appendFileSync(track, 'uncommitted tail');
	failOn = undefined;
	assert.equal((await download(track, { aria2Threads: 16 })).ok, true);
	assert.deepEqual(jobs.at(-1).urls, [uri(4)]);
	assert(jobs.at(-1).args.includes('--split=16'));
	assert.equal(fs.readFileSync(track, 'utf8'), 'init|0|1|2|3|4|');
	assert(!fs.existsSync(`${track}.resume`));

	const legacy = path.join(work, 'legacy.m4s');
	fs.writeFileSync(legacy, 'init|');
	fs.writeFileSync(`${legacy}.resume`, JSON.stringify({ completed: 0, total: 5 }));
	assert.equal((await download(legacy, { override: 'c' })).ok, false);
	assert.equal(fs.readFileSync(legacy, 'utf8'), 'init|');
	assert.equal((await download(legacy, { override: 'y' })).ok, true);
	assert.equal(fs.readFileSync(legacy, 'utf8'), 'init|0|1|2|3|4|');

	const signed = (signature) => ({
		segments: playlist.segments.map((segment) => ({
			...segment,
			uri: segment.uri + `&Policy=policy&Signature=${signature}&Key-Pair-Id=fixture-key`
		}))
	});
	const complete = path.join(work, 'complete');
	failUnlink = true;
	assert.equal((await download(complete, { m3u8json: signed('original') })).ok, false);
	const completeMedia = fs.readFileSync(complete);
	assert.equal(completeMedia.toString(), 'init|0|1|2|3|4|');
	const completeReceipt = fs.readFileSync(`${complete}.resume`);
	const countBefore = jobs.length;
	const nativeBefore = nativeRequests.length;
	assert.equal(receipt(complete).completed, 5);
	const retry = await download(complete, { aria2c: undefined, m3u8json: signed('rotated'), override: 'y' });
	assert.equal(retry.ok, false);
	assert.equal(retry.parts.completed, 5);
	assert.deepEqual(fs.readFileSync(complete), completeMedia);
	assert.deepEqual(fs.readFileSync(`${complete}.resume`), completeReceipt);
	failUnlink = false;
	assert.equal((await download(complete, { m3u8json: otherQuality, override: 'c' })).ok, false);
	assert.equal((await download(complete, { m3u8json: signed('rotated') })).ok, true);
	assert.deepEqual(fs.readFileSync(complete), completeMedia);
	assert(!fs.existsSync(`${complete}.resume`));
	assert.equal(jobs.length, countBefore);
	assert.equal(nativeRequests.length, nativeBefore);

	const cleared = path.join(work, 'already-cleared');
	const result = await download(cleared, {
		callback({ cur, total }) {
			if (cur === total) fs.unlinkSync(`${cleared}.resume`);
		}
	});
	assert.equal(result.ok, true);
	assert.equal(result.parts.completed, 5);
	assert.deepEqual(fs.readFileSync(cleared), completeMedia);

	for (const [native, rollbackFails, failures] of [
		[false, false, 1],
		[false, true, 1],
		[true, false, 3],
		[true, true, 1]
	]) {
		const file = path.join(work, `interruption-${native}-${rollbackFails}`);
		const beforeJobs = jobs.length;
		failPartWrite = failures;
		failRollback = rollbackFails;
		fsWaits.length = 0;
		assert.equal((await download(file, { aria2c: native ? undefined : 'aria2-fixture', fsRetryTime: 123 })).ok, failures === 1 && !rollbackFails);
		assert.deepEqual(fsWaits, rollbackFails ? [] : Array(failures === 1 ? 1 : 2).fill(123));
		if (rollbackFails || native) {
			assert.equal(receipt(file).completed, native ? 2 : 0);
			assert.equal(fs.readFileSync(file, 'utf8'), rollbackFails ? 'init|0|1|2|3' : 'init|0|1|');
			failRollback = false;
			assert.equal((await download(file, native && rollbackFails ? { aria2c: undefined } : {})).ok, true);
			assert.equal(fs.readFileSync(file, 'utf8'), 'init|0|1|2|3|4|');
		} else {
			assert.equal(jobs.length - beforeJobs, 3);
			assert.equal(fs.readFileSync(file, 'utf8'), 'init|0|1|2|3|4|');
		}
	}

	shortWrites = 1;
	const shortWriteFile = path.join(work, 'short-write');
	assert.equal((await download(shortWriteFile, { aria2c: undefined })).ok, true);
	assert.equal(shortWrites, 0);
	assert.equal(fs.readFileSync(shortWriteFile, 'utf8'), 'init|0|1|2|3|4|');

	const key = Buffer.alloc(16, 5);
	const mediaSequence = 1234;
	encrypted.set('/key', key);
	const aesPlaylist = {
		mediaSequence,
		segments: ['aes0', 'aes1'].map((name, index) => {
			const iv = Buffer.alloc(16);
			iv.writeBigUInt64BE(BigInt(mediaSequence + index), 8);
			const cipher = createCipheriv('aes-128-cbc', key, iv);
			encrypted.set('/' + name, Buffer.concat([cipher.update(name + ' authenticated test bytes'), cipher.final()]));
			return { uri: uri(name), key: { uri: uri('key') } };
		})
	};
	const interrupted = path.join(work, 'encrypted-interrupted');
	const uninterrupted = path.join(work, 'encrypted-uninterrupted');
	failOn = '/aes1';
	const encryptedOptions = { threads: 1, retries: 1, m3u8json: aesPlaylist, userAgent: suppliedUserAgent };
	assert.equal((await download(interrupted, encryptedOptions)).ok, false);
	assert.equal(receipt(interrupted).completed, 1);
	failOn = undefined;
	assert.equal((await download(interrupted, encryptedOptions)).ok, true);
	assert.equal((await download(uninterrupted, encryptedOptions)).ok, true);
	assert.equal(fs.readFileSync(interrupted, 'utf8'), 'aes0 authenticated test bytesaes1 authenticated test bytes');
	assert.deepEqual(fs.readFileSync(interrupted), fs.readFileSync(uninterrupted));
	assert(nativeRequests.some(({ uri: requestUri, mediaHttp1 }) => new URL(requestUri).pathname === '/key' && !mediaHttp1));
	assert(
		nativeRequests.some(({ uri: requestUri, traceHttp }) => new URL(requestUri).pathname === '/key' && traceHttp === undefined),
		'special requests retain default tracing'
	);
	assert(
		nativeRequests
			.filter(({ uri: requestUri }) => new URL(requestUri).pathname === '/key')
			.every(({ headers }) => headers['User-Agent'] === suppliedUserAgent && !headers.Authorization)
	);
	assert(nativeRequests.some(({ uri: requestUri, mediaHttp1 }) => new URL(requestUri).pathname === '/aes0' && mediaHttp1));
	const parsedAes = parseHlsTransferPlaylist(
		'#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:1234\n#EXT-X-KEY:METHOD=AES-128,URI="key"\n#EXTINF:4,\naes0\n#EXTINF:4,\naes1\n#EXT-X-ENDLIST\n',
		'https://media.example.invalid/master.m3u8'
	);
	const parsedAesOutput = path.join(work, 'parsed-hls-encrypted');
	assert.equal((await download(parsedAesOutput, { aria2c: undefined, m3u8json: parsedAes, threads: 1 })).ok, true);
	assert.equal(fs.readFileSync(parsedAesOutput, 'utf8'), 'aes0 authenticated test bytesaes1 authenticated test bytes');

	const started = jobs.length;
	for (const [name, options] of [
		['range', { m3u8json: { segments: [{ uri: uri(0), byterange: { offset: 5, length: 7 } }] } }],
		['missing-binary', { aria2c: undefined }],
		['incompatible-binary', { aria2c: 'unsupported-fixture' }],
		['proxy-all', {}]
	]) {
		proxyAll = name === 'proxy-all';
		assert.equal((await download(path.join(work, name), options)).ok, true);
		assert.equal(jobs.length, started);
	}
	assert.deepEqual(
		nativeRequests.filter(({ headers }) => headers.Range).map(({ headers }) => headers.Range),
		['bytes=5-11']
	);

	assert(nativeRequests.some(({ uri: requestUri, mediaHttp1 }) => new URL(requestUri).pathname === '/init' && mediaHttp1));
	assert(nativeRequests.some(({ headers, mediaHttp1 }) => headers.Range === 'bytes=5-11' && mediaHttp1));
	const defaultStart = nativeRequests.length;
	assert.equal((await download(path.join(work, 'default-transport'), { aria2c: undefined, mediaHttp1: false, userAgent: suppliedUserAgent })).ok, true);
	const nativeMedia = nativeRequests.slice(defaultStart);
	assert(nativeMedia.every(({ mediaHttp1 }) => !mediaHttp1));
	assert(
		nativeMedia.every(({ traceHttp }) => traceHttp === false),
		'routine parts opt out of numbered HTTP traces'
	);
	assert(nativeMedia.every(({ headers }) => headers['User-Agent'] === suppliedUserAgent));
	assert(nativeMedia.some(({ uri: requestUri }) => new URL(requestUri).pathname === '/init'));
	assert(nativeMedia.some(({ uri: requestUri }) => new URL(requestUri).pathname === '/0'));

	const http1RetryStart = nativeRequests.length;
	const http1WaitStart = fsWaits.length;
	const failureLogStart = logs.length;
	failOn = '/0';
	const failedSegment = await download(path.join(work, 'http1-segment-retries'), { aria2c: undefined, m3u8json: { segments: [{ uri: uri(0) }] } });
	failOn = undefined;
	assert.equal(failedSegment.ok, false);
	assert.equal(failedSegment.parts.completed, 0);
	assert(
		logs.slice(failureLogStart).some((line) => line.includes('Part') && line.includes('Service Unavailable')),
		'failed parts retain their status diagnostic'
	);
	assert(
		logs.slice(failureLogStart).some((line) => line.includes('Retrying part')),
		'failed parts retain retry diagnostics'
	);
	const retries = nativeRequests.slice(http1RetryStart);
	assert.equal(retries.length, 10);
	assert(retries.every((request) => request.uri === uri(0) && request.mediaHttp1));
	assert.deepEqual(fsWaits.slice(http1WaitStart), Array(9).fill(1000));

	const cancelled = new AbortController();
	cancelled.abort();
	const cancelledFile = path.join(work, 'cancelled-before-start');
	const requestsBeforeCancellation = nativeRequests.length;
	const jobsBeforeCancellation = jobs.length;
	assert.equal((await download(cancelledFile, { signal: cancelled.signal })).ok, false);
	assert.equal(nativeRequests.length, requestsBeforeCancellation);
	assert.equal(jobs.length, jobsBeforeCancellation);
	assert.equal(fs.existsSync(cancelledFile), false);

	const shortened = path.join(work, 'shortened');
	fs.writeFileSync(shortened, 'short');
	fs.writeFileSync(`${shortened}.resume`, JSON.stringify({ completed: 2, total: 5, bytes: 30, playlist: identity }));
	assert.equal((await download(shortened)).ok, false);
	assert.equal(fs.readFileSync(shortened, 'utf8'), 'short');
	assert.equal(jobs.length, started);
	// Exercise the real filesystem at the filename boundary, including the atomic staging file.
	const logger = { console: { warn: (line) => logs.push(line) } };
	const { episodeFileName } = compile('module.filename.ts', {
		'./log': logger,
		'./module.helper': compile('module.helper.ts', { './log': logger })
	});
	const { languages, subsFile } = compile('module.langsData.ts', {});
	const variables = [
		{ name: 'service', type: 'string', replaceWith: 'CR' },
		{ name: 'title', type: 'string', replaceWith: '日'.repeat(90), sanitize: true },
		{ name: 'showTitle', type: 'string', replaceWith: 'Series', sanitize: true },
		{ name: 'season', type: 'number', replaceWith: 2 },
		{ name: 'episode', type: 'number', replaceWith: 11 },
		{ name: 'height', type: 'number', replaceWith: 1080 }
	];
	const names = (template, id = 'EP1', override = [], ccTag = 'CC') => episodeFileName(template, variables, 2, override, { id, ccTag });
	const normal = '[${service}] ${showTitle} - S${season}E${episode} [${height}p]';
	const template = '[${service}] ${showTitle} - S${season}E${episode} - ${title} [WEB-DL ${height}p]';
	const folder = path.join(work, 'folder-'.repeat(9));
	const before = logs.length;
	assert.equal(names(normal).base, '[CR] Series - S02E11 [1080p]');
	assert.equal(names('日'.repeat(69)).base, '日'.repeat(69));
	assert.equal(names(path.join(folder, 'x'.repeat(207))).base, path.join(folder, 'x'.repeat(207)));
	assert.equal(logs.length, before);
	assert.equal(names('日'.repeat(69) + 'x').base, '[CR] EP1 [1080p]');
	assert.equal(names(template, 'EP2', [`showTitle='${'x'.repeat(220)}'`]).base, '[CR] EP2 [WEB-DL 1080p]');
	assert.equal(names('${title}', 'EP3').base, '[CR] EP3 [1080p]');
	assert.equal(names('${episode} - ${title}', 'EP3').base, '[CR] EP3 [1080p]');
	assert.equal(names(template, 'EP4', ["showTitle=''"]).base, '[CR] EP4 [WEB-DL 1080p]');
	assert.equal(names(path.join('${showTitle}', '${episode} - ${title}')).base, path.join('Series', '11'));
	assert.equal(names(path.join(folder, template)).base, path.join(folder, '[CR] Series - S02E11 [WEB-DL 1080p]'));
	assert.equal(names('${title} - ${showTitle} - ${episode}').base, 'Series - 11');
	assert.equal(names('${showTitle}.${episode}.[${title}]').base, 'Series.11');
	assert.equal(names(template, 'EP1', ["title='Short?'"]).base, '[CR] Series - S02E11 - Short？ [WEB-DL 1080p]');
	assert.equal(variables[1].replaceWith, '日'.repeat(90));
	const boundary = names('a'.repeat(207)).base;
	for (const lang of languages) {
		for (const suffix of [`.${lang.name}.audio.m4s.resume`, `.${lang.name}.${lang.cr_locale}.audio.enc.m4s`, subsFile('', '98', lang, true, 'CC', true)]) {
			assert(Buffer.byteLength(boundary + suffix) <= 255, suffix);
		}
	}
	assert.equal(names(boundary, 'EP1', [], 'Captions').base, '[CR] EP1 [1080p]');
	const first = names(template, 'EP1');
	const second = names(template, 'EP2');
	assert.equal(first.base, second.base);
	assert.notEqual(first.media, second.media);
	assert.notEqual(first.track('Spanish', 'es-LA'), first.track('Spanish', 'es-419'));
	assert.equal(names(normal).track('Spanish', 'es-LA'), names(normal).base + '.Spanish');
	const outputs = [
		first.media + '.English.video.ts',
		first.media + '.Japanese.audio.m4s',
		second.media + '.English.video.ts',
		names(template, 'EP3', ["showTitle='Another'"]).media + '.English.video.ts'
	];
	const saved = outputs.map((file) => path.join(work, file));
	proxyAll = false;
	failOn = '/4';
	for (const file of saved) {
		assert.equal((await download(file)).ok, false);
		assert.equal(receipt(file).completed, 4);
	}
	const pending = saved.map((file) => fs.readFileSync(file + '.resume'));
	failOn = undefined;
	for (const [index, file] of saved.entries()) {
		const previous = jobs.length;
		assert.equal((await download(file)).ok, true);
		assert.equal(jobs.length, previous + 1);
		assert.deepEqual(jobs.at(-1).urls, [uri(4)]);
		assert.equal(fs.existsSync(file + '.resume'), false);
		for (let next = index + 1; next < saved.length; next++) {
			assert.deepEqual(fs.readFileSync(saved[next] + '.resume'), pending[next]);
			assert.equal(fs.readFileSync(saved[next], 'utf8'), 'init|0|1|2|3|');
		}
	}
	// A checkpoint in the original format remains usable. No temp file owned by another write can be replaced or removed.
	const prior = path.join(work, 'Series - 11..English.video.ts');
	assert.equal(names('${showTitle} - ${episode} ').track('English'), 'Series - 11 .English');
	fs.writeFileSync(prior, 'init|0|1|2|3|');
	fs.writeFileSync(prior + '.resume', JSON.stringify({ ...checkpoint, playlist: identity }));
	assert.equal((await download(path.join(work, names('${showTitle} - ${episode}.').track('English') + '.video.ts'))).ok, true);
	assert.deepEqual(jobs.at(-1).urls, [uri(4)]);
	const longTrack = path.join(work, boundary + '.English.video.m4s');
	fixedUUID = '00000000-0000-4000-8000-000000000001';
	const occupied = path.join(work, '.anidl.' + fixedUUID + '.tmp');
	fs.writeFileSync(occupied, 'other write');
	assert.equal((await download(longTrack)).ok, false);
	assert.equal(fs.readFileSync(occupied, 'utf8'), 'other write');
	fixedUUID = undefined;
	assert.equal((await download(longTrack)).ok, true);
	assert.equal(fs.readFileSync(longTrack, 'utf8'), 'init|0|1|2|3|4|');
	assert.deepEqual(
		fs.readdirSync(work).filter((name) => name.startsWith('.anidl.') && name.endsWith('.tmp')),
		[path.basename(occupied)]
	);
	output.log('aria2c selection, ordering, concurrency, resume and native fallback passed');
} finally {
	removeFixture(work);
}
