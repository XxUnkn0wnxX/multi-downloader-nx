import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { phoneWindowEnvironment, phoneWindowPath, resolvePhoneRuntime } from './module.crunchy-phone-runtime';
import type { WebAuthProfile } from './module.web-profile';

export type HidiveWebCredentials = { authorisationToken: string; refreshToken: string };

// Electron submits its current Web credentials from the main process. It asks us to save
// only after validation and a final check that the selected profile is still settled.
export async function openHidiveWebSignIn(
	profile: WebAuthProfile,
	validate: (credentials: HidiveWebCredentials, signal: AbortSignal) => Promise<(() => boolean) | undefined>
): Promise<boolean> {
	const executable = await resolvePhoneRuntime('hidive-web');
	const directory = await mkdtemp(join(tmpdir(), 'anidl-hidive-web-'));
	const endpoint = '/' + randomBytes(32).toString('hex');
	const controller = new AbortController();
	const stop = () => controller.abort();
	let host = '';
	let commit: (() => boolean) | undefined;
	let validating = false;
	let saved = false;
	const server = createServer(async (req, res) => {
		res.setHeader('Cache-Control', 'no-store');
		if (req.headers.host !== host || req.method !== 'POST' || req.headers.origin || controller.signal.aborted) return res.writeHead(403).end();
		if (validating || saved) return res.writeHead(409).end();
		if (req.url === endpoint + '/save') {
			saved = commit?.() === true;
			commit = undefined;
			return res.writeHead(saved ? 204 : 422).end();
		}
		if (req.url !== endpoint || req.headers['content-type'] !== 'application/json') return res.writeHead(404).end();
		commit = undefined;
		validating = true;
		const attempt = new AbortController();
		const disconnect = () => attempt.abort();
		res.once('close', disconnect);
		const signal = AbortSignal.any([attempt.signal, controller.signal, AbortSignal.timeout(15_000)]);
		try {
			const chunks: Buffer[] = [];
			let bytes = 0;
			for await (const chunk of req) {
				bytes += chunk.length;
				if (bytes > 64 * 1024) return res.writeHead(413).end();
				chunks.push(chunk);
			}
			const data = JSON.parse(Buffer.concat(chunks).toString());
			if (typeof data?.authorisationToken === 'string' && typeof data?.refreshToken === 'string' && !signal.aborted) {
				const candidate = await validate({ authorisationToken: data.authorisationToken, refreshToken: data.refreshToken }, signal);
				if (!signal.aborted) commit = candidate;
			}
			if (!res.destroyed) res.writeHead(commit ? 204 : 422).end();
		} catch {
			if (!res.destroyed) res.writeHead(422).end();
		} finally {
			res.off('close', disconnect);
			validating = false;
		}
	});

	process.once('SIGINT', stop);
	process.once('SIGTERM', stop);
	const timeout = setTimeout(stop, 10 * 60_000);
	try {
		server.listen(0, '127.0.0.1');
		await once(server, 'listening');
		if (controller.signal.aborted) return false;
		host = '127.0.0.1:' + (server.address() as AddressInfo).port;
		const env = phoneWindowEnvironment();
		const overridden = [
			'NODE_OPTIONS',
			'ELECTRON_RUN_AS_NODE',
			'ELECTRON_NO_ATTACH_CONSOLE',
			'ELECTRON_ENABLE_LOGGING',
			'ELECTRON_LOG_FILE',
			'ANIDL_HIDIVE_WEB_BRIDGE',
			'ANIDL_HIDIVE_WEB_UA'
		];
		for (const name of Object.keys(env)) {
			if (overridden.includes(name.toUpperCase())) delete env[name];
		}
		env.ELECTRON_NO_ATTACH_CONSOLE = '1';
		env.ANIDL_HIDIVE_WEB_BRIDGE = 'http://' + host + endpoint;
		env.ANIDL_HIDIVE_WEB_UA = profile.userAgent;
		const child = spawn(executable, [phoneWindowPath('hidive-web'), directory], { env, stdio: 'ignore', windowsHide: false });
		const close = () => child.kill();
		controller.signal.addEventListener('abort', close, { once: true });
		child.once('exit', stop);
		try {
			const [code] = await once(child, 'close');
			if (saved) return true;
			if (code === 4) throw new Error('HIDIVE Web sign-in was rate limited (HTTP 429).');
			if (code === 3) throw new Error('Unable to validate or save the HIDIVE Web session and viewing profile.');
			if (code === 1) throw new Error('Unable to open or complete the HIDIVE Web sign-in window.');
			return false;
		} finally {
			controller.signal.removeEventListener('abort', close);
		}
	} finally {
		stop();
		clearTimeout(timeout);
		process.off('SIGINT', stop);
		process.off('SIGTERM', stop);
		server.close();
		server.closeAllConnections();
		await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {});
	}
}
