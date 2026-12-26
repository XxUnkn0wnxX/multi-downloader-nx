import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { bundledFontFiles, copyBundledFonts } from './module.archive-fonts';
import { dataArchiveName, readDataArchive } from './module.data-archive';
import { acquireOwnerLock, releaseOwnerLock } from './module.crunchy-session-store';

const defaultsFiles = ['cli-defaults.yml', 'bin-path.yml', 'dir-path.yml', 'gui.yml'];
export const developerDataFolder = '.AniDL';
export const starterEmptyFolders = ['widevine', 'playready', 'videos', 'logs', 'bin', 'instances'];
const dataFolders = ['config', 'fonts', ...starterEmptyFolders];

export function userDataDir(platform = process.platform, home = os.homedir(), appData = process.env.APPDATA): string {
	if (platform === 'win32') {
		const roaming = appData && path.win32.isAbsolute(appData) ? appData : path.win32.join(home, 'AppData', 'Roaming');
		return path.win32.join(roaming, 'AniDL');
	}
	return path.posix.join(home, '.AniDL');
}

function seedFile(target: string, read: () => Buffer | undefined): boolean {
	if (fs.lstatSync(target, { throwIfNoEntry: false })) return false;
	const contents = read();
	if (!contents) return false;
	const staged = path.join(path.dirname(target), `.anidl-default-${randomUUID()}.tmp`);
	try {
		fs.writeFileSync(staged, contents, { flag: 'wx', mode: 0o600 });
		// Publish the complete file without replacing a file created by another startup.
		try {
			fs.linkSync(staged, target);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
			// Filesystems such as exFAT do not support hard links.
			fs.copyFileSync(staged, target, fs.constants.COPYFILE_EXCL);
		}
		return true;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
		return false;
	} finally {
		try {
			fs.rmSync(staged, { force: true });
		} catch {
			global.console.warn(`Could not remove temporary AniDL starter file ${staged}.`);
		}
	}
}

function createDataFolders(root: string): string[] {
	const created: string[] = [];
	for (const folder of dataFolders) {
		if (fs.mkdirSync(path.join(root, folder), { recursive: true, mode: 0o700 })) created.push(`${folder}/`);
	}
	return created;
}

const setupPrefix = '.anidl-initializing-';
// Only a matching setup receipt identifies an interrupted first run. Other hidden entries belong to the user.
const setupName = /^\.anidl-initializing-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const starterNames = [...defaultsFiles.map((name) => `config/${name}`), ...bundledFontFiles.filter((name) => name !== 'README.md').map((name) => `fonts/${name}`)];
const entriesAt = (root: string) => (fs.lstatSync(root, { throwIfNoEntry: false }) ? fs.readdirSync(root) : []);

function setupStateDir(): string {
	const uid = process.getuid?.();
	// Two launches can have different TMPDIR/TEMP settings and still share one profile.
	const temp =
		process.platform === 'win32' ? path.join(os.userInfo().homedir, 'AppData', 'Local', 'Temp') : fs.existsSync('/tmp') ? '/tmp' : path.join(os.userInfo().homedir, '.cache');
	const dir = path.join(temp, `anidl-profile-setup${uid === undefined ? '' : '-' + uid}`);
	fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
	const stat = fs.lstatSync(dir);
	if (!stat.isDirectory() || (uid !== undefined && (stat.uid !== uid || (stat.mode & 0o077) !== 0))) throw new Error('The temporary AniDL setup directory is not private.');
	return dir;
}

function matchesReceipt(stage: string, file: string, expected: string): boolean {
	const marker = path.join(stage, file);
	if (!fs.lstatSync(stage, { throwIfNoEntry: false })?.isDirectory() || !fs.lstatSync(marker, { throwIfNoEntry: false })?.isFile()) return false;
	return fs.readFileSync(marker, 'utf8') === expected;
}

