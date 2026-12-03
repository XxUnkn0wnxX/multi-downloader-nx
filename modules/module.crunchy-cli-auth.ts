import path from 'path';

import type { WebBrowser } from './module.web-profile';
export type { WebBrowser } from './module.web-profile';
export const WEB_BROWSER_INVALID = 'Invalid browser profile for --device. Use --device web [firefox|chrome].';

export function isWebBrowser(value: unknown): value is WebBrowser {
	return value === 'firefox' || value === 'chrome';
}

export type CrunchyCliAuth = {
	service?: string;
	auth?: boolean;
	device?: string | boolean;
	webProfile?: string;
	token?: unknown;
	silentAuth?: boolean;
	username?: string;
	password?: string;
	crunchyAuthExplicit?: boolean;
};
export type CrunchyCliAuthDecision = { kind: 'continue' } | { kind: 'notice' | 'error'; message: string };

const deviceHelp = `Android TV — enter the activation code online
  --device androidtv

Android phone or tablet — sign in through the Crunchyroll window
  --device android

Web browser — sign in through the Crunchyroll window
  --device web [firefox|chrome]`;

/** Keep command examples shareable when a shell alias expands to an absolute script path. */
export function cliInvocation(): string {
	if ((process as NodeJS.Process & { pkg?: unknown }).pkg && path.dirname(process.execPath) === process.cwd()) return process.platform === 'win32' ? 'aniDL.exe' : './aniDL';
	return 'anidl';
}

export function leadingCliService([first, value]: string[]): string | undefined {
	if (first === '--service' || first === '-service') return value;
	if (first?.startsWith('--service=')) return first.slice('--service='.length);
	return undefined;
}

/** Recovery can also originate in the GUI, where the reader needs a complete CLI command. */
export function crunchyLoginInstruction(options: string): string {
	if (process.env?.isGUI !== 'true' && leadingCliService(process.argv.slice(2)) === 'crunchy') return `Keep your Crunchyroll command and replace its options with:\n  ${options}`;
	return `Run:\n  ${cliInvocation()} --service crunchy ${options}`;
}

export function crunchyCliAuthDecision(argv: CrunchyCliAuth): CrunchyCliAuthDecision {
	const present = (value: unknown) => value !== undefined && value !== false;
	if (argv.webProfile !== undefined && (argv.device !== 'web' || !isWebBrowser(argv.webProfile))) return { kind: 'error', message: WEB_BROWSER_INVALID };
	if (argv.service === 'hidive' && argv.crunchyAuthExplicit && present(argv.device)) {
		if (argv.device !== 'api' && argv.device !== 'web' && argv.device !== 'android' && argv.device !== 'androidtv')
			return { kind: 'error', message: 'For HIDIVE window sign-in, use --device api, --device android, --device androidtv or --device web [firefox|chrome].' };
		if (present(argv.token) || argv.auth || argv.silentAuth || argv.username !== undefined || argv.password !== undefined)
			return { kind: 'error', message: 'Use the HIDIVE --device sign-in on its own and enter your credentials in the sign-in window.' };
		return { kind: 'continue' };
	}
	if (argv.service && argv.service !== 'crunchy') {
		if (argv.crunchyAuthExplicit && (present(argv.device) || present(argv.token)))
			return { kind: 'error', message: '--token is only supported for Crunchyroll. Device sign-in is available for Crunchyroll and HIDIVE.' };
		return { kind: 'continue' };
	}
	if (argv.service === 'crunchy' && argv.token !== undefined && typeof argv.token !== 'string' && !(argv.token === true && argv.crunchyAuthExplicit))
		return { kind: 'error', message: 'Invalid token in CLI defaults. Set token to a cookie value or a cookies file path, or remove the setting.' };
	const modes = Number(present(argv.device)) + Number(present(argv.token)) + Number(!!argv.auth) + Number(!!argv.silentAuth);
	if (modes === 0 && argv.username === undefined && argv.password === undefined) return { kind: 'continue' };
	if (modes > 1) return { kind: 'error', message: 'Choose only one of --device, --token, --auth, or --silentAuth.' };
	if (argv.device === '') return { kind: 'error', message: 'Missing --device value. Choose androidtv, android, or web, or use --device alone for help.' };
	if (argv.token === '') return { kind: 'error', message: 'Missing --token value. Supply a cookie or file, or use --token alone for help.' };
	if (present(argv.device) && argv.device !== true && !['androidtv', 'android', 'web'].includes(argv.device as string))
		return { kind: 'error', message: 'Invalid --device value. Choose androidtv, android, or web.' };
	if (!argv.service && (present(argv.device) || present(argv.token))) return { kind: 'error', message: 'Select Crunchyroll with --service crunchy.' };
	if (argv.service !== 'crunchy') {
		if (!argv.service && argv.auth) return { kind: 'error', message: 'Choose a service with --service: crunchy, hidive, or adn.' };
		return { kind: 'continue' };
	}
	if (argv.silentAuth || argv.username !== undefined || argv.password !== undefined)
		return {
			kind: 'error',
			message: 'Crunchyroll CLI sign-in uses --device or --token. Keep the same command and replace the sign-in options with one of these:\n  --device\n  --token'
		};
	if (argv.auth)
		return {
			kind: 'error',
			message: `Crunchyroll now uses --device or --token to sign in.
HIDIVE and ADN still use --auth with a username or email and password.

Run the same command again, replacing --auth with one of the options below.

${deviceHelp}

Show how to sign in with a browser cookie or cookies file
  --token`
		};
	if (argv.device === true) return { kind: 'notice', message: deviceHelp };
	if (argv.token === true)
		return {
			kind: 'notice',
			message: `Cookies file
  --token "cookies.txt"

etp_rt cookie value
  --token "YOUR_COOKIE_VALUE"`
		};
	return { kind: 'continue' };
}
