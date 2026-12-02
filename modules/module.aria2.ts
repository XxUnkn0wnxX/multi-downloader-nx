import { execFile, spawn } from 'node:child_process';
import { lstat, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';

type Aria2Options = {
	executable: string;
	safeOptions: string[];
	concurrency: number;
	threads: number;
	retries: number;
	timeout: number;
	directory: string;
	userAgent?: string;
	signal?: AbortSignal;
	trace?: (url: string) => (result: string) => void;
};

const checkedExecutables = new Map<string, Promise<string[] | undefined>>();

export function aria2SafeOptions(executable: string): Promise<string[] | undefined> {
	let checked = checkedExecutables.get(executable);
	if (!checked) {
		checked = new Promise((resolve) => {
			execFile(executable, ['--no-conf=true', '--help=#all'], { timeout: 5_000, windowsHide: true }, (error, stdout) => {
				if (error) return resolve(undefined);
				const options = new Set([...stdout.matchAll(/^\s*(?:-\w,\s+)?--([\w-]+)/gm)].map((match) => match[1]));
				if (!['input-file', 'max-connection-per-server', 'stop-with-process', 'check-certificate'].every((name) => options.has(name))) return resolve(undefined);
				// Builds without these features do not recognize their options.
				resolve(['follow-metalink', 'follow-torrent', 'enable-rpc'].filter((name) => options.has(name)).map((name) => `--${name}=false`));
			});
		});
		checkedExecutables.set(executable, checked);
	}
	return checked;
}

export function isAria2Url(uri: string): boolean {
	// Whitespace in the input format can introduce another URI or an item option.
	if (!/^https?:\/\/[\x21-\x7e]+$/i.test(uri) || uri.includes('\\')) return false;
	const url = URL.parse(uri);
	return !!url && !url.username && !url.password;
}

export async function downloadAria2Parts(
	urls: string[],
	{ executable, safeOptions, concurrency, threads, retries, timeout, directory: parent, userAgent, signal, trace }: Aria2Options
): Promise<Buffer[]> {
	if (signal?.aborted) throw new Error('Media download cancelled.');
	if (!urls.length || !urls.every(isAria2Url)) throw new Error('Invalid aria2c segment URLs.');
	const directory = await mkdtemp(join(parent, '.anidl-aria2-'));
	const files = urls.map((_, index) => `segment-${index}`);
	const timeoutSeconds = Math.min(600, Math.max(1, Math.ceil(timeout / 1000)));
	const args = [
		'--input-file=-',
		`--dir=${directory}`,
		`--max-concurrent-downloads=${Math.min(concurrency, urls.length)}`,
		`--max-connection-per-server=${threads}`,
		`--split=${threads}`,
		'--min-split-size=1M',
		`--timeout=${timeoutSeconds}`,
		`--connect-timeout=${timeoutSeconds}`,
		`--max-tries=${retries}`,
		'--retry-wait=1',
		`--stop-with-process=${process.pid}`,
		'--file-allocation=none',
		'--no-conf=true',
		'--no-netrc=true',
		...safeOptions,
		...(userAgent ? ['--user-agent=' + userAgent] : []),
		'--auto-file-renaming=false',
		'--check-certificate=true',
		'--quiet=true'
	];
	const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/_proxy$/i.test(key)));
	const transfers: Array<(result: string) => void> = [];
	try {
		await new Promise<void>((resolve, reject) => {
			const child = spawn(executable, args, { env, stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
			let forceStop: ReturnType<typeof setTimeout> | undefined;
			const abort = () => {
				child.kill('SIGTERM');
				forceStop = setTimeout(() => child.kill('SIGKILL'), 5000);
			};
			const cleanup = () => {
				signal?.removeEventListener('abort', abort);
				if (forceStop) clearTimeout(forceStop);
			};
			signal?.addEventListener('abort', abort, { once: true });
			child.once('error', () => {
				cleanup();
				reject(new Error('Could not start aria2c.'));
			});
			child.once('close', (code) => {
				cleanup();
				if (signal?.aborted) reject(new Error('Media download cancelled.'));
				else if (code === 0) resolve();
				else reject(new Error(`aria2c transfer failed${code === null ? '.' : ` (exit ${code}).`}`));
			});
			child.stdin.on('error', () => {});
			if (signal?.aborted) abort();
			else {
				if (trace) for (const url of urls) transfers.push(trace(url));
				child.stdin.end(urls.map((uri, index) => `${uri}\n  out=${files[index]}\n`).join(''));
			}
		});
		const parts: Buffer[] = [];
		for (const file of files) {
			const target = join(directory, file);
			const stats = await lstat(target);
			if (!stats.isFile() || !stats.size) throw new Error('aria2c returned an empty or invalid segment.');
			parts.push(await readFile(target));
		}
		transfers.forEach((finish, index) => finish(`aria2c verified output: ${parts[index].byteLength} bytes`));
		return parts;
	} catch (error) {
		transfers.forEach((finish) => finish(`aria2c batch failed: ${error instanceof Error ? error.message : 'unknown error'}`));
		throw error;
	} finally {
		await rm(directory, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
	}
}
