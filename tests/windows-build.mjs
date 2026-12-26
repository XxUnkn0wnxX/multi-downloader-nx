import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import { removeFixture } from './fixture-files.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');
const launcher = read('dev-build-windows.cmd');
const { scripts } = JSON.parse(read('package.json'));

// These developer entry points hit the same Windows npx failure as the compiler.
for (const command of [scripts.eslint, scripts.prettier, scripts['prettier:fix'], read('.husky/pre-commit'), read('.husky/commit-msg')]) {
	assert.match(command, /^pnpm exec /);
}
for (const target of ['x64', 'arm64']) {
	assert.equal(scripts['build-windows-' + target + '-cli'], 'pnpm run prebuild-cli --skip-signin-runtime && cd lib && node modules/build windows-' + target);
}
assert.match(launcher, /git pull --ff-only --no-rebase --no-autostash --no-recurse-submodules \|\| goto gitFailed/);
assert.match(launcher, /Usage: dev-build-windows\.cmd \[--package\^\|--local\^\|-h\^\|--help\]/);
assert(launcher.indexOf(':showUsage') < launcher.indexOf(':update'));
assert(launcher.indexOf('if not exist "pnpm-lock.yaml"') < launcher.indexOf(':update'));
assert.doesNotMatch(launcher, /\bgit (checkout|switch|reset|stash|clone|clean)|\bmklink\b|\bsetx\b|\bnpx\b/i);

