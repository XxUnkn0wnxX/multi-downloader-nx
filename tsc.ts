import { ChildProcess, exec } from 'child_process';
import path from 'path';
import fs from 'fs';
import ignoreFactory from 'ignore';
import { copyBundledFonts, copyFontGuides } from './modules/module.archive-fonts';
import { copyTerminalLaunchers } from './modules/module.archive-launchers';
import { isDesktopMetadata, removeBuildOutput } from './modules/module.build-files';
import { resolve7Zip } from './modules/module.build-7zip';
import { developerDataFolder } from './modules/module.user-config';
import { copyWidevineGuides, isPublicDocEntry, privateDeviceFile } from './modules/module.archive-docs';

const argv = process.argv.slice(2);
let buildIgnore: string[] = [];

const isTest = argv.length > 0 && argv[0] === 'test';
const isGUI = !(argv.length > 1 && argv[1] === 'false');
const isPackaging = argv.includes('--skip-signin-runtime') || argv.includes('--package');

if (!isTest) buildIgnore = ['*/\\.env', './config/setup.json'];

if (!isGUI) buildIgnore = buildIgnore.concat(['./gui*', './build*', 'gui.ts']);

const repositoryIgnore = ignoreFactory();
const gitignorePath = path.join(__dirname, '.gitignore');
if (fs.existsSync(gitignorePath)) repositoryIgnore.add(fs.readFileSync(gitignorePath, 'utf8'));

