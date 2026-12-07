import { applicationDir, cfgDir, ensureDataRoot, workingDir } from './module.working-dir';
import path from 'path';
import yaml from 'yaml';
import fs from 'fs';
import { randomUUID } from 'node:crypto';
import { lookpath } from 'lookpath';
import { console } from './log';
import { registerLogCredentials } from './module.log-mask';
import { GuiState } from '../@types/messageHandler';
import {
	CrunchySessionSlot,
	acquireOwnerLock,
	crunchySessionSlot,
	isCrunchyDeviceSignInPending,
	loadCrunchySessions,
	releaseOwnerLock,
	saveCrunchySession,
	saveRefreshedCrunchySession,
	withCrunchyDeviceSignIn,
	withCrunchyRefreshLock
} from './module.crunchy-session-store';

export { workingDir };
export { ensureDataRoot as ensureConfig };

let useSavedProviderSessions = true;

// Set once at the CLI entry point before constructing a provider.
export const ignoreSavedProviderSessions = () => {
	useSavedProviderSessions = false;
};

const binCfgFile = path.join(cfgDir, 'bin-path');
const dirCfgFile = path.join(cfgDir, 'dir-path');
const guiCfgFile = path.join(cfgDir, 'gui');
const cliCfgFile = path.join(cfgDir, 'cli-defaults');
const hdPflCfgFile = path.join(cfgDir, 'hd_profile');
const sessCfgFile = {
	cr: path.join(cfgDir, 'cr_sess'),
	hd: path.join(cfgDir, 'hd_sess'),
	adn: path.join(cfgDir, 'adn_sess')
};
const stateFile = path.join(cfgDir, 'guistate');
const tokenFile = {
	cr: path.join(cfgDir, 'cr_token'),
	hd: path.join(cfgDir, 'hd_token'),
	hdNew: path.join(cfgDir, 'hd_new_token'),
	adn: path.join(cfgDir, 'adn_token')
};

const loadYamlCfgFile = <T extends Record<string, any>>(file: string, isSess?: boolean): T => {
	if (fs.existsSync(`${file}.user.yml`) && !isSess) {
		file += '.user';
	}
	file += '.yml';
	if (fs.existsSync(file)) {
		try {
			return yaml.parse(fs.readFileSync(file, 'utf8'));
		} catch (e) {
			console.error('[ERROR]', e);
			return {} as T;
		}
	}
	return {} as T;
};

export type WriteObjects = {
	gui: GUIConfig;
};

const writeYamlCfgFile = <T extends keyof WriteObjects>(file: T, data: WriteObjects[T]) => {
	const fn = path.join(cfgDir, `${file}.yml`);
	if (fs.existsSync(fn)) fs.unlinkSync(fn);
	fs.writeFileSync(fn, yaml.stringify(data));
};

export type GUIConfig = {
	port: number;
	password?: string;
};

export type ConfigObject = {
	dir: {
		content: string;
		trash: string;
		fonts: string;
		config: string;
	};
	bin: {
		ffmpeg?: string;
		mkvmerge?: string;
		mp4decrypt?: string;
		aria2c?: string;
		shaka?: string;
	};
	cli: {
		[key: string]: any;
	};
	gui: GUIConfig;
};

export const prepareCliDefaults = (): void => {
	ensureDataRoot();
	// Load lazily so unrelated config readers do not initialize CLI defaults.
	// eslint-disable-next-line @typescript-eslint/no-require-imports
	const { prepareCliDefaultsAt } = require('./module.cli-config-migration') as typeof import('./module.cli-config-migration');
	// eslint-disable-next-line @typescript-eslint/no-require-imports
	const { legacyConfigDestination } = require('./module.args') as typeof import('./module.args');
	prepareCliDefaultsAt(cliCfgFile, { destination: legacyConfigDestination, acquireLock: acquireOwnerLock, releaseLock: releaseOwnerLock }, (file, result, failed) => {
		if (failed) console.error(`Could not auto-migrate ${path.basename(file)}. Review the file's YAML, groups and filesystem permissions.`);
		else if (result) console.info(`CLI defaults migrated: ${path.basename(result.file)} (backup: ${path.basename(result.backup)})`);
	});
};

