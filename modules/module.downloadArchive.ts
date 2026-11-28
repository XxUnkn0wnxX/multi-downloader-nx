import * as path from 'path';
import * as fs from 'fs';
import { randomUUID } from 'node:crypto';
import type { ArgvType } from './module.app-args';
import { workingDir } from './module.cfg-loader';
import { withFileLock } from './module.crunchy-session-store';

export const archiveFile = path.join(workingDir, 'config', 'archive.json');

export type ItemType = {
	id: string;
	already: string[];
}[];

type ArchiveKind = { service: 'crunchy'; type: 's' | 'srz' } | { service: 'hidive' | 'adn'; type: 's' };
type ArchiveLists = Partial<Record<ArchiveKind['type'], ItemType>>;
export type DataType = Partial<Record<ArchiveKind['service'], ArchiveLists>>;

const loadData = (file = archiveFile): DataType => {
	if (!fs.existsSync(file)) return {};
	const contents = fs.readFileSync(file, 'utf8').trim();
	return contents ? JSON.parse(contents) : {};
};

const addToArchive = async (kind: ArchiveKind, id: string, completed: string[] = []) => {
	const file = fs.lstatSync(archiveFile, { throwIfNoEntry: false })?.isSymbolicLink() ? fs.realpathSync(archiveFile) : archiveFile;
	const saved = await withFileLock(file, `${file}.lock`, async () => {
		const data = loadData(file);
		const lists = (data[kind.service] ??= kind.service === 'crunchy' ? { s: [], srz: [] } : { s: [] });
		const entries = (lists[kind.type] ??= []);
		const entry = entries.find((item) => item.id === id);
		const episodes = [...new Set(completed)];
		if (entry) {
			const additions = episodes.filter((episode) => !entry.already.includes(episode));
			if (!additions.length) return true;
			entry.already.push(...additions);
		} else {
			entries.push({ id, already: episodes });
		}
		const temporary = `${file}.${randomUUID()}.tmp`;
		const previous = fs.statSync(file, { throwIfNoEntry: false });
		try {
			fs.writeFileSync(temporary, JSON.stringify(data, null, 4), { flag: 'wx', mode: previous ? previous.mode & 0o777 : undefined });
			fs.renameSync(temporary, file);
		} finally {
			fs.rmSync(temporary, { force: true });
		}
		return true;
	});
	if (!saved) throw new Error('Timed out waiting to update the download archive. Try again.');
};

const downloaded = (kind: ArchiveKind, id: string, episodes: string[]) => addToArchive(kind, id, episodes);

const makeCommand = (service: ArchiveKind['service']): Partial<ArgvType>[] => {
	const commands: Partial<ArgvType>[] = [];
	for (const [type, entries] of Object.entries(loadData()[service] ?? {})) {
		if (type !== 's' && !(service === 'crunchy' && type === 'srz')) continue;
		for (const entry of entries) {
			commands.push({
				but: true,
				all: false,
				service,
				e: entry.already.join(','),
				s: type === 's' ? entry.id : undefined,
				series: type === 'srz' ? entry.id : undefined
			});
		}
	}
	return commands;
};

export { addToArchive, downloaded, makeCommand };
