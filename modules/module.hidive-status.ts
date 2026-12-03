import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { retryAfterMs } from './module.http-rate-limit';

export const rateScopes = ['refresh', 'recovery', 'series', 'season', 'episode'] as const;
export type RateScope = (typeof rateScopes)[number];
type Observation = { binding: string; observed: number; retryAt: number | null };

export function rateScope(endpoint: string): RateScope | undefined {
	if (endpoint === '/v2/token/refresh') return 'refresh';
	if (endpoint === '/v1/init/') return 'recovery';
	if (endpoint.startsWith('/v4/series/')) return 'series';
	if (endpoint.startsWith('/v4/season/')) return 'season';
	if (endpoint.startsWith('/v4/vod/')) return 'episode';
}

const filename = (directory: string, scope: RateScope) => path.join(directory, `hd_rate_limit-${scope}.json`);
const binding = (identity: string) => createHash('sha256').update(identity).digest('hex');
const validTime = (time: number) => Number.isSafeInteger(time) && time >= 0 && time <= 8640000000000000;

export function readRateLimit(directory: string, identity: string, scope: RateScope): Observation | undefined {
	try {
		const value = JSON.parse(fs.readFileSync(filename(directory, scope), 'utf8')) as Observation;
		if (value?.binding === binding(identity) && validTime(value.observed) && (value.retryAt === null || (validTime(value.retryAt) && value.retryAt >= value.observed)))
			return value;
	} catch {
		// A rate-limit observation is optional.
	}
}

export function observeRateLimit(directory: string, identity: string, scope: RateScope, response: Response): void {
	const observed = Date.now();
	const wait = retryAfterMs(response.headers.get('retry-after'), response.headers.get('date'), observed);
	let retryAt = wait !== undefined && validTime(observed + wait) ? observed + wait : null;
	const previous = readRateLimit(directory, identity, scope);
	if (previous?.retryAt && previous.retryAt > observed && previous.retryAt > (retryAt ?? 0)) retryAt = previous.retryAt;
	const record: Observation = { binding: binding(identity), observed, retryAt };
	const file = filename(directory, scope);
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
}