export const loadCliCfg = (): ConfigObject['cli'] => {
	prepareCliDefaults();
	return loadYamlCfgFile<ConfigObject['cli']>(cliCfgFile) ?? {};
};

const loadCfg = (readOnly = false): ConfigObject => {
	const cli = loadCliCfg();
	const defaultCfg: ConfigObject = {
		bin: {},
		dir: loadYamlCfgFile<{
			content: string;
			trash: string;
			fonts: string;
			config: string;
		}>(dirCfgFile),
		cli,
		gui: Object.assign({ port: 3000 }, loadYamlCfgFile<GUIConfig>(guiCfgFile))
	};
	const defaultDirs = {
		fonts: '${wdir}/fonts/',
		content: '${wdir}/videos/',
		trash: '${wdir}/videos/_trash/',
		config: cfgDir
	};
	if (typeof defaultCfg.dir !== 'object' || defaultCfg.dir === null || Array.isArray(defaultCfg.dir)) {
		defaultCfg.dir = defaultDirs;
	}

	const keys = Object.keys(defaultDirs) as (keyof typeof defaultDirs)[];
	for (const key of keys) {
		if (!Object.prototype.hasOwnProperty.call(defaultCfg.dir, key) || typeof defaultCfg.dir[key] !== 'string') {
			defaultCfg.dir[key] = defaultDirs[key];
		}
		if (!path.isAbsolute(defaultCfg.dir[key])) {
			defaultCfg.dir[key] = path.join(workingDir, defaultCfg.dir[key].replace(/^\${wdir}/, ''));
		}
	}
	defaultCfg.dir.config = cfgDir;
	if (!readOnly && !fs.existsSync(defaultCfg.dir.content)) {
		try {
			fs.mkdirSync(defaultCfg.dir.content, { recursive: true });
		} catch (e) {
			console.error('Content directory not accessible!');
			return defaultCfg;
		}
	}
	if (!fs.existsSync(defaultCfg.dir.trash)) {
		defaultCfg.dir.trash = defaultCfg.dir.content;
	}
	// output
	return defaultCfg;
};

