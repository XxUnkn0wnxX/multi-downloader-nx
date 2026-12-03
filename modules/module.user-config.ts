import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { bundledFontFiles } from './module.archive-fonts';
import { dataArchiveName, readDataArchive } from './module.data-archive';

const defaultsFiles = ['cli-defaults.yml', 'bin-path.yml', 'dir-path.yml', 'gui.yml'];
export const starterEmptyFolders = ['widevine', 'playready', 'videos', 'logs', 'bin', 'instances'];
const dataFolders = ['config', 'fonts', ...starterEmptyFolders];

export function userDataDir(platform = process.platform, home = os.homedir(), appData = process.env.APPDATA): string {
	if (platform === 'win32') {
		const roaming = appData && path.win32.isAbsolute(appData) ? appData : path.win32.join(home, 'AppData', 'Roaming');
		return path.win32.join(roaming, 'AniDL');
	}
	return path.posix.join(home, '.AniDL');
}

function seedFile(target: string, read: () => Buffer | undefined): void {
	if (fs.lstatSync(target, { throwIfNoEntry: false })) return;
	const contents = read();
	if (!contents) return;
	const staged = path.join(path.dirname(target), `.anidl-default-${randomUUID()}.tmp`);
	try {
		fs.writeFileSync(staged, contents, { flag: 'wx', mode: 0o600 });
		// Publish the complete file without replacing a file created by another startup.
		try {
			fs.linkSync(staged, target);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'EEXIST') return;
			// Filesystems such as exFAT do not support hard links.
			fs.copyFileSync(staged, target, fs.constants.COPYFILE_EXCL);
		}
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
	} finally {
		fs.rmSync(staged, { force: true });
	}
}

function createDataFolders(root: string): void {
	for (const folder of dataFolders) fs.mkdirSync(path.join(root, folder), { recursive: true, mode: 0o700 });
}

/** Populate an unused release profile from the shipped starter archive. */
export function seedReleaseUserData(root: string, archive: string): void {
	const isEmpty = () => !fs.lstatSync(root, { throwIfNoEntry: false }) || fs.readdirSync(root).length === 0;
	if (isEmpty()) {
		const names = [...defaultsFiles.map((name) => `config/${name}`), ...bundledFontFiles.filter((name) => name !== 'README.md').map((name) => `fonts/${name}`)];
		const files = readDataArchive(archive, new Set(names));
		for (const name of names) if (!files.has(name)) throw new Error(`Missing ${name} in ${dataArchiveName}.`);
		// A concurrent startup or a user's file may have appeared while reading the archive.
		if (isEmpty()) {
			createDataFolders(root);
			for (const [name, data] of files) seedFile(path.join(root, name), () => data);
			return;
		}
	}
	createDataFolders(root);
}

/** Initialize from loose development templates while preserving existing files and symlinks. */
export function seedUserData(root: string, templates: string): void {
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
