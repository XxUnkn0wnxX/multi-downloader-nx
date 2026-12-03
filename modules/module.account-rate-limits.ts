import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { retryAfterMs } from './module.http-rate-limit';
import type { HidiveSessionSlot } from './module.cfg-loader';

export const hidiveRateScopes = ['refresh', 'recovery', 'series', 'season', 'episode'] as const;
type HidiveScope = (typeof hidiveRateScopes)[number];
const loginSlots = ['web', 'android', 'androidtv', 'legacy'] as const;
export const crunchyRateScopes = ['account', 'benefits', 'sessions', ...loginSlots.flatMap((slot) => [`refresh-${slot}`, `profile-${slot}`, `cms-${slot}`] as const)] as const;
type CrunchyScope = (typeof crunchyRateScopes)[number];
type RateRoute = { provider: 'hd'; scope: HidiveScope; slot?: HidiveSessionSlot } | { provider: 'cr'; scope: CrunchyScope };
type RateObservation = { binding: string; observed: number; retryAt: number | null; retryObserved?: number; blockedUntil?: number };

export function remainingRateWait(record?: RateObservation): number {
	return Math.max(0, (record?.blockedUntil ?? record?.retryAt ?? 0) - Date.now());
}

export function savedRateWait(record?: RateObservation): string | undefined {
	if (record?.retryAt == null) return;
	const remaining = Math.ceil((record.retryAt - Date.now()) / 1000);
	return remaining > 0 ? `retry in ${remaining}s` : 'retry time elapsed';
}

export function hidiveRateScope(endpoint: string): HidiveScope | undefined {
	if (endpoint === '/v2/token/refresh') return 'refresh';
	if (endpoint === '/v1/init/' || endpoint.startsWith('/v1/init?') || endpoint.startsWith('/v1/init/?')) return 'recovery';
	if (endpoint.startsWith('/v4/series/')) return 'series';
	if (endpoint.startsWith('/v4/season/')) return 'season';
	if (endpoint.startsWith('/v4/vod/') || endpoint.startsWith('/v5/manifest/video/') || endpoint.startsWith('/v2/download/')) return 'episode';
}

const filename = (directory: string, route: RateRoute) =>
	path.join(directory, `${route.provider}_rate_limit-${route.provider === 'hd' && route.slot ? route.slot + '-' : ''}${route.scope}.json`);
const binding = (identity: string) => createHash('sha256').update(identity).digest('hex');
const validTime = (time: number) => Number.isSafeInteger(time) && time >= 0 && time <= 8640000000000000;

export function readRateLimit(directory: string, identity: string | undefined, route: RateRoute): RateObservation | undefined {
	if (!directory || !identity) return;
	try {
		const value = JSON.parse(fs.readFileSync(filename(directory, route), 'utf8')) as RateObservation;
		const hintTime = value?.retryObserved ?? value?.observed;
		if (
			value?.binding === binding(identity) &&
			validTime(value.observed) &&
			validTime(hintTime) &&
			hintTime <= value.observed &&
			(value.blockedUntil === undefined || (validTime(value.blockedUntil) && value.blockedUntil >= (value.retryAt ?? 0))) &&
			(value.retryAt === null || (validTime(value.retryAt) && value.retryAt >= hintTime))
		)
			return value;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT' && route.provider === 'hd' && (route.slot === 'api' || route.slot === 'web'))
			return readRateLimit(directory, identity, { provider: 'hd', scope: route.scope });
		// A rate-limit observation is optional.
	}
}

export function observeRateLimit(directory: string, identity: string | undefined, route: RateRoute, response: Response): RateObservation | undefined {
	if (!directory || !identity || response.status !== 429) return;
	const observed = Date.now();
	const wait = retryAfterMs(response.headers.get('retry-after'), response.headers.get('date'), observed);
	const retryAt = wait !== undefined && validTime(observed + wait) ? observed + wait : null;
	const previous = readRateLimit(directory, identity, route);
	const record: RateObservation = { binding: binding(identity), observed, retryAt };
	// A response without a delay still advances the last-seen 429 while retaining the source of the previous hint.
	if (previous?.retryAt != null && retryAt === null) {
		record.retryAt = previous.retryAt;
		record.retryObserved = previous.retryObserved ?? previous.observed;
	}
	// Save the latest hint for display while honoring any longer wait the server already requested.
	const previousDeadline = previous?.blockedUntil ?? previous?.retryAt;
	if (previousDeadline != null && previousDeadline > observed && previousDeadline > (record.retryAt ?? 0)) record.blockedUntil = previousDeadline;
	const file = filename(directory, route);
	const temporary = `${file}.${randomUUID()}.tmp`;
	try {
		fs.writeFileSync(temporary, JSON.stringify(record), { flag: 'wx', mode: 0o600 });
		fs.renameSync(temporary, file);
	} catch {
		try {
			fs.unlinkSync(temporary);
		} catch {
			// Diagnostic storage must not affect the original API result.
		}
	}
	return record;
}
