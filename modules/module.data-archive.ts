import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { crc32 } from 'node:zlib';

export const dataArchiveName = 'anidl-data.zip';
const archiveSizeLimit = 64 * 1024 * 1024;
const systemZipTimeout = 30_000;
type Entry = { size: number; checksum: number };

function invalidArchive(): Error {
	return new Error(`The shipped ${dataArchiveName} is invalid. Extract a fresh copy of the AniDL package.`);
}

function verifyEntry(data: Buffer, entry: Entry): Buffer {
	if (data.length !== entry.size || crc32(data) !== entry.checksum) throw invalidArchive();
	return data;
}

function runSystemZip(command: string, args: string[], expectedBytes: number, env: NodeJS.ProcessEnv, timeout = systemZipTimeout): Buffer {
	const child = spawnSync(command, args, { env, maxBuffer: Math.max(expectedBytes, 64 * 1024), timeout, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
	if (child.error || child.status !== 0) throw new Error(`The system ZIP extractor could not read ${dataArchiveName}.`);
	return child.stdout;
}

function readCompressedEntries(file: string, entries: Map<string, Entry>, files: Map<string, Buffer>): void {
	global.console.warn('[WARN] AniDL is using the system ZIP extractor for compressed starter files.');
	const archive = path.resolve(file);
	if (process.platform !== 'win32') {
		const unzip = process.platform === 'darwin' ? '/usr/bin/unzip' : 'unzip';
		const env = { ...process.env };
		delete env.UNZIP;
		delete env.UNZIPOPT;
		const deadline = performance.now() + systemZipTimeout;
		for (const [name, entry] of entries) {
			const remaining = Math.ceil(deadline - performance.now());
			if (remaining <= 0) throw new Error(`The system ZIP extractor timed out reading ${dataArchiveName}.`);
			files.set(name, verifyEntry(runSystemZip(unzip, ['-p', archive, name], entry.size, env, remaining), entry));
		}
		return;
	}

	const systemRoot = process.env.SystemRoot;
	const powershell = path.join(systemRoot && path.isAbsolute(systemRoot) ? systemRoot : 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
	const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$archive = [IO.Compression.ZipFile]::OpenRead($env:ANIDL_STARTER_ARCHIVE)
try {
    $output = [Console]::OpenStandardOutput()
    foreach ($name in (ConvertFrom-Json -InputObject $env:ANIDL_STARTER_ENTRIES)) {
        $stream = $archive.GetEntry($name).Open()
        try { $stream.CopyTo($output) } finally { $stream.Dispose() }
    }
} finally { $archive.Dispose() }
`;
	const size = [...entries.values()].reduce((total, entry) => total + entry.size, 0);
	const data = runSystemZip(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], size, {
		...process.env,
		ANIDL_STARTER_ARCHIVE: archive,
		ANIDL_STARTER_ENTRIES: JSON.stringify([...entries.keys()])
	});
	if (data.length !== size) throw invalidArchive();
	let offset = 0;
	for (const [name, entry] of entries) {
		files.set(name, verifyEntry(data.subarray(offset, offset + entry.size), entry));
		offset += entry.size;
	}
}

/** Read only the requested starter files and verify them before publishing any of them. */
export function readDataArchive(file: string, wanted: ReadonlySet<string>): Map<string, Buffer> {
	const size = fs.statSync(file).size;
	if (size < 22 || size > archiveSizeLimit) throw invalidArchive();
	const zip = fs.readFileSync(file);
	if (zip.length !== size) throw invalidArchive();
	// Build writes a comment-free, single-disk ZIP.
	const end = zip.length - 22;
	if (zip.readUInt32LE(end) !== 0x06054b50 || zip.readUInt32LE(end + 4) !== 0 || zip.readUInt16LE(end + 20) !== 0) throw invalidArchive();
	const count = zip.readUInt16LE(end + 10);
	const start = zip.readUInt32LE(end + 16);
	if (zip.readUInt16LE(end + 8) !== count || start + zip.readUInt32LE(end + 12) !== end) throw invalidArchive();
	const files = new Map<string, Buffer>();
	const compressed = new Map<string, Entry>();
	let unpackedSize = 0;
	let entry = start;
	for (let i = 0; i < count; i++) {
		if (entry + 46 > end || zip.readUInt32LE(entry) !== 0x02014b50) throw invalidArchive();
		const nameLength = zip.readUInt16LE(entry + 28);
		const next = entry + 46 + nameLength + zip.readUInt16LE(entry + 30) + zip.readUInt16LE(entry + 32);
		if (next > end) throw invalidArchive();
		const name = zip.toString('utf8', entry + 46, entry + 46 + nameLength);
		if (wanted.has(name)) {
			const flags = zip.readUInt16LE(entry + 8);
			const method = zip.readUInt16LE(entry + 10);
			if (files.has(name) || compressed.has(name) || (flags & 1) !== 0) throw invalidArchive();
			const compressedSize = zip.readUInt32LE(entry + 20);
			const metadata = { size: zip.readUInt32LE(entry + 24), checksum: zip.readUInt32LE(entry + 16) };
			unpackedSize += metadata.size;
			if (unpackedSize > archiveSizeLimit || (method === 0 && compressedSize !== metadata.size)) throw invalidArchive();
			const offset = zip.readUInt32LE(entry + 42);
			if (offset + 30 > start || zip.readUInt32LE(offset) !== 0x04034b50) throw invalidArchive();
			const localNameEnd = offset + 30 + zip.readUInt16LE(offset + 26);
			const data = localNameEnd + zip.readUInt16LE(offset + 28);
			if (data + compressedSize > start) throw invalidArchive();
			if (zip.readUInt16LE(offset + 6) !== flags || zip.readUInt16LE(offset + 8) !== method || zip.toString('utf8', offset + 30, localNameEnd) !== name)
				throw invalidArchive();
			if (
				(flags & 8) === 0 &&
				(zip.readUInt32LE(offset + 14) !== metadata.checksum || zip.readUInt32LE(offset + 18) !== compressedSize || zip.readUInt32LE(offset + 22) !== metadata.size)
			)
				throw invalidArchive();
			if (method === 0) files.set(name, verifyEntry(zip.subarray(data, data + compressedSize), metadata));
			else compressed.set(name, metadata);
		}
		entry = next;
	}
	if (entry !== end) throw invalidArchive();
	if (compressed.size) readCompressedEntries(file, compressed, files);
	return files;
}
