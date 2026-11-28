import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, createReadStream, createWriteStream } from 'node:fs';
import { access, copyFile, lstat, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { release } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import releases from './crunchyroll-signin-runtimes.json';
import { withFileLock } from './module.crunchy-session-store';

const exec = promisify(execFile);
const launchEnv = { ...process.env };
const runtimeMarker = '.anidl-runtime';
const archiveLimit = 256 * 1024 * 1024;

type RuntimeAsset = { version: string; name: string; digest: string };

// Archive digests from the corresponding Electron release's SHASUMS256.txt.
const hashes: Record<string, string> = releases.sha256;

export const PHONE_RUNTIME_ERROR = 'CrunchyPhoneRuntimeError';

export function phoneWindowEnvironment(): NodeJS.ProcessEnv {
	return { ...launchEnv };
}

function runtimeError(message: string): Error {
	const error = new Error(message);
	error.name = PHONE_RUNTIME_ERROR;
	return error;
}

async function executableExists(file: string): Promise<boolean> {
	try {
		if (!(await stat(file)).isFile()) return false;
		await access(file, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

export function phoneWindowPath(): string {
	const dirnameForBuild = 'pkg' in process ? dirname(process.execPath) : join(__dirname, '..');
	return join(dirnameForBuild, 'crunchyroll-phone-signin.cjs');
}

function findAsset(version: string, platform: string, arch: string): RuntimeAsset | undefined {
	const key = `${version}-${platform}-${arch}`;
	const digest = hashes[key];
	return digest ? { version, name: `electron-v${key}`, digest } : undefined;
}

function runtimeAsset(): RuntimeAsset | undefined {
	const platform = process.platform;
	if (platform !== 'darwin') return findAsset(releases.defaultVersion, platform, process.arch);
	const darwin = Number(release().split('.')[0]);
	if (darwin < releases.macOS.minimumDarwin) return;
	return findAsset(releases.macOS.version, platform, process.arch);
}

async function isAlpineLinux(): Promise<boolean> {
	return (
		process.platform === 'linux' &&
		(await access('/etc/alpine-release').then(
			() => true,
			() => false
		))
	);
}

function runtimeRoot(): string {
	const directory = dirname(phoneWindowPath());
	return !('pkg' in process) && __filename.endsWith('.ts') ? join(directory, 'lib') : directory;
}

async function writeVerifiedArchive(source: Readable, file: string, expected: string): Promise<void> {
	process.stdout.write('Verifying the Crunchyroll sign-in runtime ZIP.\n');
	const digest = createHash('sha256');
	let received = 0;
	await pipeline(
		source,
		new Transform({
			transform(chunk: Buffer, _encoding, done) {
				received += chunk.length;
				if (received > archiveLimit) return done(new Error('Archive exceeds the size limit'));
				digest.update(chunk);
				done(null, chunk);
			}
		}),
		createWriteStream(file, { flags: 'wx', mode: 0o600 })
	);
	if (digest.digest('hex') !== expected) throw new Error('Unexpected archive checksum');
}

async function downloadArchive(asset: RuntimeAsset, file: string): Promise<void> {
	const response = await fetch(`https://github.com/electron/electron/releases/download/v${asset.version}/${asset.name}.zip`, { signal: AbortSignal.timeout(240_000) });
	if (!response.ok || !response.body) throw new Error(`Could not download ${asset.name} (HTTP ${response.status})`);
	await writeVerifiedArchive(Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]), file, asset.digest);
}

async function validCachedArchive(file: string, expected: string): Promise<boolean> {
	try {
		const info = await stat(file);
		if (!info.isFile() || info.size > archiveLimit) return false;
		const hash = createHash('sha256');
		for await (const chunk of createReadStream(file)) hash.update(chunk);
		return hash.digest('hex') === expected;
	} catch {
		return false;
	}
}

async function cachedArchive(asset: RuntimeAsset, directory: string): Promise<string> {
	const file = join(directory, `${asset.name}.zip`);
	if (await validCachedArchive(file, asset.digest)) return file;

	await mkdir(directory, { recursive: true, mode: 0o700 });
	const staging = await mkdtemp(join(directory, 'prepare-'));
	try {
		const archive = join(staging, 'runtime.zip');
		process.stdout.write(`Downloading ${asset.name} for Crunchyroll sign-in.\n`);
		await downloadArchive(asset, archive);
		await rename(archive, file);
		return file;
	} finally {
		await removeStaging(staging);
	}
}

async function removeStaging(staging: string): Promise<void> {
	await rm(staging, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {});
}

async function buildAsset(build?: string): Promise<RuntimeAsset | undefined> {
	if (!build) return (await isAlpineLinux()) ? undefined : runtimeAsset();
	const [platform, arch] = build.split('-');
	const targets: Record<string, string> = { windows: 'win32', macos: 'darwin', linux: 'linux', linuxstatic: 'linux' };
	const target = targets[platform];
	if (!target || (arch !== 'x64' && arch !== 'arm64')) return;
	const version = target === 'darwin' ? releases.macOS.version : releases.defaultVersion;
	const asset = findAsset(version, target, arch);
	if (!asset) throw new Error(`Missing Electron archive checksum for ${version} (${build})`);
	return asset;
}

export async function stagePhoneRuntimeArchive(buildDirectory: string, build?: string): Promise<void> {
	const asset = await buildAsset(build);
	if (!asset) return;
	const configured = launchEnv.ANIDL_CRUNCHY_ARCHIVE_CACHE;
	const buildCache = configured && isAbsolute(configured) ? configured : join(runtimeRoot(), '..', '.tmp', 'electron-archives');
	const source = await cachedArchive(asset, buildCache);
	const destination = join(buildDirectory, `${asset.name}.zip`);
	if (resolve(source) !== resolve(destination)) {
		await mkdir(buildDirectory, { recursive: true, mode: 0o700 });
		await copyFile(source, destination);
	}
}

async function copyBundledArchive(asset: RuntimeAsset, destination: string): Promise<boolean> {
	const file = join(runtimeRoot(), `${asset.name}.zip`);
	if (
		!(await stat(file).then(
			(entry) => entry.isFile(),
			() => false
		))
	)
		return false;
	try {
		await writeVerifiedArchive(createReadStream(file), destination, asset.digest);
		return true;
	} catch {
		await rm(destination, { force: true });
		process.stdout.write('The bundled Crunchyroll sign-in archive failed verification.\n');
		return false;
	}
}

async function installationState(directory: string, executable: string, digest: string): Promise<'missing' | 'ready' | 'replace'> {
	const info = await lstat(directory).catch((error: NodeJS.ErrnoException) => {
		if (error.code !== 'ENOENT') throw error;
	});
	if (!info) return 'missing';
	const marker = info.isDirectory()
		? await readFile(join(directory, runtimeMarker), 'utf8').catch((error: NodeJS.ErrnoException) => {
				if (error.code !== 'ENOENT') throw error;
			})
		: undefined;
	if (!marker || !/^[a-f0-9]{64}$/.test(marker)) {
		throw runtimeError(
			`AniDL found an existing electron-runtime folder it did not create. Move it outside the AniDL folder, then retry sign-in. It was left unchanged:\n${directory}`
		);
	}
	return marker === digest && (await executableExists(executable)) ? 'ready' : 'replace';
}

export async function resolvePhoneRuntime(log?: (line: string) => void): Promise<string> {
	log?.(`checking helper=${JSON.stringify(phoneWindowPath())} platform=${process.platform}/${process.arch}`);
	const helperExists = await stat(phoneWindowPath()).then(
		(entry) => entry.isFile(),
		() => false
	);
	if (!helperExists) throw runtimeError('The Crunchyroll sign-in helper is missing. Keep the files from the AniDL build together.');
	const override = launchEnv.ANIDL_CRUNCHY_PHONE_WEBVIEW;
	if (override) {
		log?.(`checking executable override=${JSON.stringify(override)}`);
		if (isAbsolute(override) && (await executableExists(override))) return override;
		throw runtimeError('Set ANIDL_CRUNCHY_PHONE_WEBVIEW to the absolute path of a working Electron executable.');
	}
	const asset = runtimeAsset();
	const linux = process.platform === 'linux';
	if (!asset || (await isAlpineLinux()) || (linux && !launchEnv.DISPLAY && !launchEnv.WAYLAND_DISPLAY)) {
		throw runtimeError('The Crunchyroll sign-in window needs a supported desktop session. Use --device androidtv or import a browser cookie with --token.');
	}
	const mac = process.platform === 'darwin';
	const windows = process.platform === 'win32';
	const root = runtimeRoot();
	const installed = join(root, 'electron-runtime');
	const executableName = mac ? 'Electron.app/Contents/MacOS/Electron' : windows ? 'electron.exe' : 'electron';
	const executable = join(installed, executableName);
	const systemRoot = launchEnv.SystemRoot;
	const extractor = mac
		? '/usr/bin/ditto'
		: windows
			? join(systemRoot && isAbsolute(systemRoot) ? systemRoot : 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
			: 'unzip';
	let staging: string | undefined;
	try {
		log?.(`checking runtime=${JSON.stringify(installed)} archive=${JSON.stringify(join(root, `${asset.name}.zip`))}`);
		const state = await installationState(installed, executable, asset.digest);
		log?.(state === 'ready' ? `reusing executable=${JSON.stringify(executable)}` : `runtime installation state=${state}`);
		if (state === 'ready') return executable;
		if (linux) {
			try {
				await exec(extractor, ['-v'], { timeout: 3000, env: launchEnv });
			} catch {
				throw runtimeError('Install unzip to prepare the Crunchyroll sign-in window on Linux.');
			}
		}
		await mkdir(root, { recursive: true, mode: 0o700 });
		staging = await mkdtemp(join(root, '.electron-runtime-'));
		const archive = join(staging, 'runtime.zip');
		const unpacked = join(staging, 'runtime');
		const bundled = await copyBundledArchive(asset, archive);
		if (!bundled) {
			process.stdout.write('Downloading Electron for the Crunchyroll sign-in window.\n');
			await downloadArchive(asset, archive);
		}
		await mkdir(unpacked, { mode: 0o700 });
		const args = mac
			? ['-x', '-k', archive, unpacked]
			: windows
				? ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', 'Expand-Archive -LiteralPath ./runtime.zip -DestinationPath ./runtime -ErrorAction Stop']
				: ['-q', archive, '-d', unpacked];
		if (windows && log) {
			const last = args.length - 1;
			args[last] = `[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); ${args[last]} -Verbose`;
		}
		log?.(`extractor=${JSON.stringify(extractor)} argv=${JSON.stringify(args)} cwd=${JSON.stringify(staging)} source=${bundled ? 'bundled' : 'download'}`);
		process.stdout.write('Extracting the Crunchyroll sign-in runtime.\n');
		const extraction = exec(extractor, args, { cwd: staging, timeout: 120_000, windowsHide: true, env: launchEnv, ...(log && { maxBuffer: Infinity }) });
		if (log) {
			const logOutput = (output: { stdout?: string; stderr?: string }) => {
				log(`extractor stdout:\n${output?.stdout || '[empty]'}`);
				log(`extractor stderr:\n${output?.stderr || '[empty]'}`);
			};
			await extraction.then(logOutput, (error) => {
				logOutput(error);
				throw error;
			});
		} else await extraction;
		if (!(await executableExists(join(unpacked, executableName)))) throw new Error('Runtime executable missing');
		await writeFile(join(unpacked, runtimeMarker), asset.digest, { flag: 'wx', mode: 0o600 });
		const previous = join(staging, 'previous');
		const lock = join(root, '.electron-runtime-install');
		const published = await withFileLock(lock, `${lock}.lock`, async () => {
			if (!bundled) {
				// A locked ZIP can still be used by another process. The staged extraction is already verified.
				await rename(archive, join(root, `${asset.name}.zip`)).catch(() => {
					process.stdout.write('The sign-in runtime is ready, but AniDL could not save the replacement Electron ZIP.\n');
				});
			}
			const observed = await lstat(installed).catch((error: NodeJS.ErrnoException) => {
				if (error.code !== 'ENOENT') throw error;
			});
			const state = await installationState(installed, executable, asset.digest);
			if (state === 'ready') return executable;
			if (state === 'replace') await rename(installed, previous);
			try {
				if (state === 'replace') {
					const moved = await lstat(previous);
					if (!observed || moved.dev !== observed.dev || moved.ino !== observed.ino) throw runtimeError('The electron-runtime folder changed during setup. Try again.');
					await installationState(previous, join(previous, executableName), asset.digest);
				}
				await rename(unpacked, installed);
			} catch (error) {
				if (state === 'replace') {
					try {
						await rename(previous, installed);
					} catch {
						staging = undefined; // Keep the backup available for recovery.
						throw runtimeError(`Could not restore the previous sign-in runtime. Close AniDL, then move this folder back to electron-runtime.\n${previous}`);
					}
				}
				throw error;
			}
			return executable;
		});
		if (!published) throw runtimeError('Another AniDL process is preparing the sign-in runtime. Try again in a moment.');
		log?.(`runtime ready=${JSON.stringify(published)}`);
		return published;
	} catch (error) {
		const native = error as NodeJS.ErrnoException;
		log?.(`runtime setup failed: ${native.name ?? 'Error'} code=${native.code ?? 'none'} syscall=${native.syscall ?? 'none'}`);
		if (error instanceof Error && error.name === PHONE_RUNTIME_ERROR) throw error;
		if (['EACCES', 'EPERM', 'EROFS', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '')) {
			throw runtimeError('Close any sign-in window and make sure the AniDL folder is writable, then try again.');
		}
		throw runtimeError('Could not prepare the Crunchyroll sign-in window. Check your connection and desktop requirements, then try again.');
	} finally {
		if (staging) await removeStaging(staging);
	}
}
