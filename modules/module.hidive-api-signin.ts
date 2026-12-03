import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AuthData } from '../@types/messageHandler';
import { phoneWindowEnvironment, phoneWindowPath, resolvePhoneRuntime } from './module.crunchy-phone-runtime';

const visibilityScript = `
const password = document.getElementById('password');
const toggle = document.getElementById('visibility');
const submit = document.getElementById('sign-in');
const spinner = document.getElementById('sign-in-spinner');
const submitLabel = document.getElementById('sign-in-label');
function showPassword(show) {
	password.type = show ? 'text' : 'password';
	toggle.setAttribute('aria-pressed', String(show));
	toggle.title = show ? 'Hide password' : 'Show password';
}
function setSigningIn(signingIn) {
	submit.disabled = signingIn;
	spinner.hidden = !signingIn;
	submitLabel.textContent = signingIn ? 'Signing in…' : 'Sign in';
}
toggle.addEventListener('click', () => showPassword(password.type === 'password'));
password.form.addEventListener('submit', () => {
	showPassword(false);
	setSigningIn(true);
});
window.addEventListener('pageshow', () => {
	showPassword(false);
	setSigningIn(false);
});
toggle.hidden = false;
`;
// Allow only the shipped visibility control to run inside the form.
const scriptHash = createHash('sha256').update(visibilityScript).digest('base64');

type SignInMode = 'API' | 'Android';
type ProfileSelection = {
	profiles: { id: string; name: string; selected: boolean }[];
	choose: (id: string, pin: string | undefined, signal: AbortSignal) => Promise<boolean>;
};
export type HidivePasswordSignInResult = boolean | ProfileSelection;

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);

