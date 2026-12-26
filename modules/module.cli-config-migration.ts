import fs from 'fs';
import path from 'path';
import { randomUUID } from 'node:crypto';
import { TextDecoder } from 'node:util';
import yaml from 'yaml';

type Group = 'global' | 'crunchyroll' | 'hidive' | 'adn';
type Destination = { group: Group; key: string; providerPrefixed?: boolean };
type MigrationOptions = {
	destination: (key: string) => Destination | undefined;
	acquireLock: (file: string, lock: string) => { owner: string } | 'busy' | undefined;
	releaseLock: (lock: string, owner: string) => void;
};
type MigrationResult = { action: 'migrated'; file: string; backup: string };

/** Read just the active file before choosing a service lock. Leave migration to the normal loader. */
export function readCliDefaultsForSelection(cfgDir: string): Record<string, unknown> {
	let file = 'cli-defaults.user.yml';
	try {
		if (!fs.lstatSync(path.join(cfgDir, file), { throwIfNoEntry: false })) file = 'cli-defaults.yml';
		const target = path.join(cfgDir, file);
		if (!fs.statSync(target).isFile()) throw new Error();
		return yaml.parse(fs.readFileSync(target, 'utf8'), { logLevel: 'error' }) ?? {};
	} catch {
		// A parser error can quote values from the user's configuration.
		throw new Error(`Could not read ${file}. Check the YAML and file permissions.`);
	}
}

/** Prepare both CLI defaults files without loading logging or account state. */
export function prepareCliDefaultsAt(basePath: string, options: MigrationOptions, notify: (file: string, result?: MigrationResult, failed?: boolean) => void): void {
	let failed = false;
	for (const file of [`${basePath}.yml`, `${basePath}.user.yml`]) {
		try {
			const result = migrateCliDefaults(file, options);
			if (result) notify(file, result);
		} catch {
			failed = true;
			notify(file, undefined, true);
		}
	}
	if (failed) throw new Error('CLI defaults require review before use.');
}

const groups: Group[] = ['global', 'crunchyroll', 'hidive', 'adn'];

function flatDocument(original: Buffer): ReturnType<typeof yaml.parseDocument> | undefined {
	let document: ReturnType<typeof yaml.parseDocument>;
	try {
		document = yaml.parseDocument(new TextDecoder('utf-8', { fatal: true }).decode(original), { uniqueKeys: true });
		if (document.errors.length || (document.contents && !yaml.isMap(document.contents))) throw new Error();
		if (!document.contents) return;
		for (const group of groups) {
			const node = document.get(group, true);
			const resolved = yaml.isAlias(node) ? node.resolve(document) : node;
			if (resolved !== undefined && !yaml.isMap(resolved)) throw new Error();
			if (yaml.isMap(resolved) && resolved.items.some((pair) => !yaml.isScalar(pair.key) || typeof pair.key.value !== 'string')) throw new Error();
		}
		document.toJS();
	} catch {
		throw new Error('CLI defaults have invalid YAML or an invalid group structure.');
	}
	const root = document.contents as yaml.YAMLMap;
	if (groups.some((group) => document.has(group)) || !root.items.length) return;
	if (root.items.some((pair) => !yaml.isScalar(pair.key) || typeof pair.key.value !== 'string')) throw new Error('CLI default names must be strings.');
	return document;
}

/** Move flat defaults into provider groups, keeping the original bytes as a backup. */
export function migrateCliDefaults(file: string, options: MigrationOptions): MigrationResult | undefined {
	try {
		fs.lstatSync(file);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
		throw error;
	}
	const target = fs.realpathSync(file);
	if (!fs.statSync(target).isFile()) throw new Error('CLI defaults must be a regular file.');
	if (!flatDocument(fs.readFileSync(target))) return;
	const lock = `${target}.migration.lock`;
	let acquired: ReturnType<MigrationOptions['acquireLock']>;
	for (let attempt = 0; attempt < 40; attempt++) {
		acquired = options.acquireLock(target, lock);
		if (acquired !== 'busy') break;
		Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
	}
	if (!acquired || acquired === 'busy') throw new Error('Could not lock CLI defaults for migration. Try the command again.');
	let staged: string | undefined;
	let backup: string | undefined;
	let backupCreated = false;
	let published = false;
	try {
		const original = fs.readFileSync(target);
		const stat = fs.statSync(target);
		if (!stat.isFile()) throw new Error('CLI defaults must be a regular file.');
		if (fs.realpathSync(file) !== target) throw new Error('CLI defaults changed during migration. Try the command again.');
		const document = flatDocument(original);
		if (!document) return;
		const root = document.contents as yaml.YAMLMap;
		const entries = [...root.items];
		const priority = (entry: (typeof entries)[number]) => {
			const key = String((entry.key as yaml.Scalar).value);
			const target = options.destination(key);
			return target?.providerPrefixed ? 2 : !target || key === target.key ? 1 : 0;
		};
		entries.sort((left, right) => priority(right) - priority(left));
		for (const entry of entries) {
			const originalKey = String((entry.key as yaml.Scalar).value);
			const destination = options.destination(originalKey) ?? { group: 'global' as const, key: originalKey };
			if (!document.hasIn([destination.group, destination.key])) {
				if (!document.has(destination.group)) document.set(destination.group, document.createNode({}));
				(entry.key as yaml.Scalar).value = destination.key;
				(document.get(destination.group, true) as yaml.YAMLMap).items.push(entry);
			}
			const index = root.items.indexOf(entry);
			if (index >= 0) root.items.splice(index, 1);
		}
		const output = document.toString();
		const check = yaml.parseDocument(output, { uniqueKeys: true });
		if (check.errors.length) throw new Error('CLI defaults cannot be safely migrated.');
		check.toJS();
		let backupIndex = 0;
		let backupFd: number;
		while (true) {
			backup = `${target}.legacy${backupIndex ? `.${backupIndex}` : ''}.bak`;
			try {
				backupFd = fs.openSync(backup, 'wx', stat.mode & 0o7777);
				backupCreated = true;
				break;
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
				backupIndex++;
			}
		}
		try {
			fs.fchmodSync(backupFd, stat.mode & 0o7777);
			fs.writeFileSync(backupFd, original);
			fs.fsyncSync(backupFd);
		} finally {
			fs.closeSync(backupFd);
		}
		staged = path.join(path.dirname(target), `.${path.basename(target)}.${randomUUID()}.migration.tmp`);
		const fd = fs.openSync(staged, 'wx', stat.mode & 0o7777);
		try {
			fs.fchmodSync(fd, stat.mode & 0o7777);
			fs.writeFileSync(fd, output);
			fs.fsyncSync(fd);
		} finally {
			fs.closeSync(fd);
		}
		const current = fs.statSync(target);
		if (fs.realpathSync(file) !== target || current.dev !== stat.dev || current.ino !== stat.ino || current.mode !== stat.mode || !fs.readFileSync(target).equals(original)) {
			throw new Error('CLI defaults changed during migration. Try the command again.');
		}
		fs.renameSync(staged, target);
		staged = undefined;
		published = true;
		return { action: 'migrated', file, backup };
	} finally {
		if (staged) {
			try {
				fs.unlinkSync(staged);
			} catch {
				// A failed cleanup does not affect the original defaults or backup.
			}
		}
		if (!published && backupCreated && backup) {
			try {
				fs.unlinkSync(backup);
			} catch {
				// A failed cleanup leaves the original defaults untouched.
			}
		}
		options.releaseLock(lock, acquired.owner);
	}
}
