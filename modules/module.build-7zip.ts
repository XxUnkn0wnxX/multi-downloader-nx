import { spawnSync } from 'node:child_process';
import console from 'node:console';
import { existsSync } from 'node:fs';
import { join, win32 } from 'node:path';

function runs(file: string, arg: string) {
	return spawnSync(file, [arg], { stdio: 'ignore', windowsHide: true, timeout: 5000 }).status === 0;
}

function findWindows7Zip() {
	const { PATH, ProgramFiles, ProgramW6432, LOCALAPPDATA } = process.env;
	const directories = (PATH ?? '').split(';').map((dir) => dir.trim().replace(/^"(.+)"$/, '$1'));
	for (const root of [ProgramFiles, ProgramW6432, process.env['ProgramFiles(x86)'], LOCALAPPDATA && win32.join(LOCALAPPDATA, 'Programs')]) {
		if (root) directories.push(win32.join(root, '7-Zip'));
	}
	for (const directory of new Set(directories)) {
		if (!win32.isAbsolute(directory)) continue;
		const file = win32.join(directory, '7z.exe');
		if (existsSync(file) && runs(file, 'i')) return file;
	}
}

function findUnix7Zip() {
	return ['7z', '7zz'].find((name) => runs(name, 'i'));
}

// Only the source checkout has installer scripts. Never re-enter the complete build.
function offerInstall() {
	const { CI, SystemRoot } = process.env;
	if (!process.stdin.isTTY || !process.stdout.isTTY || (CI && CI !== 'false')) return false;
	const cwd = join(__dirname, '..');
	if (process.platform === 'win32') {
		if (!SystemRoot || !existsSync(join(cwd, 'dev-build-windows.cmd'))) return false;
		const cmd = win32.join(SystemRoot, 'System32', 'cmd.exe');
		return spawnSync(cmd, ['/d', '/c', '.\\dev-build-windows.cmd', '--install-7zip'], { cwd, stdio: 'inherit' }).status === 0;
	}
	const installer = join(cwd, 'tools', 'install-build-tool.sh');
	return existsSync(installer) && spawnSync('sh', [installer, '7zip'], { cwd, stdio: 'inherit' }).status === 0;
}

export function resolve7Zip(): string | undefined {
	const find = process.platform === 'win32' ? findWindows7Zip : findUnix7Zip;
	const found = find();
	if (found) return found;
	if (offerInstall()) {
		const installed = find();
		if (installed) return installed;
		console.error('[Build] The installer finished but 7-Zip is still unavailable.');
	}
	if (process.platform === 'win32') {
		console.error(
			'[Build] Could not run 7z.exe. Install 7-Zip from https://www.7-zip.org/ or run:\n  winget install --id 7zip.7zip --exact --source winget --no-upgrade\n' +
				'For a custom installation, add the folder containing 7z.exe to PATH in this terminal. Then retry the build.'
		);
	} else {
		console.error('[Build] Install 7-Zip and put 7z or 7zz on PATH. To compile without packaging, run pnpm run prebuild-cli.');
	}
}