const pageStart = (mode: SignInMode) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Hidive (AniDL) ${mode} Login</title>
<style>
:root { color-scheme: dark; font: 16px system-ui, sans-serif; color: #f5f5f5; background: #000; --field-bg: #3b3b3d; --field-border: #909094; }
* { box-sizing: border-box; }
body { margin: 0; }
main { max-width: 29rem; margin: auto; padding: 2.25rem clamp(1rem, 7vw, 2.25rem); }
h1 { margin: 0 0 .45rem; font-size: 1.6rem; line-height: 1.2; }
p { color: #bdc6d0; margin: 0 0 1.75rem; }
[role=alert] { color: #ffb8b2; margin-bottom: 1rem; }
label { display: block; font-weight: 600; margin: 1.15rem 0 .4rem; }
input, select, button { font: inherit; }
input, select { width: 100%; height: 3.25rem; padding: 0 .95rem; border: 1px solid var(--field-border); border-radius: .2rem; color: #fff; background: var(--field-bg); }
:focus-visible { outline: 2px solid #ddd; outline-offset: -2px; }
.password-field { display: flex; align-items: stretch; background: var(--field-bg); border: 1px solid var(--field-border); border-radius: .2rem; }
#password { flex: 1; min-width: 0; height: calc(3.25rem - 2px); border: 0; border-radius: .15rem 0 0 .15rem; background: transparent; }
button { cursor: pointer; }
#visibility { flex: 0 0 2.5rem; padding: 0; border: 0; border-inline-start: 1px solid var(--field-border); border-radius: 0 .15rem .15rem 0; background: transparent; color: #ececec; }
#visibility:not([hidden]) { display: grid; place-items: center; }
#visibility:hover { color: #898787; }
.eye { width: 1.55rem; height: 1.1rem; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; }
.eye-slash { display: none; }
[aria-pressed=true] .eye-slash { display: inline; }
.submit { display: inline-flex; align-items: center; justify-content: center; gap: .55rem; width: 100%; margin-top: 1.5rem; padding: .7rem; border: 0; border-radius: .4rem; background: #54c9ef; color: #101820; font-weight: 700; }
.submit:hover:not(:disabled) { background: #82dcf8; }
.submit:disabled { cursor: wait; }
.spinner { width: 1rem; height: 1rem; border: 2px solid currentColor; border-inline-end-color: transparent; border-radius: 50%; animation: spin .8s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .spinner { animation: none; } }
</style></head><body><main>`;

const signInForm = (mode: SignInMode, failed: boolean, temporary: boolean) => `${pageStart(mode)}
<h1>Hidive (AniDL) ${mode} Login</h1><p>${temporary ? 'This HIDIVE session ends when AniDL exits.' : 'AniDL will save your HIDIVE session on this device.'}</p>
${failed ? '<p role="alert">Sign-in failed. Check the terminal for the reason before trying again.</p>' : ''}
<form method="post" autocomplete="off">
<label for="username">Email</label><input id="username" name="username" required autofocus spellcheck="false" autocapitalize="none">
<label for="password">Password</label>
<div class="password-field">
	<input id="password" name="password" type="password" required spellcheck="false" autocapitalize="none" autocorrect="off">
	<button id="visibility" type="button" aria-controls="password" aria-label="Show password" aria-pressed="false" title="Show password" hidden>
		<svg class="eye" viewBox="0 0 26 18" aria-hidden="true" focusable="false">
			<path d="M1.4 9Q13 -5.2 24.6 9Q13 23.2 1.4 9Z"/><circle cx="13" cy="9" r="4"/><path class="eye-slash" d="m3 1 20 16"/>
		</svg>
	</button>
</div>
<button type="submit" class="submit" id="sign-in"><span class="spinner" id="sign-in-spinner" aria-hidden="true" hidden></span><span id="sign-in-label" aria-live="polite">Sign in</span></button></form></main>
<script>${visibilityScript}</script></body></html>`;

const profileForm = (mode: SignInMode, { profiles }: ProfileSelection, failed: boolean) => `${pageStart(mode)}
<h1>Choose a HIDIVE viewing profile</h1>
${failed ? '<p role="alert">Unable to verify this profile. Check the profile and PIN before trying again.</p>' : ''}
<form method="post" autocomplete="off">
<label for="profile">Viewing profile</label><select id="profile" name="profile" required autofocus>
<option value="" disabled${profiles.some((profile) => profile.selected) ? '' : ' selected'}>Select a profile</option>
${profiles.map(({ id, name, selected }) => `<option value="${escapeHtml(id)}"${selected ? ' selected' : ''}>${escapeHtml(name)}</option>`).join('')}
</select>
<label for="pin">Profile PIN (if required)</label><input id="pin" name="pin" type="password" inputmode="numeric">
<button type="submit" class="submit">Continue</button></form></main></body></html>`;

export async function openHidiveApiSignIn(
	authenticate: (data: AuthData, signal: AbortSignal) => Promise<HidivePasswordSignInResult>,
	mode: SignInMode = 'API',
	temporary = false
): Promise<boolean> {
	const executable = await resolvePhoneRuntime('hidive');
	const directory = await mkdtemp(join(tmpdir(), 'anidl-hidive-signin-'));
	const path = '/' + randomBytes(32).toString('hex');
	const controller = new AbortController();
	let origin = '';
	let failed = false;
	let busy = false;
	let saved = false;
	let pendingProfile: ProfileSelection | undefined;
	let closeTimeout: NodeJS.Timeout | undefined;

	// Only the isolated window receives this address. A POST also has to originate from the form itself.
	const server = createServer(async (req, res) => {
		res.setHeader('Cache-Control', 'no-store');
		res.setHeader('Referrer-Policy', 'same-origin');
		res.setHeader(
			'Content-Security-Policy',
			`default-src 'none'; script-src 'sha256-${scriptHash}'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`
		);
		res.setHeader('X-Content-Type-Options', 'nosniff');
		if ('http://' + req.headers.host !== origin) return res.writeHead(404).end();
		if (saved && req.method === 'GET' && req.url === path + '/complete') return res.writeHead(200, { 'Content-Type': 'text/plain' }).end('Sign-in complete.');
		if (req.url !== path) return res.writeHead(404).end();
		if (req.method === 'GET')
			return res
				.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
				.end(pendingProfile ? profileForm(mode, pendingProfile, failed) : signInForm(mode, failed, temporary));
		if (req.method !== 'POST' || req.headers.origin !== origin || req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/x-www-form-urlencoded')
			return res.writeHead(403).end();
		if (busy || saved || controller.signal.aborted) return res.writeHead(409).end();
		busy = true;
		const submission = new AbortController();
		const disconnect = () => submission.abort();
		res.once('close', disconnect);
		const signal = AbortSignal.any([controller.signal, submission.signal]);
		try {
			const chunks: Buffer[] = [];
			let bytes = 0;
			for await (const chunk of req) {
				bytes += chunk.length;
				if (bytes > 65536) return res.writeHead(413).end();
				chunks.push(chunk);
			}
			const form = new URLSearchParams(Buffer.concat(chunks).toString());
			if (signal.aborted) return;
			if (pendingProfile) {
				const id = form.get('profile');
				if (!id || !pendingProfile.profiles.some((profile) => profile.id === id)) return res.writeHead(400).end();
				saved = await pendingProfile.choose(id, form.get('pin') || undefined, signal);
				failed = !saved;
			} else {
				const username = form.get('username');
				const password = form.get('password');
				if (!username || !password) return res.writeHead(400).end();
				const result = await authenticate({ username, password }, signal);
				if (typeof result === 'boolean') {
					saved = result;
					failed = !saved;
				} else {
					pendingProfile = result;
					failed = false;
				}
			}
			if (saved) {
				res.writeHead(303, { Location: path + '/complete' }).end();
				closeTimeout = setTimeout(() => controller.abort(), 3000);
			} else {
				res.writeHead(303, { Location: path }).end();
			}
		} catch {
			failed = true;
			res.writeHead(303, { Location: path }).end();
		} finally {
			res.off('close', disconnect);
			busy = false;
		}
	});

	const stop = () => controller.abort();
	process.once('SIGINT', stop);
	process.once('SIGTERM', stop);
	const timeout = setTimeout(stop, 10 * 60_000);
	try {
		await new Promise<void>((resolve, reject) => {
			server.once('error', reject);
			server.listen(0, '127.0.0.1', resolve);
		});
		if (controller.signal.aborted) return false;
		origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
		const env = phoneWindowEnvironment();
		for (const name of Object.keys(env)) {
			if (['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'ELECTRON_ENABLE_LOGGING', 'ELECTRON_LOG_FILE'].includes(name.toUpperCase())) delete env[name];
		}
		env.ANIDL_HIDIVE_SIGNIN = origin + path;
		env.ANIDL_HIDIVE_SIGNIN_MODE = mode;
		const child = spawn(executable, [phoneWindowPath('hidive'), directory], { stdio: 'ignore', env, windowsHide: false });
		const close = () => child.kill();
		controller.signal.addEventListener('abort', close, { once: true });
		try {
			const [code] = await once(child, 'close');
			if (code && !controller.signal.aborted)
				throw new Error(
					mode === 'Android' ? 'Unable to open the HIDIVE Android sign-in window.' : 'Unable to open the HIDIVE sign-in window. Use --auth to sign in at the terminal.'
				);
			return saved;
		} finally {
			controller.signal.removeEventListener('abort', close);
		}
	} finally {
		controller.abort();
		clearTimeout(timeout);
		clearTimeout(closeTimeout);
		process.removeListener('SIGINT', stop);
		process.removeListener('SIGTERM', stop);
		server.close();
		server.closeAllConnections();
		await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {});
	}
}
