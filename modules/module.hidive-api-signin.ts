import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AuthData } from '../@types/messageHandler';
import { phoneWindowEnvironment, phoneWindowPath, resolvePhoneRuntime } from './module.crunchy-phone-runtime';

const signInForm = (failed: boolean) => `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>AniDL · HIDIVE sign-in</title>
<style>
:root{font:16px system-ui,sans-serif;color-scheme:light dark}body{margin:0 auto;max-width:25rem;padding:2rem}
h1{font-size:1.6rem;margin:0 0 .5rem}p{margin:0 0 1.4rem}label{display:block;margin:.9rem 0 .35rem}
input,button{box-sizing:border-box;width:100%;font:inherit;border:1px solid GrayText;border-radius:5px;padding:.65rem}
button{margin-top:1.4rem;background:#1855a0;color:white;font-weight:600;cursor:pointer}
</style><main><h1>HIDIVE API sign-in</h1><p>AniDL will sign in to HIDIVE and save your account session.</p>
${failed ? '<p role="alert">Sign-in failed. Check the terminal for the reason before trying again.</p>' : ''}
<form method="post" autocomplete="off"><label for="username">Email or username</label><input id="username" name="username" required autofocus spellcheck="false" autocapitalize="none">
<label for="password">Password</label><input id="password" name="password" type="password" required><button>Sign in</button></form></main></html>`;

export async function openHidiveApiSignIn(authenticate: (data: AuthData, signal: AbortSignal) => Promise<boolean>): Promise<boolean> {
	const executable = await resolvePhoneRuntime('hidive');
	const directory = await mkdtemp(join(tmpdir(), 'anidl-hidive-signin-'));
	const path = '/' + randomBytes(32).toString('hex');
	const controller = new AbortController();
	let origin = '';
	let failed = false;
	let busy = false;
	let saved = false;
	let closeTimeout: NodeJS.Timeout | undefined;

	// Only the isolated window receives this address. A POST also has to originate from the form itself.
	const server = createServer(async (req, res) => {
		res.setHeader('Cache-Control', 'no-store');
		res.setHeader('Referrer-Policy', 'same-origin');
		res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
		res.setHeader('X-Content-Type-Options', 'nosniff');
		if ('http://' + req.headers.host !== origin) return res.writeHead(404).end();
		if (saved && req.method === 'GET' && req.url === path + '/complete') return res.writeHead(200, { 'Content-Type': 'text/plain' }).end('Sign-in complete.');
		if (req.url !== path) return res.writeHead(404).end();
		if (req.method === 'GET') return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(signInForm(failed));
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
			const username = form.get('username');
			const password = form.get('password');
			if (!username || !password) return res.writeHead(400).end();
			if (!signal.aborted) saved = await authenticate({ username, password }, signal);
			if (saved) {
				res.writeHead(303, { Location: path + '/complete' }).end();
				closeTimeout = setTimeout(() => controller.abort(), 3000);
			} else {
				failed = true;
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
		const child = spawn(executable, [phoneWindowPath('hidive'), directory], { stdio: 'ignore', env, windowsHide: false });
		const close = () => child.kill();
		controller.signal.addEventListener('abort', close, { once: true });
		try {
			const [code] = await once(child, 'close');
			if (code && !controller.signal.aborted) throw new Error('Unable to open the HIDIVE sign-in window. Use --auth to sign in at the terminal.');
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
