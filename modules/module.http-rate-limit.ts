// RFC 9110 HTTP-date accepts IMF-fixdate and both obsolete forms.
function httpDate(value: string | null, referenceNow: number): number | undefined {
	if (!value) return undefined;
	const forms = [
		/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/,
		/^(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), \d{2}-(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)-\d{2} \d{2}:\d{2}:\d{2} GMT$/,
		/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (?: \d|\d{2}) \d{2}:\d{2}:\d{2} \d{4}$/
	];
	if (!forms.some((form) => form.test(value))) return undefined;
	let normalized = value;
	if (forms[1].test(value)) {
		// RFC850 uses a rolling century, not Date.parse's fixed 1950/2050 pivot.
		const year = Number(value.match(/-(\d{2}) /)![1]);
		const reference = new Date(referenceNow);
		let fullYear = Math.floor(reference.getUTCFullYear() / 100) * 100 + year;
		const futureLimit = new Date(referenceNow);
		futureLimit.setUTCFullYear(reference.getUTCFullYear() + 50);
		const withYear = () => value.replace(/-\d{2} /, '-' + fullYear + ' ');
		if (Date.parse(withYear()) > futureLimit.getTime()) fullYear -= 100;
		normalized = withYear();
	}
	const parsed = Date.parse(forms[2].test(normalized) ? `${normalized} GMT` : normalized);
	return Number.isFinite(parsed) ? parsed : undefined;
}

export function retryAfterMs(value: string | null, serverDate: string | null, wallNow: number): number | undefined {
	if (value === null) return undefined;
	const trimmed = value.trim();
	if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
	const reference = httpDate(serverDate?.trim() ?? null, wallNow) ?? wallNow;
	const date = httpDate(trimmed, reference);
	if (date === undefined) return undefined;
	return Math.max(0, date - reference);
}

export function rateLimitNotice(stage: string, retryAfter: string | null, serverDate: string | null, savedWait?: string): string {
	const wait = retryAfterMs(retryAfter, serverDate, Date.now());
	if (wait === undefined) return `${stage} returned HTTP 429. Possible rate limit (${savedWait ? `saved ${savedWait}` : 'Retry-After unknown'}).`;
	const delay = Number.isFinite(wait) ? Math.ceil(wait / 1000) + 's' : 'too large to represent';
	return `${stage} rate limited (HTTP 429). Retry-After: ${delay}.`;
}
