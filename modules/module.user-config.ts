import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const defaultsFiles = ['cli-defaults.yml', 'bin-path.yml', 'dir-path.yml', 'gui.yml'];

/** Fill missing defaults from the shipped templates. Existing settings and symlinks take precedence. */
export function seedUserConfig(templates: string, directory: string): void {
	fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
	for (const name of defaultsFiles) {
		const target = path.join(directory, name);
		if (fs.lstatSync(target, { throwIfNoEntry: false })) continue;
		const staged = path.join(directory, `.config-default-${randomUUID()}.tmp`);
		try {
			fs.writeFileSync(staged, fs.readFileSync(path.join(templates, name)), { flag: 'wx', mode: 0o600 });
			// Publish the complete template without replacing a file created by another startup.
			fs.linkSync(staged, target);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
		} finally {
			fs.rmSync(staged, { force: true });
		}
	}
}