function publishStarter(root: string, stage: string): void {
	// A same-volume rename publishes each complete directory, including on exFAT.
	for (const folder of ['config', 'fonts']) {
		const from = path.join(stage, folder);
		const to = path.join(root, folder);
		const source = fs.lstatSync(from, { throwIfNoEntry: false });
		if (source) {
			if (!source.isDirectory()) throw new Error(`Invalid starter directory ${from}.`);
			if (fs.lstatSync(to, { throwIfNoEntry: false }))
				throw new Error(`Starter setup paused because ${to} already exists. Move it aside and retry, then restore your files.`);
			fs.renameSync(from, to);
		} else if (!fs.lstatSync(to, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`Missing starter directory ${to}.`);
	}
	createDataFolders(root);
	fs.unlinkSync(path.join(stage, 'ready'));
	fs.unlinkSync(path.join(stage, 'owner'));
	fs.rmdirSync(stage);
}

function readStarter(archive: string, names = starterNames): Map<string, Buffer> {
	const files = readDataArchive(archive, new Set(names));
	for (const name of names) if (!files.has(name)) throw new Error(`Missing ${name} in ${dataArchiveName}.`);
	return files;
}

function initializeProfile(root: string, prepareExisting: () => void, report: (message: string) => void, archive?: string): void {
	const initial = entriesAt(root);
	if (initial.length && !initial.some((name) => setupName.test(name))) return prepareExisting();
	// Validate a missing root's ZIP before creating anything. Use the actual directory
	// identity for the lock so a symlink or differently cased path shares the writer.
	let files: Map<string, Buffer> | undefined;
	if (!fs.existsSync(root)) {
		if (archive) files = readStarter(archive);
		fs.mkdirSync(root, { recursive: true, mode: 0o700 });
	}
	const stat = fs.statSync(root, { bigint: true });
	const identity = stat.ino ? `${stat.dev}-${stat.ino}` : fs.realpathSync(root).toLowerCase();
	const state = setupStateDir();
	const lock = path.join(state, createHash('sha256').update(identity).digest('hex') + '.lock');
	const acquired = acquireOwnerLock(lock, lock);
	if (!acquired || acquired === 'busy') throw new Error('AniDL data setup is in progress or unavailable. Retry after the first launch finishes.');
	try {
		let entries = entriesAt(root);
		for (const name of entries.filter((entry) => setupName.test(entry))) {
			const stage = path.join(root, name);
			const receipt = path.join(state, name);
			const owner = name + '\n' + identity;
			if (matchesReceipt(stage, 'ready', owner)) {
				report(`Finishing interrupted AniDL data folder setup at ${root}.`);
				publishStarter(root, stage);
				fs.rmSync(receipt, { force: true });
				return;
			}
			// Only discard our unfinished staging work, never a user-created partial profile.
			if (matchesReceipt(stage, 'owner', owner) || matchesReceipt(state, name, identity)) {
				fs.rmSync(stage, { recursive: true, force: true });
				fs.rmSync(receipt, { force: true });
				entries = entriesAt(root);
			}
		}
		if (entries.length || !archive) return prepareExisting();
		files ??= readStarter(archive);
		if (entriesAt(root).length) return prepareExisting();
		report(`Initializing the AniDL data folder from ${dataArchiveName} at ${root}.`);

		const name = setupPrefix + randomUUID();
		const stage = path.join(root, name);
		const receipt = path.join(state, name);
		fs.writeFileSync(receipt, identity, { flag: 'wx', mode: 0o600 });
		fs.mkdirSync(stage, { mode: 0o700 });
		const owner = name + '\n' + identity;
		try {
			fs.writeFileSync(path.join(stage, 'owner'), owner, { flag: 'wx', mode: 0o600 });
			for (const folder of ['config', 'fonts']) fs.mkdirSync(path.join(stage, folder), { mode: 0o700 });
			for (const [entry, data] of files) fs.writeFileSync(path.join(stage, entry), data, { flag: 'wx', mode: 0o600 });
			if (entriesAt(root).some((entry) => entry !== name)) {
				fs.rmSync(stage, { recursive: true });
				fs.unlinkSync(receipt);
				return prepareExisting();
			}
			fs.writeFileSync(path.join(stage, 'ready'), owner, { flag: 'wx', mode: 0o600 });
		} catch (error) {
			fs.rmSync(stage, { recursive: true, force: true });
			fs.rmSync(receipt, { force: true });
			throw error;
		}
		publishStarter(root, stage);
		fs.unlinkSync(receipt);
	} finally {
		releaseOwnerLock(lock, acquired.owner);
	}
}

function restoreReleaseStarterFiles(root: string, archive: string, report: (message: string) => void): void {
	const restored = createDataFolders(root);
	let accessFailed = false;
	const missing = starterNames.filter((name) => {
		try {
			return !fs.lstatSync(path.join(root, name), { throwIfNoEntry: false });
		} catch {
			accessFailed = true;
			return false;
		}
	});

	let files = new Map<string, Buffer>();
	try {
		if (missing.length) files = readStarter(archive, missing);
	} catch {
		// An existing profile can still use its own files and the built-in defaults.
		global.console.warn(`Could not restore missing AniDL starter files. Extract a fresh copy of ${dataArchiveName} beside the executable and retry.`);
	}
	for (const [name, data] of files) {
		try {
			if (seedFile(path.join(root, name), () => data)) restored.push(name);
		} catch {
			accessFailed = true;
		}
	}
	if (restored.length) report(`Restored AniDL profile entries in ${root}:\n  ${restored.join('\n  ')}`);
	if (accessFailed) global.console.warn('Could not check or restore all AniDL starter files. Check access to the data folder and retry.');
}

export function seedReleaseUserData(root: string, archive: string, report = global.console.info): void {
	initializeProfile(root, () => restoreReleaseStarterFiles(root, archive, report), report, archive);
}

/** Stage the build's complete public starter tree before the release ZIP is created. */
export function stageReleaseUserData(root: string, templates: string): void {
	createDataFolders(root);
	for (const name of defaultsFiles) fs.copyFileSync(path.join(templates, 'config', name), path.join(root, 'config', name));
	copyBundledFonts(path.join(templates, 'fonts'), path.join(root, 'fonts'));
	for (const folder of starterEmptyFolders) fs.copyFileSync(path.join(templates, folder, '.keep'), path.join(root, folder, '.keep'));
}

/** Initialize from loose development templates while preserving existing files and symlinks. */
export function seedUserData(root: string, templates: string, report = global.console.info): void {
	initializeProfile(root, () => seedDevelopmentFiles(root, templates), report);
}

function seedDevelopmentFiles(root: string, templates: string): void {
	createDataFolders(root);
	const fontFiles = bundledFontFiles.filter((name) => name !== 'README.md');
	for (const name of defaultsFiles) seedFile(path.join(root, 'config', name), () => fs.readFileSync(path.join(templates, 'config', name)));
	const fontTemplates = [path.join(templates, 'fonts'), path.join(path.dirname(templates), 'fonts')].find(
		(folder) => fs.lstatSync(folder, { throwIfNoEntry: false })?.isDirectory() && fs.readdirSync(folder).some((name) => fontFiles.includes(name))
	);
	if (!fontTemplates) return;
	for (const name of fontFiles) {
		const source = path.join(fontTemplates, name);
		seedFile(path.join(root, 'fonts', name), () => (fs.lstatSync(source, { throwIfNoEntry: false })?.isFile() ? fs.readFileSync(source) : undefined));
	}
}