if (process.platform === 'win32') {
	// Exercise cmd.exe itself using a fake Git checkout and no network, package installation or provider calls.
	const work = fs.mkdtempSync(path.join(os.tmpdir(), 'AniDL build & rebuild '));
	const bin = path.join(work, 'bin');
	const log = path.join(work, 'calls');
	const stub = (name, lines) => fs.writeFileSync(path.join(bin, name + '.cmd'), ['@echo off', '>>calls echo ' + name + ' %*', ...lines, 'exit /b 0', ''].join('\r\n'));
	try {
		fs.mkdirSync(bin);
		fs.writeFileSync(path.join(work, 'dev-build-windows.cmd'), launcher);
		fs.writeFileSync(path.join(work, 'pnpm-lock.yaml'), 'fixture');
		stub('git', [
			'if "%1"=="--version" if "%CASE%"=="no-git" exit /b 1',
			'if "%1"=="symbolic-ref" if "%CASE%"=="detached" exit /b 1',
			'if "%1"=="rev-parse" if "%CASE%"=="no-upstream" exit /b 1',
			'if "%1"=="status" if "%CASE%"=="status-error" exit /b 1',
			'if "%1"=="status" if "%CASE%"=="dirty" echo M modified.ts',
			// status.showUntrackedFiles=no hides this entry unless the caller explicitly requests it.
			'if "%CASE%"=="untracked" if "%*"=="status --porcelain --untracked-files=normal" echo ?? local.txt',
			'if "%1"=="pull" if "%CASE%"=="diverged" exit /b 1'
		]);
		stub('pnpm', [
			'if "%1"=="--version" if "%CASE%"=="old-pnpm" (echo 9.9.9) else (echo 12.31.0)',
			'if "%1"=="install" if "%CASE%"=="install-failed" exit /b 1',
			'if "%1"=="run" if "%CASE%"=="build-failed" exit /b 1'
		]);
		let lastOutput = '';
		const run = (scenario, status = 0, args = []) => {
			fs.writeFileSync(log, '');
			const env = {
				SystemRoot: process.env.SystemRoot,
				ComSpec: process.env.ComSpec,
				TEMP: work,
				TMP: work,
				ProgramFiles: work,
				APPDATA: work,
				LOCALAPPDATA: work,
				PROCESSOR_ARCHITECTURE: scenario === 'arm64' ? 'ARM64' : 'AMD64',
				PATH: [bin, ...(scenario === 'no-node' ? [] : [path.dirname(process.execPath)]), path.join(process.env.SystemRoot, 'System32')].join(';'),
				PATHEXT: '.COM;.EXE;.BAT;.CMD',
				CI: 'true',
				CASE: scenario
			};
			const result = spawnSync(env.ComSpec, ['/d', '/c', 'dev-build-windows.cmd ' + args.join(' ')], { cwd: work, env, encoding: 'utf8', timeout: 15000 });
			assert.ifError(result.error);
			assert.equal(result.status, status, scenario + '\n' + result.stdout + result.stderr);
			assert.equal(result.stdout.includes('[AniDL] Ready'), status === 0 && !scenario.startsWith('help-') && !args.includes('--install-7zip'));
			lastOutput = result.stdout;
			return fs.readFileSync(log, 'utf8').trim().split(/\r?\n/);
		};
		const build = ['pnpm install --frozen-lockfile', 'pnpm run build-windows-x64-cli'];
		for (const [scenario, arg] of [
			['help-long', '--help'],
			['help-short', '-h']
		]) {
			assert.deepEqual(run(scenario, 0, [arg]), ['']);
			assert.match(lastOutput, /Usage: dev-build-windows\.cmd/);
		}
		for (const args of [['--bad'], ['--local', '--package']]) assert.deepEqual(run('invalid-args', 2, args), ['']);
		assert.deepEqual(run('snapshot'), ['pnpm --version', ...build]);
		fs.mkdirSync(path.join(work, '.git'));
		for (const scenario of ['detached', 'no-upstream', 'dirty', 'untracked']) {
			const calls = run(scenario);
			assert(!calls.some((call) => call.startsWith('git pull')));
			assert.deepEqual(calls.slice(-2), build);
		}
		const pull = 'git pull --ff-only --no-rebase --no-autostash --no-recurse-submodules';
		assert.deepEqual(run('rebuild').slice(-4), [pull, 'pnpm --version', ...build]);
		assert.equal(run('arm64').at(-1), 'pnpm run build-windows-arm64-cli');
		assert.deepEqual(run('package-flag', 0, ['--package']).slice(-2), build);
		assert.deepEqual(run('local', 0, ['--local']).slice(-2), ['pnpm install --frozen-lockfile', 'pnpm run prebuild-cli']);
		assert.match(lastOutput, /Building the local CLI without packaging/);
		assert.match(lastOutput, /Ready in lib\\index\.js/);
		const lockfile = path.join(work, 'pnpm-lock.yaml');
		fs.unlinkSync(lockfile);
		assert.deepEqual(run('missing-lock', 1), ['']);
		fs.writeFileSync(lockfile, 'fixture');
		const noGit = run('no-git');
		assert.deepEqual(noGit.slice(0, 3), ['git --version', 'git --version', 'git --version']);
		assert.deepEqual(noGit.slice(-2), build);
		assert.equal(run('diverged', 1).at(-1), pull);
		assert.equal(run('status-error', 1).at(-1), 'git status --porcelain --untracked-files=normal');
		assert.equal(run('install-failed', 1).at(-1), build[0]);
		assert.equal(run('build-failed', 1).at(-1), build[1]);
		assert(!run('old-pnpm', 1).includes(build[0]));
		assert(!run('no-node', 1).includes('pnpm --version'));
		// A previous guided install must be usable on the next run, even with an older global pnpm.
		const local = path.join(work, '.tmp', 'build-tools', 'node_modules', '.bin');
		fs.mkdirSync(local, { recursive: true });
		fs.renameSync(path.join(bin, 'pnpm.cmd'), path.join(local, 'pnpm.cmd'));
		stub('pnpm', ['echo 9.9.9']);
		assert.deepEqual(run('local-pnpm').slice(-4), ['pnpm --version', 'pnpm --version', ...build]);

		// The packaging preflight can request just the installer, never a recursive pull or build.
		const install = ['--install-7zip'];
		assert.deepEqual(run('unattended', 1, install), ['']);
		const interactive = launcher
			.replace('if defined CI goto toolsReady', 'set "interactive=yes"\r\ngoto toolsReady')
			.replaceAll('"%SystemRoot%\\System32\\choice.exe"', 'call confirm.cmd')
			.replaceAll('"%LOCALAPPDATA%\\Microsoft\\WindowsApps\\winget.exe"', 'call installer.cmd');
		fs.writeFileSync(path.join(work, 'dev-build-windows.cmd'), interactive);
		stub('confirm', ['if "%CASE%"=="decline" exit /b 2', 'if "%CASE%"=="cancel" exit /b 0', 'exit /b 1']);
		stub('installer', ['if "%CASE%"=="unavailable" exit /b 1', 'if "%1"=="install" if "%CASE%"=="error" exit /b 3']);
		const check = 'installer --version';
		const consent = 'confirm /C YN /M "Install 7-Zip with WinGet"';
		const approved = [check, consent, 'installer install --id 7zip.7zip --exact --source winget --no-upgrade'];
		assert.deepEqual(run('unavailable', 1, install), [check]);
		for (const scenario of ['decline', 'cancel']) assert.deepEqual(run(scenario, 1, install), [check, consent]);
		assert.deepEqual(run('error', 3, install), approved);
		assert.deepEqual(run('approve', 0, install), approved);
	} finally {
		removeFixture(work);
	}
}
