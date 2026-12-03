import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';
import { fileURLToPath, URL, URLSearchParams } from 'node:url';
import vm from 'node:vm';
import output from 'node:console';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('../', import.meta.url));
const helper = path.join(root, 'hidive-api-signin.cjs');
const helperSource = fs.readFileSync(helper, 'utf8');
const moduleSource = ts.transpileModule(fs.readFileSync(path.join(root, 'modules/module.hidive-api-signin.ts'), 'utf8'), {
	compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
}).outputText;
const credentials = { username: 'fixture@example.invalid', password: 'fake & + % password' };

function windowFixture(authenticate) {
	const events = new EventEmitter();
	const child = new EventEmitter();
	child.kill = () => child.emit('close', null);
	let profile;
	let page;
	let allowRequest;
	let contents;
	function spawn(_executable, args, options) {
		assert.deepEqual(Array.from(args), [helper, args[1]]);
		assert.equal(options.stdio, 'ignore');
		assert.equal(options.env.NODE_OPTIONS, undefined);
		profile = args[1];
		assert.equal(fs.statSync(profile).isDirectory(), true);
		const isolated = {
			setPermissionCheckHandler(check) {
				assert.equal(check(), false);
			},
			setPermissionRequestHandler() {},
			webRequest: {
				onBeforeRequest(cb) {
					allowRequest = (url) => cb({ url }, ({ cancel }) => assert.equal(cancel, ![page, page + '/complete'].includes(url)));
				}
			}
		};
		const electron = {
			app: { setPath() {}, commandLine: { appendSwitch() {} }, whenReady: async () => {}, quit: () => child.emit('close', 0), exit: (code) => child.emit('close', code) },
			session: {
				fromPartition(name, { cache }) {
					assert(!name.startsWith('persist:'));
					assert.equal(cache, false);
					return isolated;
				}
			},
			BrowserWindow: class extends EventEmitter {
				constructor({ title, backgroundColor, webPreferences: prefs }) {
					super();
					assert.equal(title, 'Hidive (AniDL) API Login');
					assert.equal(backgroundColor, '#000000');
					assert(prefs.sandbox && prefs.contextIsolation);
					assert(prefs.javascript !== false && !prefs.devTools && !prefs.nodeIntegration);
					contents = new EventEmitter();
					contents.setWindowOpenHandler = (check) => assert.equal(check().action, 'deny');
					this.webContents = contents;
				}
				async loadURL(url) {
					page = url;
					events.emit('ready');
				}
				close() {
					this.emit('closed');
				}
			}
		};
		vm.runInNewContext(helperSource, { require: (id) => (id === 'electron' ? electron : require(id)), process: { argv: ['electron', ...args], env: options.env } });
		return child;
	}
	const exports = {};
	vm.runInNewContext(moduleSource, {
		require: (id) =>
			id === 'node:child_process'
				? { spawn }
				: id === './module.crunchy-phone-runtime'
					? {
							phoneWindowEnvironment: () => ({ NODE_OPTIONS: '--invalid-for-this-fixture' }),
							phoneWindowPath: (service) => {
								assert.equal(service, 'hidive');
								return helper;
							},
							resolvePhoneRuntime: async (service) => {
								assert.equal(service, 'hidive');
								return 'fixture-electron';
							}
						}
					: require(id),
		exports,
		Buffer,
		URLSearchParams,
		AbortController: globalThis.AbortController,
		AbortSignal: globalThis.AbortSignal,
		process,
		setTimeout,
		clearTimeout
	});
	const ready = once(events, 'ready');
	const result = exports.openHidiveApiSignIn(authenticate);
	return {
		ready,
		result,
		get page() {
			return page;
		},
		post: (body, origin = new URL(page).origin) => globalThis.fetch(page, { method: 'POST', headers: { Origin: origin }, body: new URLSearchParams(body), redirect: 'manual' }),
		checkNavigation() {
			for (const url of [page, page + '/complete', 'https://example.invalid/', new URL('/other', page).href]) allowRequest(url);
		},
		finish(url) {
			contents.getURL = () => url;
			contents.emit('did-finish-load');
		},
		cancel() {
			child.emit('close', 0);
		},
		checkCleanup() {
			assert(!fs.existsSync(profile));
		}
	};
}

