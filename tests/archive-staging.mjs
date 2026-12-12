import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { require as requireTs } from 'tsx/cjs/api';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { copyReleaseDocs } = requireTs('../modules/module.archive-docs.ts', import.meta.url);
const { copyBundledFonts } = requireTs('../modules/module.archive-fonts.ts', import.meta.url);
const { copyTerminalLaunchers } = requireTs('../modules/module.archive-launchers.ts', import.meta.url);
const { stageReleaseUserData } = requireTs('../modules/module.user-config.ts', import.meta.url);
const fixture = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'anidl-archive-staging-')));
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'anidl-developer-profile-')));

try {
	fs.copyFileSync(path.join(root, '.gitignore'), path.join(fixture, '.gitignore'));
	fs.copyFileSync(path.join(root, 'tsc.ts'), path.join(fixture, 'tsc.ts'));
	for (const dep of ['dotenv', 'ignore', 'yaml']) {
		fs.cpSync(fs.realpathSync(path.join(root, 'node_modules', dep)), path.join(fixture, 'node_modules', dep), { recursive: true });
	}
	fs.mkdirSync(path.join(fixture, 'modules'), { recursive: true });
	for (const module of [
		'module.archive-docs.ts',
		'module.archive-fonts.ts',
		'module.archive-launchers.ts',
		'module.fontsData.ts',
		'module.user-config.ts',
		'module.data-archive.ts',
		'module.crunchy-session-store.ts',
		'module.working-dir.ts'
	]) {
		fs.copyFileSync(path.join(root, 'modules', module), path.join(fixture, 'modules', module));
	}
	fs.writeFileSync(path.join(fixture, 'modules', 'module.args.ts'), 'export const args = [];\n');
	fs.writeFileSync(
		path.join(fixture, 'check-home.ts'),
		"import { ensureDataRoot, workingDir } from './modules/module.working-dir';\nensureDataRoot();\nprocess.stdout.write(workingDir);\n"
	);
	fs.mkdirSync(path.join(fixture, 'config-defaults'), { recursive: true });
	fs.cpSync(path.join(root, 'config-defaults'), path.join(fixture, 'config-defaults'), { recursive: true });
	const launchers = ['open-powershell-here.bat', 'open-here-linux.sh', 'open-here-macos.command'];
	for (const name of launchers) fs.copyFileSync(path.join(root, 'modules', name), path.join(fixture, 'modules', name));
	const sourceFonts = path.join(fixture, 'fonts');
	const expectedFonts = fs
		.readFileSync(path.join(fixture, '.gitignore'), 'utf8')
		.split(/\r?\n/)
		.filter((entry) => entry.startsWith('!/fonts/') && entry !== '!/fonts/')
		.map((entry) => entry.slice('!/fonts/'.length))
		.sort();
	copyBundledFonts(path.join(root, 'fonts'), sourceFonts);
	assert.deepEqual(fs.readdirSync(sourceFonts).sort(), expectedFonts);
	for (const file of ['DejaVuSans.ttf', 'MeeraInimai-Regular.ttf', 'NotoSansThai.ttf', 'Rubik-Regular.ttf', 'OFL.txt', 'DejaVu-LICENSE.txt']) {
		assert(expectedFonts.includes(file), file);
	}
	fs.writeFileSync(path.join(sourceFonts, 'arial.ttf'), 'synthetic additional font');
	fs.writeFileSync(path.join(sourceFonts, 'Rubik-Unlisted.ttf'), 'synthetic font outside the subtitle catalog');
	fs.writeFileSync(path.join(sourceFonts, 'NotoSans-Regular.ttf'), 'synthetic old loose font');

	const files = new Map([
		['.graphify/graph.json', Buffer.from('{}')],
		['.graphify/exports/fixture/Generated/index.md', Buffer.from('# Local graph\n')],
		['docs/nested/guide.md', Buffer.from('# Fixture guide\n', 'utf8')],
		['docs/nested/reference.bin', Buffer.from([0, 255, 1, 128, 13, 10])],
		['docs/nested/asset.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>\n', 'utf8')],
		['docs/nested/ignored.log', Buffer.from('local diagnostic fixture', 'utf8')],
		['docs/nested/license.wvd', Buffer.from('synthetic sidecar', 'utf8')],
		['docs/nested/certificate.CeRt', Buffer.from('synthetic sidecar', 'utf8')],
		['docs/nested/private.PeM', Buffer.from('synthetic sidecar', 'utf8')],
		['widevine/README.md', Buffer.from('# Public Widevine guide fixture\n', 'utf8')],
		['widevine/guide.md', Buffer.from('# Second public guide fixture\n', 'utf8')],
		['widevine/.private.md', Buffer.from('hidden markdown fixture', 'utf8')],
		['widevine/nested/nested-guide.md', Buffer.from('nested markdown fixture', 'utf8')],
		['widevine/device-fixture.bin', Buffer.from([9, 0, 7])],
		['widevine/device.wvd', Buffer.from('synthetic sidecar', 'utf8')],
		['widevine/certificate.CERT', Buffer.from('synthetic sidecar', 'utf8')],
		['widevine/private.PEM', Buffer.from('synthetic sidecar', 'utf8')],
		['widevine/nested/arbitrary.txt', Buffer.from('synthetic private sibling', 'utf8')],
		['playready/arbitrary.bin', Buffer.from([3, 2, 1])],
		['playready/device.WvD', Buffer.from('synthetic sidecar', 'utf8')],
		['playready/certificate.cert', Buffer.from('synthetic sidecar', 'utf8')],
		['playready/private.pem', Buffer.from('synthetic sidecar', 'utf8')],
		['playready/nested/fixture.txt', Buffer.from('synthetic private sibling', 'utf8')]
	]);
	for (const [relative, contents] of files) {
		const source = path.join(fixture, relative);
		fs.mkdirSync(path.dirname(source), { recursive: true });
		fs.writeFileSync(source, contents);
	}

	const links = ['docs/nested/misleading-guide.md', 'widevine/misleading-guide.md'];
	for (const relative of links) {
		try {
			fs.symlinkSync(path.join(fixture, 'widevine', 'private.PEM'), path.join(fixture, relative), 'file');
		} catch (error) {
			if (process.platform !== 'win32' || !['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) throw error;
		}
	}

	const customProfile = path.join(fixture, 'profiles', 'custom name');
	for (const dir of ['config', 'instances', 'widevine', 'playready']) fs.mkdirSync(path.join(customProfile, dir), { recursive: true });
	fs.writeFileSync(path.join(customProfile, 'config', 'private.json'), 'synthetic local state');
	fs.symlinkSync(customProfile, path.join(fixture, 'linked-profile'), process.platform === 'win32' ? 'junction' : 'dir');
	fs.writeFileSync(path.join(fixture, 'AGENTS.md'), 'local instructions');

	const bin = path.join(fixture, 'test-bin');
	fs.mkdirSync(bin);
	if (process.platform === 'win32') {
		fs.writeFileSync(path.join(bin, 'npx.cmd'), '@exit /b 0\r\n');
		fs.writeFileSync(path.join(bin, 'pnpm.cmd'), '@exit /b 0\r\n');
	} else {
		for (const command of ['npx', 'pnpm']) fs.writeFileSync(path.join(bin, command), '#!/usr/bin/env node\nprocess.exit(0);\n', { mode: 0o755 });
	}
	fs.writeFileSync(
		path.join(fixture, 'modules', 'module.crunchy-phone-runtime.ts'),
		'export async function stagePhoneRuntimeArchive(dir) { const fs = await import("node:fs"); fs.writeFileSync(dir + "/electron-fixture.zip", "test"); }\n'
	);

	const cli = path.join(root, 'node_modules', 'tsx', 'dist', 'cli.mjs');
	const stage = (...args) =>
		execFileSync(process.execPath, [cli, path.join(fixture, 'tsc.ts'), ...args], {
			cwd: fixture,
			stdio: 'pipe',
			env: { ...process.env, CI: 'false', HOME: home, USERPROFILE: home, APPDATA: home, PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}` }
		});
	const profile = path.join(home, process.platform === 'win32' ? 'AniDL' : '.AniDL');
	const sourceProfile = path.join(fixture, '.AniDL');
	const developerProfile = path.join(fixture, 'lib', '.AniDL');
	const oldLink = path.join(fixture, 'lib', '.anidl');
	const runHome = (application, args = [], anidlHome = '') =>
		execFileSync(process.execPath, [...(application === fixture ? [cli, path.join(application, 'check-home.ts')] : [path.join(application, 'check-home.js')]), ...args], {
			cwd: home,
			encoding: 'utf8',
			env: { ...process.env, isGUI: 'false', HOME: home, APPDATA: home, ANIDL_HOME: anidlHome, contentDirectory: '' }
		});
	assert.equal(runHome(fixture), sourceProfile);
	const sourceOnly = path.join(sourceProfile, 'config', 'private-state.json');
	fs.writeFileSync(sourceOnly, 'synthetic source state');
	stage('test', 'false');
	assert.equal(fs.existsSync(profile), false, 'test staging does not initialize a user profile');
	assert.equal(fs.existsSync(path.join(fixture, 'lib', 'profiles', 'custom name', 'config')), false);
	assert.equal(fs.lstatSync(path.join(fixture, 'lib', 'linked-profile'), { throwIfNoEntry: false }), undefined);
	assert.equal(fs.existsSync(path.join(fixture, 'lib', 'AGENTS.md')), false);

	const publicFiles = new Set(['docs/nested/guide.md', 'docs/nested/reference.bin', 'docs/nested/asset.svg', 'widevine/README.md', 'widevine/guide.md']);
	for (const [relative, contents] of files) {
		const staged = path.join(fixture, 'lib', relative);
		if (publicFiles.has(relative)) assert.deepEqual(fs.readFileSync(staged), contents, relative);
		else assert.equal(fs.lstatSync(staged, { throwIfNoEntry: false }), undefined, relative);
	}
	for (const relative of links) assert.equal(fs.lstatSync(path.join(fixture, 'lib', relative), { throwIfNoEntry: false }), undefined, relative);

	const stagedFonts = path.join(fixture, 'lib', 'config-defaults', 'fonts');
	for (const folder of ['bin', 'instances', 'logs', 'playready', 'videos', 'widevine']) {
		assert.deepEqual(fs.readdirSync(path.join(fixture, 'lib', 'config-defaults', folder)), ['.keep']);
	}
	const binaryTemplate = fs.readFileSync(path.join(fixture, 'lib', 'config-defaults', 'config', 'bin-path.yml'), 'utf8');
	assert.match(binaryTemplate, /^# ffmpeg:/m);
	assert.doesNotMatch(binaryTemplate, /^[^#\s]/m);
	assert.deepEqual(
		fs
			.readdirSync(stagedFonts)
			.filter((name) => name !== '.keep')
			.sort(),
		expectedFonts
	);
	assert.deepEqual(fs.readdirSync(path.join(fixture, 'lib', 'fonts')).sort(), ['DejaVu-LICENSE.txt', 'OFL.txt', 'README.md']);
	for (const name of launchers) {
		const target = path.join(fixture, 'lib', name);
		assert.deepEqual(fs.readFileSync(target), fs.readFileSync(path.join(root, 'modules', name)));
		if (process.platform !== 'win32' && name !== 'open-powershell-here.bat') assert.equal(fs.statSync(target).mode & 0o777, 0o755);
	}
	for (const filename of expectedFonts) assert.deepEqual(fs.readFileSync(path.join(stagedFonts, filename)), fs.readFileSync(path.join(sourceFonts, filename)));

	// Exercise final packaging with unfiltered inputs, including files introduced after staging.
	fs.writeFileSync(path.join(fixture, 'LICENSE.md'), 'Fixture license');
	const bundle = path.join(fixture, 'bundle');
	copyReleaseDocs(fixture, bundle);
	copyTerminalLaunchers(path.join(fixture, 'lib'), bundle);
	for (const name of launchers) {
		const target = path.join(bundle, name);
		assert.deepEqual(fs.readFileSync(target), fs.readFileSync(path.join(root, 'modules', name)));
		if (process.platform !== 'win32' && name !== 'open-powershell-here.bat') assert.equal(fs.statSync(target).mode & 0o777, 0o755);
	}
	fs.writeFileSync(path.join(stagedFonts, 'arial.ttf'), 'synthetic font added after staging');
	const payload = path.join(fixture, '_builds', 'starter');
	const templates = path.join(fixture, 'lib', 'config-defaults');
	stageReleaseUserData(payload, templates);
	const packagedFonts = path.join(payload, 'fonts');
	assert.deepEqual(fs.readdirSync(packagedFonts).sort(), expectedFonts);
	for (const filename of expectedFonts) assert.deepEqual(fs.readFileSync(path.join(packagedFonts, filename)), fs.readFileSync(path.join(sourceFonts, filename)));
	fs.truncateSync(path.join(stagedFonts, 'Rubik-Regular.ttf'), 0);
	assert.throws(() => stageReleaseUserData(payload, templates), /invalid bundled font asset: Rubik-Regular\.ttf/);
	fs.unlinkSync(path.join(stagedFonts, 'Rubik-Regular.ttf'));
	assert.throws(() => stageReleaseUserData(payload, templates), /invalid bundled font asset: Rubik-Regular\.ttf/);
	for (const relative of publicFiles) assert.deepEqual(fs.readFileSync(path.join(bundle, relative)), files.get(relative), relative);
	assert.deepEqual(fs.readdirSync(path.join(bundle, 'widevine')).sort(), ['README.md', 'guide.md']);
	assert.equal(fs.readFileSync(path.join(bundle, 'docs', 'LICENSE.md'), 'utf8'), 'Fixture license');
	for (const relative of [...links, ...Array.from(files.keys()).filter((file) => /\.(?:wvd|cert|pem)$/i.test(file))]) {
		assert.equal(fs.lstatSync(path.join(bundle, relative), { throwIfNoEntry: false }), undefined, relative);
	}
	stage('false', 'false', '--skip-signin-runtime');
	assert.equal(fs.existsSync(profile), false, 'package staging does not initialize a user profile');
	assert.equal(fs.existsSync(developerProfile), false);
	stage('false', 'false');
	assert.equal(fs.existsSync(profile), false, 'developer staging does not initialize a release profile');
	assert.equal(fs.existsSync(developerProfile), false, 'developer staging leaves runtime initialization to the application');
	const lib = path.join(fixture, 'lib');
	const inputs = [
		'check-home.ts',
		...fs
			.readdirSync(path.join(fixture, 'modules'))
			.filter((name) => name.endsWith('.ts'))
			.map((name) => path.join('modules', name))
	];
	for (const entry of inputs) {
		const compiled = ts.transpileModule(fs.readFileSync(path.join(fixture, entry), 'utf8'), {
			compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true }
		});
		fs.writeFileSync(path.join(lib, entry.replace(/\.ts$/, '.js')), compiled.outputText);
	}
	fs.mkdirSync(profile);
	fs.writeFileSync(path.join(profile, 'keep'), 'existing release profile');
	fs.symlinkSync(profile, oldLink, process.platform === 'win32' ? 'junction' : 'dir');
	assert.equal(runHome(lib), developerProfile);
	assert(fs.lstatSync(developerProfile).isDirectory());
	assert(!fs.lstatSync(oldLink, { throwIfNoEntry: false })?.isSymbolicLink());
	assert.deepEqual(fs.readdirSync(profile), ['keep']);
	assert.deepEqual(fs.readdirSync(developerProfile).sort(), ['bin', 'config', 'fonts', 'instances', 'logs', 'playready', 'videos', 'widevine']);
	assert.deepEqual(fs.readdirSync(path.join(developerProfile, 'widevine')), []);
	assert.deepEqual(fs.readdirSync(path.join(developerProfile, 'playready')), []);
	assert(fs.existsSync(path.join(fixture, 'lib', 'electron-fixture.zip')));
	assert.equal(fs.existsSync(path.join(developerProfile, 'electron-fixture.zip')), false);
	assert.equal(fs.existsSync(path.join(developerProfile, 'config', 'private-state.json')), false);
	const font = path.join('fonts', 'Rubik-Regular.ttf');
	assert.deepEqual(fs.readFileSync(path.join(developerProfile, font)), fs.readFileSync(path.join(templates, font)));
	assert.deepEqual(fs.readFileSync(path.join(sourceProfile, font)), fs.readFileSync(path.join(fixture, font)));
	const explicit = path.join(home, 'explicit developer profile');
	const ignored = path.join(home, 'ignored override');
	// A plain TypeScript compile has JavaScript but no staged templates.
	fs.renameSync(templates, path.join(home, 'staged templates'));
	assert.equal(runHome(lib, ['--home', explicit], ignored), explicit);
	assert.equal(fs.existsSync(ignored), false);
	assert.deepEqual(fs.readFileSync(path.join(explicit, font)), fs.readFileSync(path.join(sourceProfile, font)));
	const ownConfig = path.join(developerProfile, 'config', 'cli-defaults.yml');
	fs.writeFileSync(ownConfig, 'global:\n  q: 3\n');
	stage('false', 'false');
	assert.equal(fs.readFileSync(ownConfig, 'utf8'), 'global:\n  q: 3\n');
	stage('false', 'false', '--skip-signin-runtime');
	assert.equal(fs.readFileSync(ownConfig, 'utf8'), 'global:\n  q: 3\n');
	assert.equal(fs.readFileSync(sourceOnly, 'utf8'), 'synthetic source state');
	if (fs.lstatSync(path.join(fixture, links[0]), { throwIfNoEntry: false })?.isSymbolicLink()) {
		fs.renameSync(path.join(fixture, 'docs'), path.join(fixture, 'original-docs'));
		fs.symlinkSync(path.join(fixture, 'original-docs'), path.join(fixture, 'docs'), 'junction');
		assert.throws(() => copyReleaseDocs(fixture, path.join(fixture, 'invalid-bundle')), /public docs directory/);
	}
} finally {
	// A filesystem metadata writer can briefly repopulate a directory during removal.
	fs.rmSync(fixture, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
	fs.rmSync(home, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}

process.stdout.write('Archive staging fixtures passed.\n');