const ignore = [
	'./dev-build-(windows\\.cmd|macos\\.zsh|linux\\.sh)$',
	...buildIgnore,
	'*/\\.git*',
	'./lib*',
	'*/@types*',
	'./out*',
	'./bin/mkvtoolnix*',
	'./config/token.yml$',
	'./config/updates.json$',
	'./config/cr_playback_status.json*',
	'./config/hd_rate_limit-*.json*',
	'./config/cr_rate_limit-*.json*',
	'./config/*_token.yml$',
	'./config/*_sess.yml$',
	'./config/*_profile.yml$',
	'*/\\.eslint*',
	'*/*\\.tsx?$',
	'./fonts*',
	'./gui/react*',
	'*/node_modules/*',
	'./widevine/*',
	'./playready/*',
	'./videos/*',
	'./logs/*'
]
	.map((a) =>
		a
			.replace(/\*/g, '[^]*')
			.replace(/\.\//g, escapeRegExp(__dirname) + '/')
			.replace(/\//g, path.sep === '\\' ? '\\\\' : '/')
	)
	.map((a) => new RegExp(a, 'i'));

export { ignore };

(async () => {
	const waitForProcess = async (proc: ChildProcess) => {
		return new Promise((resolve, reject) => {
			proc.stdout?.on('data', console.log);
			proc.stderr?.on('data', console.error);
			proc.on('close', (code, signal) => {
				if (code === 0) resolve(undefined);
				else reject(new Error(`Build command failed: ${proc.spawnargs.join(' ')} (${signal ?? code})`));
			});
			proc.on('error', reject);
		});
	};

	// Packaging runs the archiver in a later process. Check first so a missing tool leaves lib intact.
	if (isPackaging && !resolve7Zip()) {
		process.exitCode = 1;
		return;
	}

	process.stdout.write('Cleaning lib directory... ');
	const lib = path.join(__dirname, 'lib');
	if (fs.lstatSync(lib, { throwIfNoEntry: false })?.isDirectory()) {
		for (const name of fs.readdirSync(lib)) {
			if (name.toLowerCase() !== developerDataFolder.toLowerCase()) removeBuildOutput(path.join(lib, name));
		}
	} else {
		fs.rmSync(lib, { recursive: true, force: true });
	}
	process.stdout.write('✓\nRunning tsc... ');
	const tsc = exec('pnpm exec tsc');

	await waitForProcess(tsc);

	if (!isGUI) {
		removeBuildOutput(path.join('lib', 'gui'));
	}

	if (!isTest && isGUI) {
		process.stdout.write('✓\nBuilding react... ');

		const installReactDependencies = exec('pnpm install', {
			cwd: path.join(__dirname, 'gui', 'react')
		});

		await waitForProcess(installReactDependencies);

		const react = exec('pnpm run build', {
			cwd: path.join(__dirname, 'gui', 'react'),
			env: {
				...process.env,
				CI: 'false'
			}
		});

		await waitForProcess(react);
	}

	process.stdout.write('✓\nCopying files... ');
	if (!isTest && isGUI) {
		await copyDir(path.join(__dirname, 'gui', 'react', 'build'), path.join(__dirname, 'lib', 'gui', 'server', 'build'));
	}

	const files = readDir(__dirname);
	files.forEach((item) => {
		const itemPath = path.join(__dirname, 'lib', item.path.replace(__dirname, ''));
		if (item.stats.isDirectory()) {
			if (!fs.existsSync(itemPath)) fs.mkdirSync(itemPath, { recursive: true });
		} else {
			fs.cpSync(item.path, itemPath, { recursive: true });
		}
	});

	const fontSource = path.join(__dirname, 'fonts');
	const fontGuides = path.join(__dirname, 'lib', 'fonts');
	copyBundledFonts(fontSource, path.join(__dirname, 'lib', 'config-defaults', 'fonts'));
	copyFontGuides(fontSource, fontGuides);
	copyWidevineGuides(path.join(__dirname, 'widevine'), path.join(__dirname, 'lib', 'widevine'));

	process.stdout.write('✓\nInstalling dependencies... ');
	if (!isTest) {
		const dependencies = exec(`pnpm install ${isGUI ? '' : '-P'}`, {
			cwd: path.join(__dirname, 'lib')
		});
		await waitForProcess(dependencies);
	}

	process.stdout.write('✓\n');
	if (!isTest && !isGUI && !isPackaging) {
		const { stagePhoneRuntimeArchive } = await import('./modules/module.crunchy-phone-runtime');
		await stagePhoneRuntimeArchive(path.join(__dirname, 'lib'));
	}
	copyTerminalLaunchers(__dirname, path.join(__dirname, 'lib'));
})();

function readDir(
	dir: string,
	directoryStats?: fs.Stats
): {
	path: string;
	stats: fs.Stats;
}[] {
	const items: {
		path: string;
		stats: fs.Stats;
	}[] = [];
	const content = fs.readdirSync(dir);
	// A --home directory can have any name and may live inside the checkout.
	if (
		directoryStats &&
		dir !== path.join(__dirname, 'config-defaults') &&
		content.includes('config') &&
		content.includes('instances') &&
		content.includes('widevine') &&
		content.includes('playready')
	)
		return [];
	if (directoryStats) items.push({ path: dir, stats: directoryStats });
	const rootToolsPath = path.join(__dirname, 'tools');
	const oldConfigPath = path.join(__dirname, 'config');
	const docsPath = path.join(__dirname, 'docs');
	itemLoop: for (const item of content) {
		if (item === 'AGENTS.md' || privateDeviceFile.test(item) || isDesktopMetadata(item)) continue;
		const itemPath = path.join(dir, item);
		if (
			(dir === __dirname && item.toLowerCase() === developerDataFolder.toLowerCase()) ||
			itemPath === oldConfigPath ||
			itemPath === rootToolsPath ||
			itemPath.startsWith(rootToolsPath + path.sep)
		)
			continue itemLoop;
		for (const ignoreItem of ignore) {
			if (ignoreItem.test(itemPath)) continue itemLoop;
		}
		if ((itemPath === docsPath || itemPath.startsWith(docsPath + path.sep)) && !isPublicDocEntry(itemPath)) continue;
		const stats = fs.lstatSync(itemPath);
		if (stats.isSymbolicLink()) continue itemLoop;
		const relativePath = path.relative(__dirname, itemPath).split(path.sep).join('/');
		if (repositoryIgnore.ignores(relativePath + (stats.isDirectory() ? '/' : ''))) continue itemLoop;
		if (stats.isDirectory()) items.push(...readDir(itemPath, stats));
		else items.push({ path: itemPath, stats });
	}
	return items;
}

async function copyDir(src: string, dest: string) {
	await fs.promises.mkdir(dest, { recursive: true });
	const entries = await fs.promises.readdir(src, { withFileTypes: true });

	for (const entry of entries) {
		if (isDesktopMetadata(entry.name)) continue;
		const srcPath = path.join(src, entry.name);
		const destPath = path.join(dest, entry.name);

		entry.isDirectory() ? await copyDir(srcPath, destPath) : await fs.promises.copyFile(srcPath, destPath);
	}
}

function escapeRegExp(string: string): string {
	return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); // $& means the whole matched string
}
