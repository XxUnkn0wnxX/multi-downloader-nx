type AccountDetails = { user?: string; email?: string; country?: string };

// Keep the existing Crunchyroll format strings and optional blank line used before listing media.
export function printAccountDetails(log: { info: (line: string, ...args: unknown[]) => void }, details: AccountDetails, blankLineAfterCountry = false) {
	if ('user' in details) {
		if ('email' in details) log.info('USER: %s (%s)', details.user, details.email);
		else log.info(`USER: ${details.user}`);
	}
	if ('country' in details) log.info(blankLineAfterCountry ? 'Your Country: %s\n' : 'Your Country: %s', details.country);
}
