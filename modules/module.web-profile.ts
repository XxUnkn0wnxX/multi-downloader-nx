export type WebBrowser = 'firefox' | 'chrome';
type WebPlatform = 'darwin' | 'win32' | 'linux';
export type WebAuthProfile = { browser: WebBrowser | 'safari'; platform: WebPlatform; userAgent: string; deviceType: string };

const browserNames = { firefox: 'Firefox', chrome: 'Chrome', safari: 'Safari' };
const platformNames = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' };

export function webDeviceType(browser: WebAuthProfile['browser'], platform: WebPlatform): string {
	return `${browserNames[browser]} on ${platformNames[platform]}`;
}

export function webAuthProfile(browser: WebBrowser = 'firefox', platform = process.platform, arch = process.arch): WebAuthProfile {
	if (!['darwin', 'win32', 'linux'].includes(platform)) throw new Error(`Cannot create a ${browser} web profile on ${platform}.`);
	const os = platform as WebPlatform;
	const deviceType = webDeviceType(browser, os);
	const uaOS = {
		darwin: browser === 'firefox' ? 'Macintosh; Intel Mac OS X 10.15' : 'Macintosh; Intel Mac OS X 10_15_7',
		win32: 'Windows NT 10.0; Win64; x64',
		linux: `X11; Linux ${arch === 'arm64' ? 'aarch64' : 'x86_64'}`
	}[os];
	const suffix = {
		firefox: '; rv:153.0) Gecko/20100101 Firefox/153.0',
		chrome: ') AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36'
	};
	const userAgent = `Mozilla/5.0 (${uaOS}${suffix[browser]}`;
	return { browser, platform: os, deviceType, userAgent };
}
