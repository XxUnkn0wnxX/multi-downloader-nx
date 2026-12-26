// build requirements
import crypto from 'crypto';
import console from 'node:console';
import fs from 'fs';
import pkg from '../package.json';
import modulesCleanup from 'removeNPMAbsolutePaths';
import { copyFontGuides } from './module.archive-fonts';
import { dataArchiveName } from './module.data-archive';
import { stageReleaseUserData } from './module.user-config';
import { copyReleaseDocs } from './module.archive-docs';
import { copyTerminalLaunchers } from './module.archive-launchers';
import { stagePhoneRuntimeArchive } from './module.crunchy-phone-runtime';
import { exec } from '@yao-pkg/pkg';
import { execFileSync } from 'child_process';
import { removeBuildOutput, writeArchiveExclusions } from './module.build-files';
import { resolve7Zip } from './module.build-7zip';
import esbuild from 'esbuild';
import path from 'path';

const buildsDir = './_builds';

type BuildTypes = `${'windows' | 'macos' | 'linux' | 'linuxstatic' | 'alpine'}-${'x64' | 'arm64'}` | 'linuxstatic-armv7';

(async () => {
	const buildType = process.argv[2] as BuildTypes;
	const isGUI = process.argv[3] === 'true';

	await buildBinary(buildType, isGUI);
})();

// main
async function buildBinary(buildType: BuildTypes, gui: boolean) {
	const buildStr = 'multi-downloader-nx';
	const acceptablePlatforms = ['windows', 'linux', 'linuxstatic', 'macos', 'alpine'];
	const acceptableArchs = ['x64', 'arm64'];
	const acceptableBuilds: string[] = ['linuxstatic-armv7'];
	for (const platform of acceptablePlatforms) {
		for (const arch of acceptableArchs) {
			acceptableBuilds.push(platform + '-' + arch);
		}
	}
	if (!acceptableBuilds.includes(buildType)) {
		console.error('Unknown build type!');
		process.exit(1);
	}
	const sevenZip = resolve7Zip();
	if (!sevenZip) {
		process.exitCode = 1;
		return;
	}
	if (process.platform === 'win32') console.info(`[Build] Using 7-Zip at ${sevenZip}`);

	// A developer installation can link to its persistent data root.
	await modulesCleanup('./package.json');
	if (fs.existsSync('./node_modules')) await modulesCleanup('./node_modules');
	if (!fs.existsSync(buildsDir)) {
		fs.mkdirSync(buildsDir, { recursive: true });
	}
	const buildFull = `${buildStr}-${getFriendlyName(buildType)}-${gui ? 'gui' : 'cli'}`;
	const buildDir = `${buildsDir}/${buildFull}`;
	if (fs.existsSync(buildDir)) {
		removeBuildOutput(buildDir);
	}
	fs.mkdirSync(buildDir, { recursive: true });
	console.info('Running esbuild');

	const build = await esbuild.build({
		entryPoints: [gui ? 'gui.js' : 'index.js'],
		sourceRoot: './',
		bundle: true,
		platform: 'node',
		format: 'cjs',
		treeShaking: true,
		// External source map for debugging
		sourcemap: true,
		// Minify and keep the original names
		minify: true,
		keepNames: true,
		outfile: path.join(buildsDir, 'index.cjs'),
		metafile: true,
		external: ['cheerio', 'sleep', 'readline/promises']
	});

	if (build.errors?.length > 0) console.error(build.errors);
	if (build.warnings?.length > 0) console.warn(build.warnings);

	// macOS CLI runtimes retain Big Sur support; other targets keep Node 24.
	const nodeVer = !gui && buildType.startsWith('macos-') ? 'node22-' : 'node24-';

	// Compiling single executable
	const buildConfig = [`${buildsDir}/index.cjs`, '--target', nodeVer + buildType, '--output', `${buildDir}/${pkg.short_name}`, '--public', '--compress', 'GZip'];
	console.info(`[Build] Build configuration: ${buildFull}`);
	try {
		if (!gui) await stagePhoneRuntimeArchive(buildDir, buildType);
		await exec(buildConfig);
	} catch (e) {
		console.info(e);
		process.exit(1);
	}

	// Moving required default files/folders into build dir
	copyTerminalLaunchers('.', buildDir);
	copyFontGuides('./config-defaults/fonts', path.join(buildDir, 'fonts'));
	fs.copyFileSync('./package.json', `${buildDir}/package.json`);
	copyReleaseDocs('.', buildDir);
	if (!gui) {
		for (const helper of ['crunchyroll-phone-signin.cjs', 'hidive-api-signin.cjs', 'hidive-web-signin.cjs']) fs.copyFileSync(helper, `${buildDir}/${helper}`);
	}
	if (gui) {
		fs.cpSync('./gui', `${buildDir}/gui`, { recursive: true });
		fs.cpSync('./node_modules/open/xdg-open', `${buildDir}/xdg-open`, { recursive: true });
	}
	if (fs.existsSync(`${buildsDir}/${buildFull}.7z`)) {
		fs.unlinkSync(`${buildsDir}/${buildFull}.7z`);
	}

	const scratch = fs.mkdtempSync(path.join(buildsDir, '.anidl-data-'));
	try {
		const dataStaging = path.join(scratch, 'data');
		const archiveExclusions = writeArchiveExclusions(path.resolve(scratch, 'desktop-files.txt'));
		stageReleaseUserData(dataStaging, './config-defaults');
		execFileSync(sevenZip, ['a', '-tzip', '-mx=0', ...archiveExclusions, path.resolve(buildDir, dataArchiveName), '.'], { cwd: dataStaging });
		console.info(`[Build] Build completed`);

		console.info(`[Zip] Zipping build...`);
		execFileSync(sevenZip, ['a', '-t7z', ...archiveExclusions, `${buildsDir}/${buildFull}.7z`, buildDir], { stdio: 'inherit' });
		console.info(`[Zip] Zipping completed`);
	} finally {
		removeBuildOutput(scratch);
	}

	// Checksum
	const zipPath = path.join(buildsDir, `${buildFull}.7z`);
	const hashPath = path.join(buildsDir, `${buildFull}.7z.sha256`);
	console.info(`[Checksum] Generating SHA256 checksum...`);
	const hash = crypto.createHash('sha256');
	const stream = fs.createReadStream(zipPath);
	const checksum = await new Promise<string>((resolve, reject) => {
		stream.on('data', (chunk) => hash.update(chunk));
		stream.on('end', () => resolve(hash.digest('hex')));
		stream.on('error', reject);
	});
	fs.writeFileSync(hashPath, `${checksum}  ${path.basename(zipPath)}\n`);
	console.info(`[Checksum] Checksum created: ${hashPath}`);
	console.info(`[Checksum] SHA256: ${checksum}`);
}

function getFriendlyName(buildString: string): string {
	if (buildString.includes('armv7')) {
		return buildString.replace('linuxstatic', 'android');
	}
	if (buildString.includes('linuxstatic')) {
		buildString = buildString.replace('linuxstatic', 'linux');
	}
	return buildString;
}
