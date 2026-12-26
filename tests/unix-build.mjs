import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import { removeFixture } from './fixture-files.mjs';

if (process.platform === 'darwin' || process.platform === 'linux') {
	const root = fileURLToPath(new URL('../', import.meta.url));
	const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'AniDL dev build ')));
	const checkout = path.join(work, 'source & tools');
	const bin = path.join(work, 'bin');
	const receipt = path.join(checkout, 'calls');
	try {
		fs.mkdirSync(bin);
		fs.mkdirSync(path.join(checkout, 'tools'), { recursive: true });
		for (const file of ['dev-build-linux.sh', 'dev-build-macos.zsh', 'tools/dev-build.sh', 'tools/install-build-tool.sh']) {
			fs.copyFileSync(path.join(root, file), path.join(checkout, file));
		}
		fs.writeFileSync(path.join(checkout, 'pnpm-lock.yaml'), 'fixture');
		const stub = (name, script) => fs.writeFileSync(path.join(bin, name), '#!/bin/sh\n' + script + '\n', { mode: 0o755 });
		stub('uname', 'if [ "$1" = -s ]; then echo "$OS_NAME"; else echo "$MACHINE"; fi');
		stub(
			'git',
			`echo "git $*" >>calls
case "$1:$SCENARIO" in
    --version:no-git|symbolic-ref:detached|rev-parse:no-upstream|pull:diverged|status:status-error) exit 1 ;;
    status:dirty) echo " M changed.ts" ;;
    status:untracked) if [ "$*" = 'status --porcelain --untracked-files=normal' ]; then echo '?? new.txt'; fi ;;
esac`
		);
		stub('node', '[ "$SCENARIO" != old-node ]');
		stub('7z', 'echo "unexpected launcher archiver check" >>calls\nexit 1');
		stub('npm', 'echo "unexpected install" >>calls\nexit 1');
		stub(
			'pnpm',
			`echo "pnpm $*" >>calls
case "$1:$SCENARIO" in
    --version:old-pnpm) echo 9.9.9 ;;
    --version:*) echo 12.31.0 ;;
    install:install-error|run:build-error) exit 1 ;;
esac`
		);
		const invoke = (osName, machine, scenario, args) => {
			fs.writeFileSync(receipt, '');
			// Linux runners can exercise the shared Darwin branch without installing zsh.
			const helper = osName === 'Darwin' && process.platform !== 'darwin';
			const launcher = osName === 'Darwin' ? 'dev-build-macos.zsh' : 'dev-build-linux.sh';
			const shell = !helper && osName === 'Darwin' ? '/bin/zsh' : '/bin/sh';
			const command = helper ? ['tools/dev-build.sh', 'macos'] : [path.join(checkout, launcher)];
			const result = spawnSync(shell, [...command, ...args], {
				cwd: helper ? checkout : work,
				env: { PATH: bin + ':/usr/bin:/bin', OS_NAME: osName, MACHINE: machine, SCENARIO: scenario },
				encoding: 'utf8',
				timeout: 5000
			});
			assert.ifError(result.error);
			return result;
		};
		const run = (scenario, { osName = 'Linux', machine = 'x86_64', args = [], status = 0 } = {}) => {
			const result = invoke(osName, machine, scenario, args);
			assert.equal(result.status, status, scenario + '\n' + result.stdout + result.stderr);
			assert.equal(result.stdout.includes('[AniDL] Ready'), status === 0);
			return fs.readFileSync(receipt, 'utf8').trim().split('\n');
		};
		for (const [osName, expected] of [
			['Darwin', 'Usage: ./dev-build-macos.zsh [--package | --local]'],
			['Linux', 'Usage: ./dev-build-linux.sh [--package | --local]']
		]) {
			const result = invoke(osName, 'x86_64', 'help', ['--help']);
			assert.equal(result.status, 0, result.stderr);
			assert.equal(result.stdout.trim(), expected);
			assert.equal(fs.readFileSync(receipt, 'utf8'), '');
		}
		const local = ['pnpm --version', 'pnpm install --frozen-lockfile', 'pnpm run prebuild-cli'];
		const linux = fs.existsSync('/etc/alpine-release') ? 'alpine' : 'linux';
		const packaged = [...local.slice(0, 2), 'pnpm run build-' + linux + '-x64-cli'];
		assert.deepEqual(run('snapshot'), packaged);
		for (const osName of ['Linux', 'Darwin']) assert.deepEqual(run('no-archiver', { osName, args: ['--local'] }), local);
		fs.mkdirSync(path.join(checkout, '.git'));
		const pull = 'git pull --ff-only --no-rebase --no-autostash --no-recurse-submodules';
		assert.deepEqual(run('rebuild').slice(-4), [pull, ...packaged]);
		assert.deepEqual(run('rebuild', { args: ['--local'] }).slice(-4), [pull, ...local]);
		for (const scenario of ['dirty', 'untracked', 'detached', 'no-upstream', 'no-git']) {
			const calls = run(scenario);
			assert(!calls.some((call) => call.startsWith('git pull')));
			assert.deepEqual(calls.slice(-3), packaged);
		}
		for (const [osName, machine, platform, args] of [
			['Darwin', 'x86_64', 'macos-x64', []],
			['Darwin', 'arm64', 'macos-arm64', ['--package']],
			['Linux', 'x86_64', linux + '-x64', ['--package']],
			['Linux', 'aarch64', linux + '-arm64', []]
		]) {
			const calls = run('package', { osName, machine, args });
			assert.deepEqual(calls.slice(-3), [local[0], local[1], 'pnpm run build-' + platform + '-cli']);
		}
		for (const scenario of ['diverged', 'status-error', 'old-node', 'old-pnpm']) {
			const calls = run(scenario, { status: 1 });
			assert(!calls.includes(local[1]));
			assert(!calls.includes('unexpected install'));
		}
		assert.equal(run('install-error', { status: 1 }).at(-1), local[1]);
		assert.equal(run('build-error', { status: 1 }).at(-1), packaged[2]);
		assert.deepEqual(run('invalid', { status: 1, args: ['--branch', 'other'] }), ['']);
		assert.deepEqual(run('invalid', { status: 1, args: ['--local', '--package'] }), ['']);
		const tools = path.join(checkout, '.tmp', 'build-tools', 'node_modules', '.bin');
		fs.mkdirSync(tools, { recursive: true });
		fs.renameSync(path.join(bin, 'pnpm'), path.join(tools, 'pnpm'));
		stub('pnpm', 'echo "old pnpm" >>calls\necho 9.9.9');
		assert.deepEqual(run('reuse').slice(-4), ['old pnpm', ...packaged]);
		fs.unlinkSync(path.join(checkout, 'pnpm-lock.yaml'));
		assert.deepEqual(run('missing-lockfile', { status: 1 }), ['']);

		// Simulate a terminal in the fixture copy. Only inert commands exist on this PATH.
		const installer = path.join(checkout, 'tools', 'install-build-tool.sh');
		const setup = (tool, answer, expected, ci = '') => {
			fs.writeFileSync(receipt, '');
			const result = spawnSync('/bin/sh', [installer, tool], {
				cwd: checkout,
				env: { PATH: bin, OS_NAME: 'Linux', CI: ci },
				input: answer,
				encoding: 'utf8',
				timeout: 5000
			});
			assert.ifError(result.error);
			assert.equal(result.status, expected ? 0 : 1, result.stdout + result.stderr);
			assert.equal(fs.readFileSync(receipt, 'utf8').trim(), expected);
		};
		for (const name of ['brew', 'npm', 'sudo']) stub(name, 'echo "' + name + ' $*" >>calls');
		setup('node', 'yes\n', '');
		fs.writeFileSync(installer, fs.readFileSync(installer, 'utf8').replace('[ -t 0 ] && [ -t 1 ]', 'true'));
		setup('node', 'yes\n', '', 'true');
		for (const answer of ['n\n', '\n', '']) setup('7zip', answer, '');
		setup('node', 'y\n', 'brew install node@22');
		setup('git', 'yes\n', 'brew install git');
		setup('7zip', 'Y\n', 'brew install sevenzip');
		setup('pnpm', 'YES\n', 'npm install --prefix .tmp/build-tools --no-save --no-package-lock --no-fund --no-audit pnpm@12.31.0');
		fs.unlinkSync(path.join(bin, 'brew'));
		stub('id', 'echo 1000');
		stub('apt-get', 'exit 1');
		setup('node', 'y\n', 'sudo apt-get install nodejs npm');
		setup('7zip', 'n\n', '');
	} finally {
		removeFixture(work);
	}
}
