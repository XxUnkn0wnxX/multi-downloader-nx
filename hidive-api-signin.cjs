/* global process, require */
/* eslint-disable @typescript-eslint/no-require-imports -- Electron launches this standalone CommonJS helper. */
const { app, BrowserWindow, session } = require('electron');
const { isAbsolute } = require('node:path');

const address = process.env.ANIDL_HIDIVE_SIGNIN;
const mode = process.env.ANIDL_HIDIVE_SIGNIN_MODE === 'Android' ? 'Android' : 'API';
delete process.env.ANIDL_HIDIVE_SIGNIN;
delete process.env.ANIDL_HIDIVE_SIGNIN_MODE;
const profile = process.argv[2];
let win;

if (!address || !/^http:\/\/127\.0\.0\.1:\d{1,5}\/[a-f0-9]{64}$/.test(address) || !profile || !isAbsolute(profile)) {
	app.exit(1);
} else {
	const allowed = (url) => url === address || url === address + '/complete';
	app.setPath('userData', profile);
	app.setPath('sessionData', profile);
	app.commandLine.appendSwitch('no-proxy-server');
	app.whenReady()
		.then(async () => {
			const isolated = session.fromPartition('hidive-api-signin', { cache: false });
			isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
			isolated.setPermissionCheckHandler(() => false);
			isolated.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !allowed(details.url) }));
			win = new BrowserWindow({
				title: `Hidive (AniDL) ${mode} Login`,
				backgroundColor: '#000000',
				width: 480,
				height: 520,
				autoHideMenuBar: true,
				webPreferences: { session: isolated, sandbox: true, nodeIntegration: false, contextIsolation: true, devTools: false }
			});
			win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
			win.webContents.on('will-navigate', (event, url) => {
				if (!allowed(event.url ?? url)) event.preventDefault();
			});
			win.webContents.on('did-finish-load', () => {
				if (win.webContents.getURL() === address + '/complete') win.close();
			});
			win.once('closed', () => app.quit());
			await win.loadURL(address);
		})
		.catch(() => app.exit(1));
}
