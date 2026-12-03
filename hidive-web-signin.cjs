/* global process, require, setInterval, clearInterval */
/* eslint-disable @typescript-eslint/no-require-imports -- Electron launches this standalone CommonJS helper. */
const { app, BrowserWindow, session } = require('electron');
const { request } = require('node:http');
const { isAbsolute } = require('node:path');
const { URL } = require('node:url');

const site = 'https://www.hidive.com';
const apiOrigins = new Set(['https://web.api.onvesper.com', 'https://hidive.api.onvesper.com']);
const consentCSS = '#onetrust-banner-sdk, #onetrust-consent-sdk .onetrust-pc-dark-filter, #didomi-host .didomi-popup-backdrop, #didomi-notice { display: none !important; }';
const directory = process.argv[2];
const bridge = process.env.ANIDL_HIDIVE_WEB_BRIDGE;
const userAgent = process.env.ANIDL_HIDIVE_WEB_UA;
delete process.env.ANIDL_HIDIVE_WEB_BRIDGE;
delete process.env.ANIDL_HIDIVE_WEB_UA;

function webURL(address) {
	const url = URL.parse(address);
	return url?.protocol === 'https:' && !url.username && !url.password ? url : undefined;
}

// Run only in the hosted top frame. The site updates these values when choosing a profile.
const readHome = String.raw`(() => {
	if (location.origin !== ${JSON.stringify(site)} || !/^\/(?:home\/?)?$/i.test(location.pathname)) return null;
	if (navigator.userAgent !== ${JSON.stringify(userAgent)}) return null;
	const visible = node => node.getClientRects().length > 0 && getComputedStyle(node).visibility === 'visible';
	const headings = document.querySelectorAll('h1,h2,h3,[role="heading"],[role="dialog"][aria-label]');
	const picker = [...headings].some(node => visible(node) &&
		/^(?:who['’]?s watching|who is watching|(?:choose|select|pick) (?:a |your )?(?:viewing )?profile)[?!:.]?$/i.test((node.getAttribute('aria-label') || node.textContent || '').trim()));
	if (picker || [...document.querySelectorAll('input[type="password"]')].some(visible)) return null;
	const authorisationToken = localStorage.getItem('dice:authToken');
	const refreshToken = localStorage.getItem('dice:refreshToken');
	return authorisationToken && refreshToken ? { authorisationToken, refreshToken } : null;
})()`;

function post(path = '', data) {
	return new Promise((resolve, reject) => {
		const req = request(bridge + path, { method: 'POST', agent: false, headers: { 'Content-Type': 'application/json' } }, (res) => {
			res.resume();
			resolve(res.statusCode === 204);
		});
		req.on('error', reject);
		req.end(data);
	});
}

async function open() {
	if (!/^http:\/\/127\.0\.0\.1:\d{1,5}\/[a-f0-9]{64}$/.test(bridge ?? '') || !/^[ -~]{1,512}$/.test(userAgent ?? '') || !directory || !isAbsolute(directory)) return app.exit(1);
	app.setPath('userData', directory);
	app.setPath('sessionData', directory);
	app.enableSandbox();
	app.commandLine.appendSwitch('disable-background-networking');
	await app.whenReady();
	const isolated = session.fromPartition('hidive-web-signin', { cache: false });
	isolated.setUserAgent(userAgent);
	isolated.setPermissionCheckHandler(() => false);
	isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
	isolated.on('will-download', (event) => event.preventDefault());
	isolated.webRequest.onBeforeRequest((details, callback) => {
		const url = webURL(details.url);
		// The main frame is HIDIVE only. Remote page code cannot reach the local bridge.
		const cancel = details.resourceType === 'mainFrame' ? url?.origin !== site : !url && !/^(?:blob:|data:)/.test(details.url);
		callback({ cancel });
	});
	const window = new BrowserWindow({
		title: 'HIDIVE Web Sign-in',
		width: 960,
		height: 780,
		autoHideMenuBar: true,
		webPreferences: { session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false, devTools: false, webSecurity: true }
	});
	const contents = window.webContents;
	let loginOrigin;
	let profileRead = false;
	let generation = 0;
	let settled;
	let sampling = false;
	let finished = false;
	const invalidate = () => {
		generation++;
		settled = undefined;
	};
	function finish(code) {
		if (finished) return;
		finished = true;
		clearInterval(interval);
		app.exit(code);
	}
	contents.setWindowOpenHandler(() => ({ action: 'deny' }));
	const denyOtherPage = (event, address) => {
		if (webURL(event.url ?? address)?.origin !== site) event.preventDefault();
	};
	contents.on('will-navigate', denyOtherPage);
	contents.on('will-redirect', (event, address, _sameDocument, mainFrame) => {
		if (event.isMainFrame ?? mainFrame) denyOtherPage(event, address);
	});
	contents.on('did-navigate', invalidate);
	contents.on('did-navigate-in-page', (_event, _address, isMainFrame) => {
		if (isMainFrame) invalidate();
	});
	contents.on('dom-ready', () => {
		if (webURL(contents.getURL())?.origin === site) void contents.insertCSS(consentCSS, { cssOrigin: 'user' }).catch(() => {});
	});
	isolated.webRequest.onCompleted((details) => {
		const url = webURL(details.url);
		if (!url || !apiOrigins.has(url.origin) || !['xhr', 'fetch'].includes(details.resourceType)) return;
		// An isolated service worker can own the request without a window ID.
		if (details.webContentsId > 0 && details.webContentsId !== contents.id) return;
		const route = url.pathname.replace(/^\/(?:api\/)?v\d+\//, '/').replace(/\/$/, '');
		if (details.method === 'POST' && route === '/login') {
			if (details.statusCode === 429) return finish(4);
			loginOrigin = details.statusCode >= 200 && details.statusCode < 300 ? url.origin : undefined;
			profileRead = false;
			invalidate();
		} else if (details.method === 'GET' && url.origin === loginOrigin && /(?:^|\/)(?:user-?profiles?|profiles?)(?:\/|$)/i.test(route)) {
			if (details.statusCode === 429) return finish(4);
			profileRead = details.statusCode === 200;
			invalidate();
		}
	});
	async function sample() {
		if (finished || !profileRead || webURL(contents.getURL())?.origin !== site) return;
		const version = generation;
		const credentials = await contents.executeJavaScript(readHome).catch(() => null);
		if (finished || version !== generation) return;
		if (!credentials) {
			settled = undefined;
			return;
		}
		const payload = JSON.stringify(credentials);
		if (settled?.payload !== payload) {
			settled = { payload, since: Date.now() };
			return;
		}
		// The home shell can render before its profile picker is visible.
		if (Date.now() - settled.since < 1500) return;
		const validated = await post('', payload);
		if (finished || version !== generation || webURL(contents.getURL())?.origin !== site) return;
		const current = await contents.executeJavaScript(readHome).catch(() => null);
		if (finished || version !== generation) return;
		if (JSON.stringify(current) !== payload) {
			settled = undefined;
			return;
		}
		if (!validated) return finish(3);
		finish((await post('/save')) ? 0 : 3);
	}
	const interval = setInterval(async () => {
		if (sampling) return;
		sampling = true;
		try {
			await sample();
		} catch {
			finish(1);
		} finally {
			sampling = false;
		}
	}, 500);
	window.once('closed', () => finish(2));
	contents.once('render-process-gone', () => finish(1));
	await window.loadURL(site + '/login');
}

open().catch(() => app.exit(1));
