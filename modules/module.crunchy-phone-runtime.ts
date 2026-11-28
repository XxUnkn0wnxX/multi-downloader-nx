import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, createReadStream, createWriteStream } from 'node:fs';
import { access, copyFile, mkdir, mkdtemp, rename, rm, stat } from 'node:fs/promises';
import { homedir, release } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import releases from '../config/crunchyroll-signin-runtimes.json';

const exec = promisify(execFile);
const launchEnv = { ...process.env };
const launchHome = homedir();
const archiveDirectory = 'crunchyroll-signin-runtime';
const archiveLimit = 256 * 1024 * 1024;
const macVersions: Record<number, string> = releases.macOS.versionsByDarwin;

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
	return findAsset(macVersions[darwin] ?? releases.defaultVersion, platform, process.arch);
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

function runtimeCache(): string {
	const mac = process.platform === 'darwin';
	const windows = process.platform === 'win32';
	const overrideCache = windows ? launchEnv.LOCALAPPDATA : launchEnv.XDG_CACHE_HOME;
	const base = mac
		? join(launchHome, 'Library', 'Caches')
		: overrideCache && isAbsolute(overrideCache)
			? overrideCache
			: windows
				? join(launchHome, 'AppData', 'Local')
				: join(launchHome, '.cache');
	return join(base, 'AniDL', 'phone-signin');
}

async function writeVerifiedArchive(source: Readable, file: string, expected: string): Promise<void> {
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

async function cachedArchive(asset: RuntimeAsset): Promise<string> {
	const configured = launchEnv.ANIDL_CRUNCHY_ARCHIVE_CACHE;
	const directory = configured && isAbsolute(configured) ? configured : join(runtimeCache(), 'archives');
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

async function buildAssets(build?: string): Promise<RuntimeAsset[]> {
	if (!build) {
		const asset = runtimeAsset();
		return asset && !(await isAlpineLinux()) ? [asset] : [];
	}
	const [platform, arch] = build.split('-');
	const targets: Record<string, string> = { windows: 'win32', macos: 'darwin', linux: 'linux', linuxstatic: 'linux' };
	const target = targets[platform];
	if (!target || (arch !== 'x64' && arch !== 'arm64')) return [];
	const versions = target === 'darwin' ? [...new Set([...Object.values(macVersions), releases.defaultVersion])] : [releases.defaultVersion];
	return versions.map((version) => {
		const asset = findAsset(version, target, arch);
		if (!asset) throw new Error(`Missing Electron archive checksum for ${version} (${build})`);
		return asset;
	});
}

export async function stagePhoneRuntimeArchives(buildDirectory: string, build?: string): Promise<void> {
	const assets = await buildAssets(build);
	if (assets.length === 0) return;
	const directory = join(buildDirectory, archiveDirectory);
	await mkdir(directory, { recursive: true, mode: 0o700 });
	for (const asset of assets) {
		const file = join(directory, `${asset.name}.zip`);
		await copyFile(await cachedArchive(asset), file);
	}
}

async function copyBundledArchive(asset: RuntimeAsset, destination: string): Promise<boolean> {
	const file = join(dirname(phoneWindowPath()), archiveDirectory, `${asset.name}.zip`);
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

export async function resolvePhoneRuntime(): Promise<string> {
	const helperExists = await stat(phoneWindowPath()).then(
		(entry) => entry.isFile(),
		() => false
	);
	if (!helperExists) throw runtimeError('The Crunchyroll sign-in helper is missing. Keep the files from the AniDL build together.');
	const override = launchEnv.ANIDL_CRUNCHY_PHONE_WEBVIEW;
	if (override) {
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
	const cache = runtimeCache();
	const installed = join(cache, asset.name);
	const executableName = mac ? 'Electron.app/Contents/MacOS/Electron' : windows ? 'electron.exe' : 'electron';
	const executable = join(installed, executableName);
	if (await executableExists(executable)) return executable;
	if (
		await stat(installed).then(
			() => true,
			() => false
		)
	) {
		// Another process could have finished publishing between the two checks.
		if (await executableExists(executable)) return executable;
		throw runtimeError(`Move the incomplete Crunchyroll sign-in runtime out of this folder, then try again.\n${installed}`);
	}

	const systemRoot = launchEnv.SystemRoot;
	const extractor = mac ? '/usr/bin/ditto' : windows ? join(systemRoot && isAbsolute(systemRoot) ? systemRoot : 'C:\\Windows', 'System32', 'tar.exe') : 'unzip';
	if (!mac && !windows) {
		try {
			await exec(extractor, ['-v'], { timeout: 3000, env: launchEnv });
		} catch {
			throw runtimeError('Install unzip to prepare the Crunchyroll sign-in window on Linux.');
		}
	}
	let staging: string | undefined;
	try {
		await mkdir(cache, { recursive: true, mode: 0o700 });
		staging = await mkdtemp(join(cache, 'prepare-'));
		const archive = join(staging, 'runtime.zip');
		const unpacked = join(staging, 'runtime');
		if (!(await copyBundledArchive(asset, archive))) {
			process.stdout.write('Downloading Electron for the Crunchyroll sign-in window.\n');
			await downloadArchive(asset, archive);
		}
		await mkdir(unpacked, { mode: 0o700 });
		const args = mac ? ['-x', '-k', archive, unpacked] : windows ? ['-xf', archive, '-C', unpacked] : ['-q', archive, '-d', unpacked];
		await exec(extractor, args, { timeout: 120_000, windowsHide: true, env: launchEnv });
		if (!(await executableExists(join(unpacked, executableName)))) throw new Error('Runtime executable missing');
		try {
			await rename(unpacked, installed);
		} catch (error) {
			if (!(await executableExists(executable))) throw error;
		}
		return executable;
	} catch {
		throw runtimeError('Could not prepare the Crunchyroll sign-in window. Check your connection and desktop requirements, then try again.');
	} finally {
		if (staging) await removeStaging(staging);
	}
}
