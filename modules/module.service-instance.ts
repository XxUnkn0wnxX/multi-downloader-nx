import fs from 'node:fs';
import path from 'node:path';
import { workingDir } from './module.working-dir';
import { acquireOwnerLock, releaseOwnerLock } from './module.crunchy-session-store';

/** Claim a provider for this process until process exit. */
export function claimServiceInstance(service: string): void {
	if (!/^[a-z0-9-]+$/.test(service)) throw new Error('Cannot claim an invalid service.');
	const directory = path.join(workingDir, 'instances');
	try {
		fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
	} catch {
		throw new Error(`Cannot create the ${service} instance lock. Check permissions and try again.`);
	}
	const lock = path.join(directory, `${service}.lock`);
	const acquired = acquireOwnerLock(path.join(directory, service), lock);
	if (acquired === 'busy') throw new Error(`Another AniDL instance is using ${service}. Wait for it to finish and try again.`);
	if (!acquired) throw new Error(`Cannot create the ${service} instance lock. Check permissions and try again.`);
	process.once('exit', () => releaseOwnerLock(lock, acquired.owner));
}