let attempts = 0;
const gate = new EventEmitter();
const waiting = once(gate, 'submit');
const accept = once(gate, 'accept');
const flow = windowFixture(async (data, signal) => {
	assert.deepEqual({ ...data }, credentials);
	assert(!signal.aborted);
	if (++attempts === 1) return false;
	gate.emit('submit');
	await accept;
	return true;
});
await flow.ready;
flow.checkNavigation();
const form = await globalThis.fetch(flow.page);
assert.match(form.headers.get('cache-control'), /no-store/);
const html = await form.text();
assert.match(html, /<title>Hidive \(AniDL\) API Login<\/title>/);
assert.match(html, /<label for="username">Email<\/label>/);
assert.match(
	html,
	/<div class="password-field">\s*<input[^>]*name="password" type="password" required[^>]*>\s*<button[^>]*type="button"[^>]*aria-controls="password"[^>]*aria-pressed="false"/
);
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
assert.equal(scripts.length, 1);
const script = scripts[0][1];
assert.equal(
	form.headers
		.get('content-security-policy')
		.split('; ')
		.find((rule) => rule.startsWith('script-src')),
	"script-src 'sha256-" + createHash('sha256').update(script).digest('base64') + "'"
);
const field = { type: 'password', value: credentials.password, form: new globalThis.EventTarget() };
const toggle = Object.assign(new globalThis.EventTarget(), {
	hidden: true,
	setAttribute(name, value) {
		this[name] = value;
	}
});
const submitButton = { disabled: false };
const spinner = { hidden: true };
const submitLabel = { textContent: 'Sign in' };
const elements = { password: field, visibility: toggle, 'sign-in': submitButton, 'sign-in-spinner': spinner, 'sign-in-label': submitLabel };
const window = new globalThis.EventTarget();
vm.runInNewContext(script, { document: { getElementById: (id) => elements[id] }, window });
assert.equal(toggle.hidden, false);
let working = false;
for (const [event, target, expected] of [
	['click', toggle, true],
	['click', toggle, false],
	['click', toggle, true],
	['submit', field.form, false],
	['click', toggle, true],
	['pageshow', window, false]
]) {
	target.dispatchEvent(new globalThis.Event(event));
	if (event === 'submit' || event === 'pageshow') working = event === 'submit';
	assert.equal(field.type, expected ? 'text' : 'password');
	assert.equal(field.value, credentials.password);
	assert.equal(toggle['aria-pressed'], String(expected));
	assert.equal(toggle.title, expected ? 'Hide password' : 'Show password');
	assert.equal(submitButton.disabled, working);
	assert.equal(spinner.hidden, !working);
	assert.equal(submitLabel.textContent, working ? 'Signing in…' : 'Sign in');
}
assert.equal((await flow.post(credentials, 'https://example.invalid')).status, 403);
assert.equal((await flow.post({ username: '', password: 'fixture' })).status, 400);
assert.equal((await globalThis.fetch(flow.page + '/complete')).status, 404);
assert.equal(attempts, 0);
const rejected = await flow.post(credentials);
assert.equal(rejected.status, 303);
const retry = await (await globalThis.fetch(new URL(rejected.headers.get('location'), flow.page))).text();
assert.match(retry, /Sign-in failed/);
assert.match(retry, /name="password" type="password" required/);
assert.match(retry, /<button type="submit" class="submit" id="sign-in">/);
assert.match(retry, /id="sign-in-spinner" aria-hidden="true" hidden/);
assert(!retry.includes(credentials.password) && !retry.includes(credentials.username));
const submission = flow.post(credentials);
await waiting;
assert.equal((await flow.post(credentials)).status, 409);
gate.emit('accept');
const response = await submission;
assert.equal(response.status, 303);
const complete = new URL(response.headers.get('location'), flow.page).href;
assert.equal(complete, flow.page + '/complete');
assert.match(await (await globalThis.fetch(complete)).text(), /Sign-in complete/);
flow.finish(complete);
assert.equal(await flow.result, true);
assert.equal(attempts, 2);
flow.checkCleanup();

const cancelGate = new EventEmitter();
const submitted = once(cancelGate, 'submit');
const cancelled = windowFixture(async (_data, signal) => {
	const aborted = once(signal, 'abort');
	cancelGate.emit('submit');
	await aborted;
	return false;
});
await cancelled.ready;
const pending = cancelled.post(credentials).catch(() => {});
await submitted;
cancelled.cancel();
assert.equal(await cancelled.result, false);
await pending;
cancelled.checkCleanup();
output.log('ok - HIDIVE local sign-in form, rejection, manual retry, duplicate submission, auto-close, cancellation and cleanup');
