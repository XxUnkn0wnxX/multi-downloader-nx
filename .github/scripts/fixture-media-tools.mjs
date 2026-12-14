import { accessSync, constants, statSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';

// Inspect PATH without starting a program. Actual tool failures must still fail the fixture.
export function findMediaTool(name, searchPath = process.env.PATH ?? '') {
	const files = process.platform === 'win32' ? [name + '.com', name + '.exe'] : [name];
	for (const entry of searchPath.split(path.delimiter)) {
		if (!entry) continue;
		const directory = process.platform === 'win32' ? entry.replace(/^"(.*)"$/, '$1') : entry;
		for (const file of files) {
			const candidate = path.resolve(directory, file);
			try {
				if (!statSync(candidate, { throwIfNoEntry: false })?.isFile()) continue;
				accessSync(candidate, constants.X_OK);
				return candidate;
			} catch (error) {
				if (!['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP'].includes(error.code)) throw error;
			}
		}
	}
}

export function findMuxTools(searchPath) {
	// Keep the checked paths even when a fixture launches a tool in a different directory.
	const names = ['ffmpeg', 'ffprobe', 'mkvmerge'];
	const tools = Object.fromEntries(names.map((name) => [name, findMediaTool(name, searchPath)]));
	return { tools, missing: names.filter((name) => !tools[name]) };
}
