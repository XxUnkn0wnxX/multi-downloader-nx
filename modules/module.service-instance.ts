import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { userConfigDir } from './module.working-dir';
import { acquireOwnerLock, releaseOwnerLock } from './module.crunchy-session-store';

/** Claim a provider for this process until process exit. */
export function claimServiceInstance(service: string): void {
	if (!/^[a-z0-9-]+$/.test(service)) throw new Error('Cannot claim an invalid service.');
	let directory: string;
	try {
		directory = path.join(userConfigDir(process.platform, os.userInfo().homedir), 'service-instances');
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
