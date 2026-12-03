import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { deviceCountdownOutput, showDeviceCode } from './module.crunchy-device-auth';
import type { FetchParams } from './module.fetch';

const activationUrl = 'https://www.hidive.com/tv-login';
const subscriptionOrigin = 'https://endeavor.pubnubapi.com';
const pinLifetime = 270_000;

type Result = { ok: boolean; res?: Response; error?: { res?: Response } };
type TvPinOptions = {
	issue: (signal: AbortSignal) => Promise<Result>;
	receive: (url: string, options: FetchParams) => Promise<Result>;
	redeem: (pin: string, anchor: string, signal: AbortSignal) => Promise<Result>;
	subscribeKey: string;
	signal: AbortSignal;
	log: (message: string) => void;
	write: (message: string) => void;
	open: (url: string) => void;
	inPlace: boolean;
	dryRun?: boolean;
	lifetime?: number;
};

function approvalDelay(message: unknown): number | undefined {
	if (typeof message === 'string') {
		try {
			message = JSON.parse(message);
		} catch {
			return;
		}
	}
	if (!message || typeof message !== 'object' || !('redeemInMillis' in message)) return;
	const value = message.redeemInMillis;
	const wait = typeof value === 'string' && /^\d{1,10}$/.test(value) ? Number(value) : value;
	if (typeof wait === 'number' && Number.isSafeInteger(wait) && (typeof value === 'string' ? wait >= 0 : wait > 0)) return wait;
}

export async function requestHidiveTvPin(options: TvPinOptions): Promise<Record<string, unknown> | 'dry-run' | undefined> {
	const { log, write } = options;
	const countdown = deviceCountdownOutput(options.inPlace, log, write);
	const report = deviceCountdownOutput(false, log, write);
	const lifetime = options.lifetime ?? pinLifetime;
	let timer: ReturnType<typeof setInterval> | undefined;
	let lifetimeSignal: AbortSignal | undefined;
	let deadline = 0;
	let codeShown = false;
	const secondsLeft = () => Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
	try {
		if (options.signal.aborted) return;
		if (!options.dryRun && !/^sub-c-[a-f\d-]{36}$/i.test(options.subscribeKey)) {
			throw new Error('An AniDL maintainer needs to update hd_androidtv_subscribeKey.');
		}
		const result = await options.issue(AbortSignal.any([options.signal, AbortSignal.timeout(20_000)])).catch((): Result => ({ ok: false }));
		if (!result.ok || !result.res) throw new Error('HIDIVE could not issue an Android TV PIN.');
		const data = await result.res.json().catch(() => undefined);
		if (!data || typeof data.pin !== 'string' || !/^[A-Z0-9]{6}$/i.test(data.pin) || typeof data.anchor !== 'string' || !/^[\w.+~=-]{1,256}$/.test(data.anchor))
			throw new Error('HIDIVE returned an invalid Android TV PIN response.');
		if (options.signal.aborted) return;
		const show = () => showDeviceCode(activationUrl, data.pin, log, true, (line) => write(line + '\n'));
		if (options.dryRun) {
			show();
			report(Math.ceil(lifetime / 1000), 'waiting');
			return 'dry-run';
		}
		deadline = Date.now() + lifetime;
		lifetimeSignal = AbortSignal.timeout(lifetime);
		const signal = AbortSignal.any([options.signal, lifetimeSignal]);
		const channel = 'dce.hidive_prod_pinLogin-' + data.anchor;
		const url = new URL('/v2/subscribe/' + encodeURIComponent(options.subscribeKey) + '/' + encodeURIComponent(channel) + '/0', subscriptionOrigin);
		url.searchParams.set('uuid', randomUUID());
		url.searchParams.set('tt', '0');
		let retries = 0;
		for (;;) {
			signal.throwIfAborted();
			const started = Date.now();
			const update = await options
				.receive(url.href, { signal, redirect: 'error', quietDebug: true, skipErrorBody: true, useProxy: true })
				.catch((): Result => ({ ok: false }));
			signal.throwIfAborted();
			if (!update.ok || !update.res) {
				const status = (update.res ?? update.error?.res)?.status;
				if ((!status || status >= 500) && ++retries <= 3) {
					await delay(1000, undefined, { signal });
					continue;
				}
				throw new Error(`HIDIVE TV approval connection failed${status ? ` (HTTP ${status})` : ''}.`);
			}
			const packet = await update.res.json().catch(() => undefined);
			signal.throwIfAborted();
			if (!packet || typeof packet.t?.t !== 'string' || !/^\d{1,20}$/.test(packet.t.t) || !Number.isSafeInteger(packet.t.r) || !Array.isArray(packet.m))
				throw new Error('HIDIVE TV approval returned an invalid notification response.');
			retries = 0;
			url.searchParams.set('tt', packet.t.t);
			url.searchParams.set('tr', String(packet.t.r));
			if (!codeShown) {
				show();
				codeShown = true;
				countdown(secondsLeft(), 'waiting');
				if (options.inPlace) timer = setInterval(() => countdown(secondsLeft(), 'waiting'), 1000);
				options.open(activationUrl);
			}
			for (const event of packet.m) {
				if (event?.c !== channel || (event.e !== undefined && event.e !== 0)) continue;
				const wait = approvalDelay(event.d);
				if (wait === undefined || wait >= deadline - Date.now()) continue;
				await delay(wait, undefined, { signal });
				signal.throwIfAborted();
				clearInterval(timer);
				const redeemed = await options.redeem(data.pin, data.anchor, signal).catch((): Result => ({ ok: false }));
				signal.throwIfAborted();
				if (!redeemed.ok || !redeemed.res) throw new Error('HIDIVE did not accept the Android TV PIN redemption.');
				const tokens = await redeemed.res.json().catch(() => undefined);
				signal.throwIfAborted();
				const account = tokens?.authentication ?? tokens;
				const valid = (value: unknown) => typeof value === 'string' && /^[!-~]{1,16384}$/.test(value);
				if (tokens?.error != null || account?.error != null || !valid(account?.authorisationToken) || !valid(account?.refreshToken))
					throw new Error('HIDIVE returned an invalid Android TV token response.');
				report(secondsLeft(), 'approved');
				return tokens;
			}
			const spacing = 250 - (Date.now() - started);
			if (spacing > 0) await delay(spacing, undefined, { signal });
		}
	} catch (error) {
		if (lifetimeSignal?.aborted) {
			if (codeShown) report(0, 'timed-out');
			log('HIDIVE Android TV PIN expired. Request a new code with --device androidtv.');
		} else if (options.signal.aborted) log('HIDIVE Android TV sign-in cancelled.');
		else {
			if (codeShown) report(secondsLeft(), 'error');
			log(error instanceof Error ? error.message : 'HIDIVE Android TV sign-in failed.');
		}
	} finally {
		clearInterval(timer);
	}
}