async function findExecutable(candidate: string): Promise<string | undefined> {
	const found = await lookpath(candidate);
	if (!found || fs.statSync(found, { throwIfNoEntry: false })?.isFile()) return found;
	// A searchable directory can pass lookpath's X_OK check and hide a later PATH tool.
	if (path.isAbsolute(candidate)) return;
	for (const directory of (process.env.PATH ?? '').split(path.delimiter)) {
		const file = await lookpath(path.resolve(directory, candidate));
		if (file && fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return file;
	}
}

const loadBinCfg = async () => {
	ensureDataRoot();
	const binCfg = loadYamlCfgFile<ConfigObject['bin']>(binCfgFile) ?? {};
	const extension = process.platform === 'win32' ? '.exe' : '';
	const defaultBin = {
		ffmpeg: `ffmpeg${extension}`,
		mkvmerge: `mkvmerge${extension}`,
		mp4decrypt: `mp4decrypt${extension}`,
		aria2c: `aria2c${extension}`,
		shaka: `shaka-packager${extension}`
	};
	for (const key of Object.keys(defaultBin) as (keyof typeof defaultBin)[]) {
		const configured = binCfg[key];
		binCfg[key] = undefined;
		if (configured === '') continue;
		const name = defaultBin[key];
		const names = key === 'shaka' ? [name, `packager${extension}`] : [name];
		const candidates = extension ? names.flatMap((name) => [name, path.basename(name, extension)]) : [...names]; // Allow PATH tools with another PATHEXT suffix.
		candidates.push(...names.map((name) => path.join(workingDir, 'bin', name)), ...names.map((name) => path.join(applicationDir, name)));
		if (typeof configured === 'string') {
			const filename = configured.replace(/^\$\{wdir\}[/\\]?/, '');
			candidates.unshift(...(path.isAbsolute(filename) ? [filename] : [path.join(workingDir, filename), path.join(applicationDir, filename)]));
		}
		for (const candidate of new Set(candidates)) {
			binCfg[key] = await findExecutable(candidate);
			if (binCfg[key]) break;
		}
	}
	return binCfg;
};

const loadCRSession = () => {
	let session = loadYamlCfgFile(sessCfgFile.cr, true);
	if (typeof session !== 'object' || session === null || Array.isArray(session)) {
		session = {};
	}
	for (const cv of Object.keys(session)) {
		if (typeof session[cv] !== 'object' || session[cv] === null || Array.isArray(session[cv])) {
			session[cv] = {};
		}
	}
	return session;
};

const saveCRSession = (data: Record<string, unknown>) => {
	const cfgFolder = path.dirname(sessCfgFile.cr);
	try {
		fs.mkdirSync(cfgFolder, { recursive: true });
		fs.writeFileSync(`${sessCfgFile.cr}.yml`, yaml.stringify(data));
	} catch (e) {
		console.error("Can't save session file to disk!");
	}
};

const loadCRSessions = (strict = false): ReturnType<typeof loadCrunchySessions> => {
	if (!useSavedProviderSessions) return { sessions: {} };
	try {
		const store = loadCrunchySessions(`${tokenFile.cr}.yml`);
		for (const [slot, session] of Object.entries(store.sessions)) registerLogCredentials(`cr:${slot}`, session, ['access_token', 'refresh_token']);
		return store;
	} catch {
		if (strict) throw new Error('Unable to read the Crunchyroll session file.');
		console.error('Unable to read the Crunchyroll session file.');
		return { sessions: {} };
	}
};

const loadCRToken = () => {
	const store = loadCRSessions();
	return store.active ? (store.sessions[store.active] ?? {}) : {};
};

const saveCRTokenAtomic = (data: Record<string, unknown>, options?: Parameters<typeof saveCrunchySession>[2]): boolean => {
	registerLogCredentials(`cr:${crunchySessionSlot(data)}`, data, ['access_token', 'refresh_token']);
	if (!useSavedProviderSessions) return true;
	const saved = saveCrunchySession(`${tokenFile.cr}.yml`, data, options);
	if (!saved) console.error("Can't save token file to disk!");
	return saved;
};

const saveCRToken = (data: Record<string, unknown>): boolean => saveCRTokenAtomic(data, { preserveOwner: true });
export const saveRefreshedCRToken = async (data: Record<string, unknown>, expectedSession: Record<string, unknown> | null): Promise<boolean> => {
	registerLogCredentials(`cr:${crunchySessionSlot(data)}`, data, ['access_token', 'refresh_token']);
	if (!useSavedProviderSessions) return true;
	return saveRefreshedCrunchySession(`${tokenFile.cr}.yml`, data, expectedSession);
};
export const isCRDeviceSignInPending = (): boolean => useSavedProviderSessions && isCrunchyDeviceSignInPending(`${tokenFile.cr}.yml`);
export const withCRDeviceSignIn = async <T>(signIn: () => Promise<T>): Promise<T | undefined> => {
	return useSavedProviderSessions ? withCrunchyDeviceSignIn(`${tokenFile.cr}.yml`, signIn) : signIn();
};
export const withCRTokenRefreshLock = async <T>(slot: CrunchySessionSlot, refresh: () => Promise<T>, onSignInPending?: () => void) => {
	return useSavedProviderSessions ? withCrunchyRefreshLock(`${tokenFile.cr}.yml`, slot, refresh, onSignInPending) : refresh();
};

const loadADNToken = () => {
	let token = loadYamlCfgFile(tokenFile.adn, true);
	if (typeof token !== 'object' || token === null || Array.isArray(token)) {
		token = {};
	}
	return token;
};

const saveADNToken = (data: Record<string, unknown>) => {
	const cfgFolder = path.dirname(tokenFile.adn);
	try {
		fs.mkdirSync(cfgFolder, { recursive: true });
		fs.writeFileSync(`${tokenFile.adn}.yml`, yaml.stringify(data));
	} catch (e) {
		console.error("Can't save token file to disk!");
	}
};

const loadHDSession = () => {
	let session = loadYamlCfgFile(sessCfgFile.hd, true);
	if (typeof session !== 'object' || session === null || Array.isArray(session)) {
		session = {};
	}
	for (const cv of Object.keys(session)) {
		if (typeof session[cv] !== 'object' || session[cv] === null || Array.isArray(session[cv])) {
			session[cv] = {};
		}
	}
	return session;
};

const saveHDSession = (data: Record<string, unknown>) => {
	const cfgFolder = path.dirname(sessCfgFile.hd);
	try {
		fs.mkdirSync(cfgFolder, { recursive: true });
		fs.writeFileSync(`${sessCfgFile.hd}.yml`, yaml.stringify(data));
	} catch (e) {
		console.error("Can't save session file to disk!");
	}
};

const loadHDToken = () => {
	let token = loadYamlCfgFile(tokenFile.hd, true);
	if (typeof token !== 'object' || token === null || Array.isArray(token)) {
		token = {};
	}
	registerLogCredentials('hd:legacy', token, ['authorisationToken', 'refreshToken']);
	return token;
};

const saveHDToken = (data: Record<string, unknown>) => {
	registerLogCredentials('hd:legacy', data, ['authorisationToken', 'refreshToken']);
	const cfgFolder = path.dirname(tokenFile.hd);
	try {
		fs.mkdirSync(cfgFolder, { recursive: true });
		fs.writeFileSync(`${tokenFile.hd}.yml`, yaml.stringify(data));
	} catch (e) {
		console.error("Can't save token file to disk!");
	}
};

const saveHDProfile = (data: Record<string, unknown>) => {
	const cfgFolder = path.dirname(hdPflCfgFile);
	try {
		fs.mkdirSync(cfgFolder, { recursive: true });
		fs.writeFileSync(`${hdPflCfgFile}.yml`, yaml.stringify(data));
	} catch (e) {
		console.error("Can't save profile file to disk!");
	}
};

const loadHDProfile = () => {
	let profile = loadYamlCfgFile(hdPflCfgFile, true);
	if (typeof profile !== 'object' || profile === null || Array.isArray(profile) || Object.keys(profile).length === 0) {
		profile = {
			// base
			ipAddress: '',
			xNonce: '',
			xSignature: '',
			// personal
			visitId: '',
			// profile data
			profile: {
				userId: 0,
				profileId: 0,
				deviceId: ''
			}
		};
	}
	return profile;
};

const registerHDLogCredentials = (token: Record<string, unknown>) =>
	registerLogCredentials(`hd:${hidiveSlot(token)}`, token, ['authorisationToken', 'refreshToken', 'android_device_id']);

const hidiveSlots = ['api', 'web', 'android', 'androidtv'] as const;
export type HidiveSessionSlot = (typeof hidiveSlots)[number];
type HidiveToken = Record<string, any>;
type HidiveStore = { active?: HidiveSessionSlot; sessions: Partial<Record<HidiveSessionSlot, HidiveToken>> };
function hidiveSlot(token: HidiveToken): HidiveSessionSlot {
	if (token.auth_type === 'web' || token.auth_type === 'android' || token.auth_type === 'androidtv') return token.auth_type;
	if (token.auth_type === undefined || token.auth_type === 'api') return 'api';
	throw new Error('Unsupported HIDIVE sign-in type.');
}

function loadNewHDSessions(strict = false): HidiveStore {
	const store: HidiveStore = { sessions: {} };
	if (!useSavedProviderSessions) return store;
	try {
		const data = yaml.parse(fs.readFileSync(`${tokenFile.hdNew}.yml`, 'utf8'));
		if (data == null) return store;
		if (typeof data !== 'object' || Array.isArray(data)) throw new Error();
		if (!('sessions' in data) && (!('version' in data) || 'authorisationToken' in data || 'refreshToken' in data)) {
			if (!Object.keys(data).length) return store;
			store.active = hidiveSlot(data);
			store.sessions[store.active] = data;
		} else {
			if (
				data.version !== 1 ||
				!data.sessions ||
				typeof data.sessions !== 'object' ||
				Array.isArray(data.sessions) ||
				Object.keys(data.sessions).some((key) => !hidiveSlots.includes(key as HidiveSessionSlot))
			)
				throw new Error();
			for (const slot of hidiveSlots) {
				const token = data.sessions[slot];
				if (token === undefined) continue;
				if (!token || typeof token !== 'object' || Array.isArray(token) || hidiveSlot(token) !== slot) throw new Error();
				store.sessions[slot] = token;
			}
			if (!hidiveSlots.includes(data.active) || !store.sessions[data.active as HidiveSessionSlot]) throw new Error();
			store.active = data.active;
		}
		for (const token of Object.values(store.sessions)) registerHDLogCredentials(token);
		return store;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
			if (strict) throw error;
			console.error('Unable to read the HIDIVE session file.');
		}
		return { sessions: {} };
	}
}

