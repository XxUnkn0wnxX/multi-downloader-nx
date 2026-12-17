import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { require as requireTs } from 'tsx/cjs/api';
import { removeFixture } from './fixture-files.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { copyTerminalLaunchers } = requireTs('../modules/module.archive-launchers.ts', import.meta.url);
const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'anidl-launcher-')));
try {
	const install = path.join(work, 'installation with spaces');
	const bin = path.join(work, 'bin');
	fs.mkdirSync(install);
	fs.mkdirSync(bin);
	copyTerminalLaunchers(root, install);
	const linux = path.join(install, 'open-here-linux.sh');
	const mac = path.join(install, 'open-here-macos.command');
	const windows = 'open-powershell-here.bat';
	assert.deepEqual(fs.readFileSync(path.join(install, windows)), fs.readFileSync(path.join(root, 'modules', windows)));
	if (process.platform === 'linux' || process.platform === 'darwin') {
		for (const launcher of [linux, mac]) assert.equal(fs.statSync(launcher).mode & 0o777, 0o755);
		const receipt = path.join(work, 'receipt');
		const shell = path.join(work, 'user shell');
		const executable = (file, text) => fs.writeFileSync(file, `#!/bin/sh\n${text}\n`, { mode: 0o755 });
		const record = 'printf "%s\\n" "$PWD" "$@" > "$ANIDL_TEST_RECEIPT"';
		executable(shell, record);
		executable(path.join(bin, 'uname'), 'printf "%s\\n" "$ANIDL_TEST_PLATFORM"');
		executable(path.join(bin, 'getent'), 'printf "fixture:x:1:1:Fixture:/tmp:%s\\n" "$ANIDL_TEST_SHELL"');
		executable(path.join(bin, 'dscl'), 'printf "UserShell: %s\\n" "$ANIDL_TEST_SHELL"');
		for (const command of ['open', 'x-terminal-emulator']) executable(path.join(bin, command), record);
		const env = {
			...process.env,
			PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
			ANIDL_TEST_RECEIPT: receipt,
			ANIDL_TEST_SHELL: shell,
			SHELL: '/bin/sh'
		};
		const readReceipt = () => fs.readFileSync(receipt, 'utf8').trimEnd().split('\n');
		const quote = (value) => "'" + value.replace(/'/g, "'\\''") + "'";
		const runTty = (launcher, configuredShell, platform) => {
			const command = ['/usr/bin/env', `SHELL=${configuredShell}`, launcher];
			const args = process.platform === 'darwin' ? ['-q', '/dev/null', ...command] : ['-q', '-e', '-c', command.map(quote).join(' '), '/dev/null'];
			const result = spawnSync('script', args, { cwd: work, env: { ...env, ANIDL_TEST_PLATFORM: platform }, input: '', encoding: 'utf8', timeout: 5000 });
			assert.ifError(result.error);
			assert.equal(result.status, 0, result.stderr);
			assert.deepEqual(readReceipt(), [install, '-i'], 'interactive shell starts in the installation folder');
			fs.unlinkSync(receipt);
		};
		runTty(linux, shell, 'Linux');
		runTty(mac, shell, 'Darwin');
		runTty(linux, '', 'Linux');
		runTty(mac, '/not-an-executable', 'Darwin');
		const runDesktop = (platform, display, launcher = linux, args = []) =>
			spawnSync('/bin/sh', [launcher, ...args], {
				cwd: work,
				env: { ...env, ANIDL_TEST_PLATFORM: platform, DISPLAY: display, WAYLAND_DISPLAY: '' },
				encoding: 'utf8',
				timeout: 5000
			});
		assert.equal(runDesktop('Linux', ':fixture').status, 0);
		assert.deepEqual(readReceipt(), [install, '-e', linux, '--inside-terminal']);
		fs.unlinkSync(receipt);
		assert.equal(runDesktop('Darwin', '').status, 0);
		assert.deepEqual(readReceipt(), [install, '-a', 'Terminal', mac]);
		fs.unlinkSync(receipt);
		const headless = runDesktop('Linux', '');
		assert.equal(headless.status, 1);
		assert.match(headless.stderr, /No supported desktop terminal found/);
		assert.equal(fs.existsSync(receipt), false);
		const noTty = runDesktop('Linux', ':fixture', linux, ['--inside-terminal']);
		assert.equal(noTty.status, 1);
		assert.match(noTty.stderr, /could not open an interactive terminal/);
		assert.equal(fs.existsSync(receipt), false, 'a failed terminal launch is not recursively retried');
	}
	process.stdout.write('Terminal launcher staging and available-platform shell checks passed.\n');
} finally {
	removeFixture(work);
}