const loadNewHDToken = (slot?: HidiveSessionSlot): HidiveToken => {
	const store = loadNewHDSessions();
	const selected = slot ?? store.active;
	return selected ? (store.sessions[selected] ?? {}) : {};
};

const saveNewHDToken = (data: Record<string, unknown>, expected?: Record<string, any>): boolean => {
	if (!useSavedProviderSessions) {
		registerHDLogCredentials(data);
		return true;
	}
	const file = `${tokenFile.hdNew}.yml`;
	const lock = `${file}.lock`;
	const acquired = acquireOwnerLock(file, lock);
	if (!acquired || acquired === 'busy') {
		console.error('HIDIVE session could not be locked for saving.');
		return false;
	}
	const staged = `${file}.${randomUUID()}.tmp`;
	try {
		const store = loadNewHDSessions(true);
		const slot = hidiveSlot(data);
		if (expected) {
			const current = store.sessions[slot];
			if (
				!current ||
				hidiveSlot(expected) !== slot ||
				current.authorisationToken !== expected.authorisationToken ||
				current.refreshToken !== expected.refreshToken ||
				current.auth_type !== expected.auth_type ||
				current.web_auth_profile?.userAgent !== expected.web_auth_profile?.userAgent ||
				current.viewing_profile_id !== expected.viewing_profile_id ||
				current.web_sign_in_id !== expected.web_sign_in_id ||
				current.android_sign_in_id !== expected.android_sign_in_id ||
				current.android_device_id !== expected.android_device_id
			) {
				console.warn('Saved HIDIVE sign-in changed during renewal.');
				return false;
			}
		}
		store.sessions[slot] = data;
		if (!expected) store.active = slot;
		fs.writeFileSync(staged, yaml.stringify({ version: 1, ...store }), { flag: 'wx', mode: 0o600 });
		fs.renameSync(staged, file);
		registerHDLogCredentials(data);
		return true;
	} catch {
		try {
			fs.rmSync(staged, { force: true });
		} catch {
			// Preserve the saved session and report the write failure.
		}
		console.error("Can't save token file to disk!");
		return false;
	} finally {
		releaseOwnerLock(lock, acquired.owner);
	}
};

const getState = (): GuiState => {
	const fn = `${stateFile}.json`;
	if (!fs.existsSync(fn)) {
		return {
			setup: false,
			services: {}
		};
	}
	try {
		return JSON.parse(fs.readFileSync(fn).toString());
	} catch (e) {
		console.error('Invalid state file, regenerating');
		return {
			setup: false,
			services: {}
		};
	}
};

const setState = (state: GuiState) => {
	const fn = `${stateFile}.json`;
	try {
		fs.writeFileSync(fn, JSON.stringify(state, null, 2));
	} catch (e) {
		console.error('Failed to write state file.');
	}
};

export {
	loadBinCfg,
	loadCfg,
	saveCRSession,
	loadCRSession,
	saveCRToken,
	saveCRTokenAtomic,
	loadCRSessions,
	loadCRToken,
	saveADNToken,
	loadADNToken,
	saveHDSession,
	loadHDSession,
	saveHDToken,
	loadHDToken,
	saveNewHDToken,
	loadNewHDToken,
	loadNewHDSessions,
	saveHDProfile,
	loadHDProfile,
	getState,
	setState,
	writeYamlCfgFile,
	sessCfgFile,
	hdPflCfgFile,
	cfgDir
};
