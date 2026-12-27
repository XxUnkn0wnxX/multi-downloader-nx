import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import output from 'node:console';
import process from 'node:process';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import YAML from 'yaml';
import { removeFixture } from './fixture-files.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const languages = [
	{ code: 'eng', cr_locale: 'en-US' },
	{ code: 'eng', cr_locale: 'en-IN' },
	{ code: 'hin', cr_locale: 'hi-IN' },
	{ code: 'zho', cr_locale: 'zh-CN' },
	{ code: 'chi', cr_locale: 'zh-TW' },
	{ code: 'deu', cr_locale: 'de-DE' },
	{ code: 'fixture-other', hd_locale: 'Fixture' },
	{ code: 'jpn', cr_locale: 'ja-JP' }
];
const languageData = { dubLanguageCodes: [...new Set(languages.map(({ code }) => code))], languages, searchLocales: ['en-US'], subtitleLanguagesFilter: ['all', 'eng', 'jpn'] };
const enums = {
	CrunchyVideoPlayStreams: { androidtv: '', android: '', androidtab: '', web: '' },
	CrunchyAudioPlayStreams: { androidtv: '', android: '', androidtab: '', web: '' }
};
const compiledSources = new Map();
const forkDisplay = compile('modules/module.fork-display.ts');

function compile(file, deps = {}, overrides = {}) {
	if (!compiledSources.has(file)) {
		compiledSources.set(
			file,
			ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), {
				compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true }
			}).outputText
		);
	}
	const code = compiledSources.get(file);
	const module = { exports: {} };
	vm.runInNewContext(
		code,
		{
			module,
			exports: module.exports,
			require: (id) => (id in deps ? deps[id] : require(id)),
			process: overrides.process,
			__dirname: path.join(root, 'modules'),
			console: output,
			...(overrides.global ? { global: overrides.global } : {})
		},
		{ filename: file }
	);
	return module.exports;
}

// Use the production registry here, not the minimal language fixture below.
const sharedLanguages = compile('modules/module.langsData.ts');
assert.equal(sharedLanguages.compactLanguageTags(['zz-ZZ', 'ja-JP', 'es-419', 'en-US', 'es-LA', 'aa-AA']), 'en, es-419, ja, aa-AA, zz-ZZ');
assert.equal(sharedLanguages.compactCrunchyDubTags(['ja-JP', 'es-LA', 'ar-ME', 'es-419', 'en-US', 'ar-ME']), 'en, es-419, es-LA, ar-ME, ja');
// Retire the unmapped Funimation-era Mandarin tag without losing mapped Chinese locales.
assert(!sharedLanguages.languages.some(({ code }) => code === 'cmn'));
assert(!sharedLanguages.dubLanguageCodes.includes('cmn'));
assert(!sharedLanguages.subtitleLanguagesFilter.includes('zh'));
for (const [locale, code] of [
	['zh-CN', 'zho'],
	['zh-TW', 'chi'],
	['zh-HK', 'zh-HK']
]) {
	assert.equal(sharedLanguages.findLang(locale).code, code);
	assert(sharedLanguages.dubLanguageCodes.includes(code));
	assert(sharedLanguages.subtitleLanguagesFilter.includes(locale));
}
const filipino = sharedLanguages.findLang('tl-PH');
assert.equal(filipino.code, 'tgl');
assert.equal(filipino.name, 'Filipino');
assert.equal(filipino.locale, 'tl-PH');
assert.equal(sharedLanguages.fixAndFindCrLC('tl-ph').code, 'tgl');
assert(sharedLanguages.parseSubtitlesArray(['tl-PH', 'en-US']).includes('tl-PH'));
assert(sharedLanguages.dubLanguageCodes.includes('tgl'));
assert(sharedLanguages.subtitleLanguagesFilter.includes('tl-PH'));
assert(sharedLanguages.searchLocales.includes('tl-PH'));
assert.equal(sharedLanguages.dubLanguages.Filipino, 'tgl');
assert.equal(sharedLanguages.locale2language('tl-PH').code, 'tgl');
assert.equal(sharedLanguages.subsFile('fixture', '0', filipino, false, 'CC'), 'fixture.01.tgl.Filipino.ass');
assert.equal(sharedLanguages.dubLanguageCodes.at(-1), 'jpn', 'preserve the existing implicit default dub');
assert.equal(filipino.hd_locale, undefined, 'do not imply unverified HIDIVE support');
assert.equal(filipino.new_hd_locale, undefined);
assert.equal(filipino.adn_locale, undefined);

for (const { name, runtime, expected } of [
	{
		name: 'source entry in its project root',
		runtime: { argv: ['node', '/synthetic/project/index.ts', '--service', 'crunchy'], cwd: () => '/synthetic/project', platform: 'linux', env: {} },
		expected: 'anidl'
	},
	{
		name: 'built Node entry from an unrelated deep directory',
		runtime: { argv: ['node', '/synthetic/project/lib/index.js', '--service', 'crunchy'], cwd: () => '/unrelated/deep/cwd', platform: 'linux', env: {} },
		expected: 'anidl'
	},
	{
		name: 'built Node GUI bridge from an unrelated directory',
		runtime: { argv: ['node', '/synthetic/project/lib/gui.js', '--service', 'crunchy'], cwd: () => '/unrelated/deep/cwd', platform: 'linux', env: { isGUI: 'true' } },
		expected: 'anidl'
	},
	{
		name: 'Windows executable',
		runtime: { argv: ['node', 'C:/synthetic/project/lib/index.js', '--service', 'crunchy'], cwd: () => 'C:/unrelated/cwd', platform: 'win32', env: {} },
		expected: 'anidl'
	},
	{
		name: 'packaged POSIX from its executable folder',
		runtime: {
			argv: ['aniDL', '/snapshot/project/index.js', '--service', 'crunchy'],
			cwd: () => '/synthetic/package',
			platform: 'linux',
			env: {},
			execPath: '/synthetic/package/aniDL',
			pkg: {}
		},
		expected: './aniDL'
	},
	{
		name: 'packaged POSIX from elsewhere',
		runtime: {
			argv: ['aniDL', '/snapshot/project/index.js', '--service', 'crunchy'],
			cwd: () => '/unrelated/deep/cwd',
			platform: 'linux',
			env: {},
			execPath: '/synthetic/package/aniDL',
			pkg: {}
		},
		expected: 'anidl'
	},
	{
		name: 'packaged Windows from its executable folder',
		runtime: {
			argv: ['aniDL.exe', 'C:/snapshot/project/index.js', '--service', 'crunchy'],
			cwd: () => 'C:/synthetic/package',
			platform: 'win32',
			env: {},
			execPath: 'C:/synthetic/package/aniDL.exe',
			pkg: {}
		},
		expected: 'aniDL.exe'
	}
]) {
	const runtimePath = runtime.platform === 'win32' ? path.win32 : path.posix;
	const auth = compile('modules/module.crunchy-cli-auth.ts', { path: runtimePath }, { process: runtime });
	assert.equal(auth.cliInvocation(), expected, name);
	assert.equal(auth.leadingCliService(runtime.argv.slice(2)), 'crunchy');
	assert.equal(auth.leadingCliService(['-service', 'hidive']), 'hidive');
	assert.equal(auth.leadingCliService(['--service=adn']), 'adn');
	assert.equal(auth.leadingCliService(['--token=--service=crunchy']), undefined);
	assert.equal(auth.leadingCliService(['--', '--service', 'crunchy']), undefined);
	const recovery = auth.crunchyLoginInstruction('--device androidtv');
	if (runtime.env.isGUI === 'true') assert.equal(recovery, `Run:\n  ${expected} --service crunchy --device androidtv`);
	else assert.equal(recovery, 'Keep your Crunchyroll command and replace its options with:\n  --device androidtv');
	for (const [argv, example] of [
		[{ service: 'crunchy', auth: true }, '--device android'],
		[{ service: 'crunchy', device: true }, '--device androidtv'],
		[{ service: 'crunchy', token: true, crunchyAuthExplicit: true }, '--token']
	]) {
		const decision = auth.crunchyCliAuthDecision(argv);
		assert.notEqual(decision.kind, 'continue', `${name}: expected a sign-in notice`);
		assert(decision.message.includes(example), `${name}: missing compact example ${example}`);
		if (argv.auth) {
			assert.match(decision.message, /Run the same command again, replacing/);
			assert.deepEqual(decision.message.match(/^ {2}--device .+$/gm), ['  --device androidtv', '  --device android', '  --device web [firefox|chrome]']);
		} else {
			const lines = decision.message.split('\n');
			assert.equal(lines.length, argv.device ? 8 : 5, 'show one labeled example per sign-in option');
			assert.equal(lines[2], '');
			assert.deepEqual([lines[1], lines[4]], argv.device ? ['  --device androidtv', '  --device android'] : ['  --token "cookies.txt"', '  --token "YOUR_COOKIE_VALUE"']);
			if (argv.device) {
				assert.match(lines[3], /Crunchyroll window/);
				assert.match(lines[6], /Web browser/);
				assert.equal(lines[7], '  --device web [firefox|chrome]');
			} else assert.match(lines[3], /etp_rt/);
		}
		assert.doesNotMatch(decision.message, /--service|(?:^|\n)\s*(?:anidl|aniDL\.exe|node|pnpm exec tsx)\s+--|\/synthetic\/|\/unrelated\/|node_modules|\.\.\/|C:\/synthetic/i);
	}
	const unscopedRuntime = { ...runtime, argv: runtime.argv.slice(0, 2) };
	const unscoped = compile('modules/module.crunchy-cli-auth.ts', { path: runtimePath }, { process: unscopedRuntime });
	assert.equal(unscoped.leadingCliService(unscopedRuntime.argv.slice(2)), undefined);
	assert.equal(unscoped.crunchyLoginInstruction('--device androidtv'), `Run:\n  ${expected} --service crunchy --device androidtv`);
}

const {
	adnMaintenanceNotice,
	args,
	availableCliServices,
	buildDefault,
	cliServices,
	configCanSet,
	configGroupName,
	configuredDefault,
	resolveOptionDefault,
	getDefault,
	legacyConfigDestination,
	savedCliService,
	groupedDefaultConflicts,
	groups,
	normalizeLegacyStream,
	optionAppliesToService,
	preferredConfigKey
} = compile('modules/module.args.ts', {
	'./module.langsData': languageData,
	'../@types/enums': enums,
	'../package.json': JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')),
	'./module.fork-display': forkDisplay
});
const cliOptions = compile('modules/module.cli-options.ts', { './module.args': { args } });
const qallOption = args.find((arg) => arg.name === 'qall');
assert.equal(qallOption.default.default, false);
assert.deepEqual(Array.from(qallOption.service), ['crunchy']);
assert.equal(qallOption.type, 'boolean');
assert.match(qallOption.docDescribe, /may trigger rate limits/);

const starter = fs.readFileSync(path.join(root, 'config-defaults/config/cli-defaults.yml'), 'utf8');
const yamlConfig = YAML.parse(starter);
assert.deepEqual(YAML.parse(starter.replace('# service: crunchy', 'service: crunchy')), { ...yamlConfig, global: { ...yamlConfig.global, service: 'crunchy' } });
assert.equal(yamlConfig.global.service, undefined);
assert.equal(buildDefault().global.service, undefined);
assert.equal(legacyConfigDestination('service').group, 'crunchyroll', 'flat files must not acquire an active global selection during migration');
assert.equal(savedCliService({ service: 'hidive', crunchyroll: { service: 'crunchy' } }), undefined);
for (const service of [null, '', false, 1, [], ['hidive', 'crunchy'], ['hidive', 'hidive'], [['crunchy']], { name: 'hidive' }, 'unknown']) {
	assert.throws(() => savedCliService({ global: { service } }), /global\.service.*one service/);
}
assert.equal(yamlConfig.global.fileName, '[${service}] ${showTitle} - S${season}E${episode} - ${title} [WEB-DL ${height}p]');
assert.equal(yamlConfig.global.qall, false);
assert.equal(yamlConfig.crunchyroll.qall, undefined, 'the starter provider group does not override the global default');
assert.deepEqual(Object.keys(yamlConfig), ['global', 'crunchyroll', 'hidive', 'adn']);
assert.deepEqual(Array.from(groupedDefaultConflicts(yamlConfig)), [], 'the shipped config starts without conflicts');
for (const provider of ['crunchy', 'hidive', 'adn']) {
	for (const option of args) {
		// The stock profile has historically preferred Japanese for the default mux audio track.
		const expected = option.name === 'defaultAudio' ? 'jpn' : configuredDefault(option, {}, provider);
		assert.deepEqual(
			globalThis.structuredClone(configuredDefault(option, yamlConfig, provider)),
			globalThis.structuredClone(expected),
			`${provider} ${option.name} in a fresh profile`
		);
	}
}
assert.equal(buildDefault().global.server, 1);
assert.equal(buildDefault().hidive['search-type'], 'all');
assert.equal(buildDefault().crunchyroll.qall, false);
assert.equal(buildDefault().global.qall, undefined);

function parse(argv, config = {}, override, directOverride = false, isGUI = false, service = 'crunchy') {
	const errors = [];
	const mockProcess = {
		argv: ['node', 'aniDL', ...(service ? ['--service', service] : []), ...argv],
		platform: 'darwin',
		exit: (code) => {
			throw Error(`exit ${code}: ${errors.join('; ')}`);
		}
	};
	const appArgs = compile(
		'modules/module.app-args.ts',
		{
			'node:fs': { existsSync: (file) => ['-cookies.txt', '--debug'].includes(file) },
			'./module.cli-options': cliOptions,
			'./module.args': { args, availableCliServices, groups, configuredDefault, resolveOptionDefault, normalizeLegacyStream, optionAppliesToService },
			'./module.crunchy-cli-auth': compile('modules/module.crunchy-cli-auth.ts'),
			'./log': { console: { ...output, error: (message) => errors.push(message) } },
			'./module.langsData': languageData,
			'../@types/enums': enums,
			'./module.fork-display': forkDisplay,
			'../package.json': { description: 'fixture CLI', version: '1.0.0' },
			leven: () => 99
		},
		{ process: mockProcess, global: { console: { log() {} } } }
	);
	if (directOverride) {
		appArgs.overrideArguments(config, override, isGUI);
		return appArgs.argvC;
	}
	const parsed = appArgs.appArgv(config, isGUI, isGUI ? service : undefined);
	if (!override) return parsed;
	appArgs.overrideArguments(config, override, isGUI);
	return appArgs.argvC;
}

const savedTemplate = { global: { fileName: '[${service}] ${showTitle} - S${season}E${episode} [${height}p]' } };
assert.equal(parse([], savedTemplate).fileName, savedTemplate.global.fileName);
assert.equal(parse(['--fileName', '${showTitle} - ${episode}'], savedTemplate).fileName, '${showTitle} - ${episode}');
assert.equal(parse(['--fileName=--open-home']).fileName, '--open-home');
assert.equal(parse(['--fileName', '-hv']).fileName, '-hv');
assert.equal(parse(['-fileName', '--version=true']).fileName, '--version=true');
assert.equal(parse(['-search-type']).s, 'earch-type', 'a hyphenated single-dash name is -s with an attached value');

function throwsCliError(action, pattern) {
	const originalExit = process.exit;
	const originalStderrWrite = process.stderr.write;
	let diagnostic = '';
	try {
		process.exit = (code) => {
			throw Error(`exit ${code}`);
		};
		process.stderr.write = (message) => {
			diagnostic += message;
			return true;
		};
		assert.throws(action, pattern);
		return diagnostic;
	} finally {
		process.exit = originalExit;
		process.stderr.write = originalStderrWrite;
	}
}

const episodeSelector = compile('modules/module.parseSelect.ts', { './log': { console: output } }).default;
for (const service of ['crunchy', 'hidive']) {
	for (const [flags, wanted] of [
		[
			['-e', '1-4'],
			['1', '2', '3', '4']
		],
		[
			['-e', '1', '-', '4'],
			['1', '2', '3', '4']
		],
		[
			['-e', '1,', '4,', '6-8'],
			['1', '4', '6', '7', '8']
		],
		[
			['-e', '1,3,5-7'],
			['1', '3', '5', '6', '7']
		],
		[
			['--episode', '1', ',', '4', '-', '6'],
			['1', '4', '5', '6']
		],
		[
			['--episode=1,', '3', '-', '4'],
			['1', '3', '4']
		],
		[
			['-e1,', '3', '-', '4'],
			['1', '3', '4']
		],
		[
			['-es1', ',', '2'],
			['s1', '2']
		],
		[
			['-e', '1, 3 - 4'],
			['1', '3', '4']
		],
		[
			['-e', '1 S2 - 4'],
			['1', 'S2', 'S3', 'S4']
		]
	]) {
		const parsed = parse([...flags, '-s', '123456789'], {}, undefined, false, false, service);
		assert.equal(parsed.s, '123456789');
		assert.deepEqual(Array.from(episodeSelector(parsed.e).values), wanted, service + ' ' + flags.join(' '));
	}
	assert.equal(parse(['-e', '1,', '3', '-q2', '-s', '123456789'], {}, undefined, false, false, service).q, 2);
	assert.equal(parse(['-e', '1', '--', '3'], {}, undefined, false, false, service).e, '1');
	assert.equal(parse(['-e', '1', '-', '4'], {}, { e: '2 , 4 - 5' }, true, false, service).e, '2,4-5');
	for (const flags of [
		['-e'],
		['-e', '--dry-run'],
		['--episode='],
		['-e', '1,', '--', '3'],
		['-e', '1,,3'],
		['-e', '1,', 'word'],
		['-e', '1', '-', 'word'],
		['-e', '1', '-'],
		['-e', '1 2,3'],
		['-e', '1', '3'],
		['-e', '3-1,5'],
		['-e', '1-', '-e', '3'],
		['-e.5', ',', '2'],
		['-e', '.5', ',', '2'],
		['-es.5', ',', '2'],
		['-e', '1.4,2'],
		['-e', '2-3.5']
	]) {
		const diagnostic = throwsCliError(() => parse(['-s', '123456789', ...flags], {}, undefined, false, false, service), /exit 1/);
		assert.match(diagnostic, /Invalid episode selection for -e.*-e 1, 4, 6-10/);
	}
}
assert.equal(parse(['-e', '1,', '2'], {}, undefined, false, false, 'adn').e, '1,');
assert.equal(parse(['--checklangs', '-e', 'EPISODE01,', 'EPISODE02']).e, 'EPISODE01,EPISODE02');
assert.equal(parse(['--checklangs', '-e', '1001,', '1002'], {}, undefined, false, false, 'hidive').e, '1001,1002');
assert.match(
	throwsCliError(() => parse(['-e', '1001,1002'], {}, undefined, false, false, 'hidive'), /exit 1/),
	/one numeric HIDIVE content ID.*-e 1, 4, 6-10/
);

const archivedSeason = { but: true, all: false, service: 'hidive', e: '4', s: '120' };
assert.equal(parse([], {}).q, 0);
assert.equal(parse([], { crunchyroll: { q: 3 } }).q, 3);
assert.equal(parse(['-q', '0', '--qall'], { crunchyroll: { q: 3 } }).q, 0);
assert.equal(parse(['-q', '2', '--dry-run'], { crunchyroll: { q: 3 } }).q, 2);
for (const [argv, config, label] of [
	[['--downloadArchive'], {}, 'default selection'],
	[['--downloadArchive'], { all: true }, 'config all:true'],
	[['--downloadArchive', '--all'], {}, 'CLI --all']
]) {
	const replay = parse(argv, config, archivedSeason, false, false, 'hidive');
	assert.equal(replay.all, false, `archive replay clears all for ${label}`);
	assert.equal(replay.but, true, `archive replay preserves but for ${label}`);
	assert.equal(replay.e, '4', `archive replay retains completed-episode exclusions for ${label}`);
	assert.equal(replay.s, '120', `archive replay retains the season selector for ${label}`);
}
const ordinaryAll = parse(['--all', '-s', '120'], {}, undefined, false, false, 'hidive');
assert.equal(ordinaryAll.all, true, 'ordinary CLI --all remains enabled outside archive replay');

for (const selectors of [
	['--service', 'hidive', '--service', 'hidive'],
	['--service', 'hidive', '--service', 'crunchy'],
	['--service=hidive', '-service', 'crunchy'],
	['--service', 'hidive', '--addArchive', '-s', '42', '--fileName', '--service=crunchy'],
	['--service', 'hidive', '--fileName', '-service', 'crunchy'],
	['--service', 'hidive', '--fileName', '--', '--service=crunchy'],
	['--service', 'hidive', '-hq', '--', '--fileName', '--service=crunchy']
]) {
	const originalExit = process.exit;
	const originalStderrWrite = process.stderr.write;
	let errorOutput = '';
	try {
		process.exit = (code) => {
			throw Error(`captured process exit ${code}`);
		};
		process.stderr.write = (message) => ((errorOutput += String(message)), true);
		assert.throws(() => parse(selectors, {}, undefined, false, false, null), /captured process exit 1/);
		assert.match(errorOutput, /Choose one service per command/);
	} finally {
		process.exit = originalExit;
		process.stderr.write = originalStderrWrite;
	}
}

for (const input of [['eng', 'jpn', 'hin'], ['eng,jpn,hin'], ['eng,', 'jpn,', 'hin'], ['eng,jpn', 'hin']]) {
	assert.deepEqual(Array.from(parse(['--dubLang', ...input]).dubLang), ['eng', 'jpn', 'hin']);
}
for (const option of ['device', 'token']) {
	assert.equal(parse([])[option], undefined);
	assert.equal(parse([`--${option}`, '--debug'])[option], true);
	assert.equal(parse([`--${option}=`])[option], '');
}
for (const type of ['android', 'androidtv']) {
	assert.equal(parse(['--device', type]).device, type);
	assert.equal(parse([`--device=${type}`]).device, type);
}
assert.equal(parse(['--device', 'web']).device, 'web');
for (const browser of ['firefox', 'chrome']) {
	const parsed = parse(['--device', 'web', browser]);
	assert.equal(parsed.device, 'web');
	assert.equal(parsed.webProfile, browser, `${browser} is parsed as the immediate optional web profile`);
}
for (const args of [
	['--device', 'web', 'safari'],
	['--device=web', 'safari', '--dry-run']
]) {
	throwsCliError(() => parse(args), /exit 1/);
}
throwsCliError(() => parse(['--device', 'web', 'unknown']), /exit 1/);
const trailingSignInValue = throwsCliError(() => parse(['--device', 'web', 'chrome', 'synthetic-private-cookie']), /exit 1/);
assert.match(trailingSignInValue, /Unexpected argument after --device/);
assert.doesNotMatch(trailingSignInValue, /synthetic-private-cookie/);
throwsCliError(() => parse(['--device', 'android', 'firefox']), /exit 1/);
throwsCliError(() => parse(['--device', 'web', '--device', 'web']), /exit 1/);
throwsCliError(() => parse(['--device', 'web', '--web-profile', 'firefox']), /exit 1/);
throwsCliError(() => parse(['--vstream', 'chrome']), /exit 1/);
for (const field of ['vstream', 'astream', 'cstream']) {
	assert.equal(
		configuredDefault(
			args.find((item) => item.name === field),
			{ crunchyroll: { [field]: 'chrome' } },
			'crunchy'
		),
		'web'
	);
	assert.equal(
		configuredDefault(
			args.find((item) => item.name === field),
			{ crunchyroll: { [field]: 'firefox' } },
			'crunchy'
		),
		'web'
	);
}
const migratedStreamConfig = parse([], { crunchyroll: { vstream: 'chrome', astream: 'firefox' } });
assert.equal(migratedStreamConfig.vstream, 'web');
assert.equal(migratedStreamConfig.astream, 'web');
assert.equal(parse([], {}, { vstream: 'firefox' }, true).vstream, 'web', 'GUI/archive overrides normalize retired web stream names');
assert.equal(parse(['--token', 'my cookies.txt']).token, 'my cookies.txt');
assert.equal(parse(['--token', '-cookies.txt']).token, '-cookies.txt');
assert.equal(parse(['--token', '--debug']).debug, true);
assert.equal(parse(['--token=--service=crunchy']).token, '--service=crunchy');
assert.equal(parse(['--', '--service', 'hidive'], {}, undefined, false, false, 'hidive').service, 'hidive');
assert.equal(parse(['--search=--service=crunchy'], {}, undefined, false, false, 'hidive').search, '--service=crunchy');
assert.equal(parse(['--fileName', '--', '--search', 'literal'], {}, undefined, false, false, 'hidive').search, 'literal');
assert.equal(parse(['--', '--token', '-fixture-private-cookie', '--qall=false'], {}, { e: '1' }).e, '1', 'archive overrides remain options before the delimiter');
assert.equal(parse(['--', '--token', '-fixture-private-cookie'], {}, undefined, false, false, 'hidive').token, undefined);
assert.equal(parse(['-e', 'FIXTURE01', '--', '--qall=false'], { crunchyroll: { qall: true } }).qall, true);
assert.equal(parse(['-hq', '--', '--', '--token', '-fixture-private-cookie'], {}, { e: '1' }, true, true).e, '1', 'grouped short options locate the archive override boundary');
assert.equal(parse(['-hq=2', '--', '--token', '-fixture-private-cookie'], {}, { e: '1' }, true, true).e, '1', 'a grouped attached short value leaves the delimiter active');
assert.equal(parse(['--service', 'hidive'], {}, undefined, false, true, 'crunchy').service, 'hidive', 'GUI parsing retains service overrides');
assert.throws(() => parse(['--version', '--', '--token', '-fixture-private-cookie']), /exit 0/);
assert.equal(parse(['--auth'], {}, undefined, false, false, 'hidive').auth, true);
assert.equal(parse(['--auth'], {}, undefined, false, false, 'adn').auth, true);
{
	const originalExit = process.exit;
	const originalStderrWrite = process.stderr.write;
	let errorOutput = '';
	try {
		process.exit = (code) => {
			throw Error(`captured process exit ${code}`);
		};
		process.stderr.write = (message) => ((errorOutput += String(message)), true);
		assert.throws(() => parse(['--token', '-fixture-private-cookie']), /captured process exit 1/);
		assert.throws(() => parse(['-hq', '--', '--token', '-fixture-private-cookie']), /captured process exit 1/);
		assert.match(errorOutput, /Invalid --token input or unknown option/);
		assert(!errorOutput.includes('fixture-private-cookie'));
	} finally {
		process.exit = originalExit;
		process.stderr.write = originalStderrWrite;
	}
}
const apiArgs = parse(['--device=api', '--dry-run'], { crunchyroll: { token: 'fixture-default', password: 'fixture-default' } }, undefined, false, false, 'hidive');
assert.equal(apiArgs.device, 'api');
assert.equal(apiArgs.crunchyAuthExplicit, true);
assert.equal(apiArgs.dryRun, true);
assert.equal(apiArgs.token, undefined);
assert.equal(apiArgs.password, undefined);
const phoneArgs = parse(['--device', 'android', '--dry-run'], {}, undefined, false, false, 'hidive');
assert.equal(phoneArgs.device, 'android');
assert.equal(phoneArgs.crunchyAuthExplicit, true);
for (const deviceArgs of [['api'], ['android'], ['androidtv'], ['web'], ['web', 'chrome']]) {
	for (const other of [['--auth'], ['--username', 'fixture-user'], ['-s', '1234']]) {
		assert.match(
			throwsCliError(() => parse(['--device', ...deviceArgs, ...other], {}, undefined, false, false, 'hidive'), /exit 1/),
			/HIDIVE --device api, --device android, --device androidtv or --device web \[firefox\|chrome\]/
		);
	}
}
for (const [flag, id, episode] of [
	['--srz', '12345', '4'],
	['--series', '67890', '7']
]) {
	const hidive = parse([flag, id, '--episode', episode], {}, undefined, false, false, 'hidive');
	assert.equal(hidive.srz, id, `${flag} is accepted by the HIDIVE parser`);
	assert.equal(hidive.e, episode, 'the selected episode is retained');
}
for (const flag of ['--series', '--srz', '-series', '-srz']) {
	for (const service of ['crunchy', 'hidive']) {
		const parsed = parse([flag, '12345'], {}, undefined, false, false, service);
		assert.equal(parsed.srz, '12345', `${flag} remains supported for ${service}`);
	}
}
for (const [flag, service] of [
	['--qall', 'hidive'],
	['-qall', 'adn'],
	['--no-qall', 'hidive'],
	['--tsd', 'adn'],
	['-tsd', 'hidive'],
	['--disctmr', 'adn'],
	['-disctmr', 'hidive'],
	['--bypasssync', 'adn'],
	['--combineLines', 'crunchy'],
	['--combineLines', 'adn'],
	['--rawoutput', 'hidive'],
	['--locale', 'hidive'],
	['--series', 'adn']
]) {
	const value = ['--disctmr', '-disctmr'].includes(flag) ? '0' : flag === '--rawoutput' ? 'fixture.txt' : flag === '--locale' ? 'fr' : flag === '--series' ? '12345' : undefined;
	const argv = [flag, ...(value === undefined ? [] : [value])];
	assert.throws(
		() => parse(argv, {}, undefined, false, false, service),
		(error) => {
			const reportedFlag = ['-qall', '--no-qall'].includes(flag) ? '--qall' : ['--disctmr', '-disctmr'].includes(flag) ? '--discovery-timmer' : flag;
			assert.match(error.message, new RegExp(`${reportedFlag} is unavailable with --service ${service}\\.`));
			assert.match(error.message, /Use --service (crunchy|hidive)/i);
			assert.doesNotMatch(error.message, /Use .*--service adn/);
			return true;
		}
	);
}
assert.equal(parse(['--new'], {}, undefined, false, false, 'hidive').new, true, 'the unimplemented HIDIVE --new option remains accepted for its existing diagnostic');
assert.equal(parse(['--tsd'], {}, undefined, false, false, 'crunchy').tsd, true, 'a Crunchyroll-only option remains accepted for Crunchyroll');
assert.equal(parse(['--qall'], {}, undefined, false, false, 'crunchy').qall, true);
assert.equal(parse(['--no-qall'], {}, undefined, false, false, 'crunchy').qall, false);
assert.equal(parse(['--', '--tsd'], {}, undefined, false, false, 'hidive').tsd, false, 'an option-looking delimiter operand is not validated as a CLI option');
assert.equal(parse([], { crunchyroll: { qall: true } }, undefined, false, false, 'hidive').qall, false, 'Crunchyroll-only defaults do not leak into HIDIVE');
assert.equal(parse(['--allDubs'], {}, undefined, false, false, 'adn').allDubs, true, 'shared all-service options remain valid');
assert(optionAppliesToService, 'module.args exports the applicability contract');
for (const [name, services] of [
	['qall', ['crunchy']],
	['series', ['crunchy', 'hidive']],
	['dlVideoOnce', ['crunchy', 'adn']],
	['auth', ['all']],
	['combineLines', ['hidive']],
	['rawoutput', ['crunchy']],
	['waittime', ['crunchy', 'adn']],
	['fontName', ['all']]
]) {
	const option = args.find((item) => item.name === name);
	assert.deepEqual(Array.from(option.service), services, `${name} declares its service scope`);
	assert.equal(optionAppliesToService(option), services.includes('all'), `${name} global applicability`);
	for (const service of ['crunchy', 'hidive', 'adn'])
		assert.equal(optionAppliesToService(option, service), services.includes('all') || services.includes(service), `${name} applicability for ${service}`);
}
for (const [flag, service] of [
	['--srz', 'hidive'],
	['--series', 'crunchy'],
	['-srz', 'crunchy'],
	['--dlVideoOnce', 'adn'],
	['--waittime', 'adn'],
	['--fontName', 'crunchy'],
	['--page', 'adn']
]) {
	const argument = ['--srz', '--series', '-srz'].includes(flag) ? '12345' : ['--waittime', '--page'].includes(flag) ? '0' : flag === '--fontName' ? 'Fixture Font' : undefined;
	const parsed = parse([flag, ...(argument === undefined ? [] : [argument])], {}, undefined, false, false, service);
	if (['--srz', '--series', '-srz'].includes(flag)) assert.equal(parsed.srz, '12345');
	else assert.equal(parsed[flag.slice(2)], flag === '--fontName' ? 'Fixture Font' : flag === '--dlVideoOnce' ? true : 0);
}
assert.equal(parse(['--device', 'android'], { crunchyroll: { token: 'configured-cookie' } }).token, undefined);
assert.equal(parse(['--device', 'web'], { crunchyroll: { token: 'configured-cookie' } }).device, 'web');
assert.equal(parse(['--device=web'], { crunchyroll: { token: 'configured-cookie' } }).token, undefined);
assert.equal(parse(['--device=--token']).device, '--token');
assert.deepEqual(Array.from(parse([], { crunchyroll: { dubLang: ['eng,jpn', 'hin'] } }).dubLang), ['eng', 'jpn', 'hin']);
assert.equal(parse([]).dubLangExplicit, false);
assert.equal(parse(['--dubLang', 'jpn']).dubLangExplicit, true);
assert.equal(parse([], { crunchyroll: { dubLang: ['jpn'] } }).dubLangExplicit, true);
assert.deepEqual(Array.from(parse(['--dubLang', 'zho,chi'], { crunchyroll: { dubLang: ['hindi'] } }).dubLang), ['zho', 'chi']);
assert.deepEqual(Array.from(parse([], { crunchyroll: { dubLang: ['hindi'] } }, { dubLang: ['eng', 'jpn'] }, true).dubLang), ['eng', 'jpn']);
assert.throws(() => parse(['--dubLang', 'eng,hindi', 'jpn,chin', 'hindi']), /exit 1: Invalid language tags for --dubLang: hindi, chin/);
assert.throws(() => parse([], { crunchyroll: { dubLang: ['hindi', 'chin'] } }), /Invalid language tags for --dubLang: hindi, chin/);
assert.throws(() => parse([], {}, { dubLang: ['hindi', 'chin'] }, true), /Invalid language tags for --dubLang: hindi, chin/);
assert.throws(() => parse(['--dubLang', ' , ']), /Invalid language tags for --dubLang: <empty>/);
assert.deepEqual(Array.from(parse(['--downloadArchive'], { crunchyroll: { dubLang: ['hindi'] } }, { dubLang: ['eng', 'jpn'] }).dubLang), ['eng', 'jpn']);
assert.deepEqual(
	Array.from(parse([], { crunchyroll: { dubLang: ['hindi'] } }, undefined, false, true).dubLang),
	['hindi'],
	'stale GUI defaults do not preempt the queue selection'
);
assert.deepEqual(Array.from(parse(['--dubLang', 'eng,jpn', 'hin'], { crunchyroll: { dubLang: ['hindi'] } }, undefined, false, true).dubLang), ['eng', 'jpn', 'hin']);
assert.deepEqual(Array.from(parse([], { crunchyroll: { dubLang: ['hindi'] } }, { dubLang: ['eng', 'jpn'] }, false, true).dubLang), ['eng', 'jpn']);
assert.deepEqual(Array.from(parse([], { crunchyroll: { dubLang: ['hindi'] } }, { dubLang: ['hindi', 'chin'] }, false, true).dubLang), ['hindi', 'chin']);

const parser = compile(
	'modules/module.app-args.ts',
	{
		'./module.cli-options': cliOptions,
		'./module.args': { args, availableCliServices, groups, configuredDefault, resolveOptionDefault, optionAppliesToService },
		'./module.crunchy-cli-auth': compile('modules/module.crunchy-cli-auth.ts'),
		'./log': { console: output },
		'./module.langsData': languageData,
		'../@types/enums': enums,
		'./module.fork-display': forkDisplay,
		'../package.json': { description: 'fixture CLI', version: '1.0.0', fork: { channel: 'Nightly', revision: 42 } },
		leven: () => 99
	},
	{ process: { platform: 'darwin', argv: ['node', 'aniDL'] } }
);
assert.equal(parser.getCommander({}, false).version(), '1.0.0 (Nightly) [Rev42]');
// Verify operand boundaries against Commander itself, without application defaults or transformers.
{
	const { Command } = require('commander');
	const declared = parser.getCommander({}, false, true).options;
	const probe = new Command();
	for (const option of declared) probe.option(option.flags);
	for (const { short, long } of declared) {
		for (const flag of [short, long].filter(Boolean)) {
			for (const token of [flag, '-h' + flag.slice(1)]) {
				probe.setOptionValue('version', false);
				probe.parseOptions([token, '-v']);
				assert.equal(cliOptions.inspectCliOption(token).required, !probe.opts().version, `Commander operand after ${token}`);
			}
		}
	}
}
{
	const grouped = {
		q: 1,
		'search-type': 'episode',
		'cr-astream': 'android',
		'hd-astream': 'androidtv',
		global: { service: 'crunchy', q: 2, vstream: 'android', astream: 'web', server: 3, partsize: 4, dubLang: ['jpn', 'eng'], skipUpdate: true },
		crunchyroll: { service: 'hidive', q: 4, vstream: 'androidtv', astream: 'androidtv', 'search-type': '', dlsubs: ['all'], skipSubMux: false, x: 2 },
		hidive: { service: 'crunchy', q: 0, astream: 'api', 'search-type': 'video', partsize: 2 },
		adn: { vstream: 'api', partsize: 5 }
	};
	const settings = (argv) => [argv.q, argv.vstream, argv.astream, argv['search-type'], argv.x, argv.partsize, argv.skipUpdate];
	const forService = (service, cli = [], cfg = grouped) => parse(cli, cfg, undefined, false, false, service);
	assert.deepEqual(settings(forService('crunchy')), [4, 'androidtv', 'androidtv', '', 2, 4, true]);
	assert.deepEqual(settings(forService('hidive')), [0, 'android', 'api', 'video', 3, 2, true]);
	assert.deepEqual(settings(forService('adn')), [2, 'androidtv', 'android', '', 3, 5, true]);
	assert.deepEqual(settings(forService('hidive', ['-q', '5', '--vs', 'web', '--astream', 'android', '--search-type', 'series'])), [5, 'web', 'android', 'series', 3, 2, true]);
	assert.deepEqual(Array.from(forService('adn').dubLang), ['jpn', 'eng']);
	assert.equal(forService('crunchy').dlsubsExplicit, true);
	assert.deepEqual(Array.from(forService('crunchy').configuredSkipOptions).sort(), ['dlsubs', 'skipSubMux']);
	assert.equal(forService('crunchy', [], { global: { dlsubs: ['all'] } }).dlsubsExplicit, true);
	assert.deepEqual(Array.from(groupedDefaultConflicts(grouped)).sort(), [
		'adn.partsize',
		'crunchyroll.astream',
		'crunchyroll.q',
		'crunchyroll.server',
		'crunchyroll.vstream',
		'hidive.astream',
		'hidive.partsize',
		'hidive.q'
	]);
	assert.deepEqual(
		Array.from(groupedDefaultConflicts({ global: { vstream: 'api' }, crunchyroll: { vstream: 'androidtv' }, hidive: { vstream: 'api' }, adn: { vstream: 'api' } })),
		['hidive.vstream']
	);
	assert.deepEqual(Array.from(groupedDefaultConflicts({ global: { q: null }, crunchyroll: { q: 0 } })), []);
	const split = { global: { vstream: 'android' }, crunchyroll: { astream: 'androidtv' }, hidive: { astream: 'api' } };
	assert.deepEqual(settings(forService('crunchy', [], split)).slice(1, 3), ['android', 'androidtv']);
	assert.deepEqual(settings(forService('hidive', [], split)).slice(1, 3), ['android', 'api']);
	const common = { global: { vstream: 'api', astream: 'chrome', 'search-type': 'video' }, hidive: { vstream: 'firefox' }, adn: { skipUpdate: false } };
	assert.deepEqual(settings(forService('crunchy', [], common)).slice(1, 4), ['androidtv', 'web', '']);
	assert.deepEqual(settings(forService('hidive', [], common)).slice(1, 4), ['web', 'web', 'video']);
	assert.equal(forService('hidive', [], { global: { vstream: 'api' } }).vstream, 'api');
	assert.equal(forService('hidive', [], { global: { vstream: 'none', astream: 'none', 'search-type': 'movie_listing' } }).astream, 'api');
	assert.equal(forService('hidive', [], { global: { 'search-type': 'movie_listing' } })['search-type'], 'all');
	assert.equal(forService('crunchy', [], { global: { 'search-type': 'series' } })['search-type'], 'series');
	assert.equal(forService('crunchy', [], { 'search-type': 'episode' })['search-type'], '');
	assert.equal(forService('hidive', [], { 'search-type': 'episode' })['search-type'], 'all');
	assert.equal(forService('crunchy', [], { 'cr-search-type': 'series', 'search-type': 'episode' })['search-type'], '');
	assert.equal(forService('hidive', [], { 'hd-search-type': 'video' })['search-type'], 'all');
	throwsCliError(() => forService('hidive', ['--search-type', 'movie_listing']), /exit 1/);
	assert.equal(forService('crunchy', ['--search-type', 'legacy_custom_value'])['search-type'], 'legacy_custom_value');
	for (const category of ['all', 'series', 'video', 'playlist', 'live_event']) assert.equal(forService('hidive', ['--search-type', category])['search-type'], category);
	for (const provider of ['crunchy', 'hidive']) {
		const offline = forService(provider, ['--checklangs', '--offline-lic', '-e', '123456789']);
		assert.equal(offline.checklangs, true);
		assert.equal(offline.offlineLic, true);
	}
	const guiByProvider = ['crunchy', 'hidive', 'adn'].map((provider) => parser.appArgv(grouped, true, provider));
	assert.deepEqual(
		guiByProvider.map((argv) => argv.q),
		[4, 0, 2]
	);
	assert.equal(parser.appArgv(grouped, true, 'crunchy'), guiByProvider[0]);
	assert.equal(getDefault('vstream', split, 'hidive'), 'android');
}
assert.equal(parser.statusInvocation(['--service', 'crunchy', '--check-status']), 'valid');
assert.equal(parser.statusInvocation(['--check-status', '--debug', '--service=crunchy']), 'valid');
for (const service of ['crunchy', 'hidive']) {
	for (const extra of [
		'--help',
		'--version',
		'--tsd',
		'--dry-run',
		'--update',
		'--qall',
		'--no-qall',
		'--qall=false',
		'--offline-lic',
		'--offline-lic=false',
		'--e=',
		'unexpected'
	])
		assert.equal(parser.statusInvocation(['--service', service, '--check-status', extra]), 'invalid');
	const grouped = {
		global: { 'offline-lic': null, dubLang: ['fixture-invalid'], threads: 20, debug: true, proxy: 'http://proxy.invalid:8080', proxyAll: true },
		crunchyroll: { qall: ['fixture-invalid'] }
	};
	const diagnostic = parse(['--check-status'], grouped, undefined, false, false, service);
	assert.equal(diagnostic.checkStatus, true);
	assert.equal(diagnostic.qall, false, 'a standalone status check is independent of saved quality discovery');
	assert.equal(diagnostic.offlineLic, false);
	assert.equal(diagnostic.debug, false);
	assert.equal(diagnostic.proxy, 'http://proxy.invalid:8080');
	assert.equal(diagnostic.proxyAll, true);
}
assert.equal(parser.statusInvocation(['--check-status=false', '--service', 'crunchy']), 'invalid');
assert.equal(parser.statusInvocation(['--check-status', '--service', 'hidive']), 'valid');
assert.equal(parser.statusInvocation(['--service', 'adn', '--check-status']), 'invalid');
assert.equal(parser.statusInvocation(['--service', 'hidive', '--check-status', '--dry-run']), 'invalid');
assert.equal(parse([], { crunchyroll: { 'check-status': true } }).checkStatus, undefined);
assert.equal(parse(['--check-status'], { crunchyroll: { tsd: true, qall: true } }).checkStatus, true);
assert.equal(parser.statusInvocation(['--service=crunchy', '--check-auth'], '--check-auth'), 'valid');
assert.equal(parser.statusInvocation(['--service=hidive', '--check-auth'], '--check-auth'), 'valid');
assert.equal(parser.statusInvocation(['--service', 'hidive', '--check-status', '--debug']), 'valid');
for (const service of ['crunchy', 'hidive']) {
	for (const extra of ['--check-status', '--device', '--token', '--help', '--dry-run', '--update', '--check-auth', '--qall', '--offline-lic=false', '--proxy', '--proxy='])
		assert.equal(parser.statusInvocation(['--service', service, '--check-auth', extra], '--check-auth'), 'invalid');
	for (const flag of ['--check-auth', '--check-status']) {
		const parsed = parse(
			[flag, '--debug', '--nosess', '--skipUpdate', '--proxy', 'http://proxy.invalid:8080', '--proxyAll'],
			{ global: { proxy: 'http://other.invalid:8080', 'offline-lic': null }, crunchyroll: { qall: 'fixture-invalid' } },
			undefined,
			false,
			false,
			service
		);
		assert.equal(parsed.debug, true);
		assert.equal(parsed.nosess, true);
		assert.equal(parsed.skipUpdate, true);
		assert.equal(parsed.proxy, 'http://proxy.invalid:8080');
		assert.equal(parsed.proxyAll, true);
		assert.equal(parsed.offlineLic, false);
		assert.equal(parser.statusInvocation(['--service', service, flag, '--proxy=http://proxy.invalid:8080'], flag), 'valid');
		assert.equal(parser.statusInvocation(['--service', service, flag, '--proxy', '--debug'], flag), 'invalid');
	}
}
assert.equal(parser.statusInvocation(['--check-auth=false', '--service', 'crunchy'], '--check-auth'), 'invalid');
assert.equal(parser.statusInvocation(['--check-auth', '--service', 'adn'], '--check-auth'), 'invalid');
assert.equal(parse([], { crunchyroll: { 'check-auth': true } }).checkAuth, undefined);
assert.equal(parse(['--check-auth']).checkAuth, true);
assert.equal(parse(['--check-auth'], {}, undefined, false, false, 'hidive').checkAuth, true);
for (const service of ['crunchy', 'hidive']) {
	assert.equal(parse([], { crunchyroll: { nosess: true } }, undefined, false, false, service).nosess, false);
	assert.equal(parse(['--nosess'], {}, undefined, false, false, service).nosess, true);
	assert.equal(parser.statusInvocation(['--service', service, '--check-auth', '--nosess'], '--check-auth'), 'valid');
	assert.equal(parser.statusInvocation(['--service', service, '--check-status', '--debug', '--nosess']), 'valid');
}
assert.equal(parse(['--nosess'], {}, undefined, false, false, 'adn').nosess, false);
for (const service of ['crunchy', 'hidive', 'adn']) {
	const parsed = parse(['--skipUpdate'], {}, undefined, false, false, service);
	assert.equal(parsed.skipUpdate, true);
	assert.equal(parsed.requestedActionOrSelector, false);
}
const temporaryHidiveSignIn = parse(['--device', 'android', '--nosess', '--skipUpdate'], {}, undefined, false, false, 'hidive');
assert.equal(temporaryHidiveSignIn.device, 'android');
assert.equal(temporaryHidiveSignIn.nosess, true);
assert.equal(temporaryHidiveSignIn.skipUpdate, true);
assert.equal(temporaryHidiveSignIn.requestedActionOrSelector, true);
for (const service of ['crunchy', 'hidive']) {
	assert.equal(parse(['--check-auth', '--skipUpdate'], {}, undefined, false, false, service).checkAuth, true);
	assert.equal(parse(['--check-status', '--skipUpdate'], {}, undefined, false, false, service).checkStatus, true);
}
const authDiagnostic = parse(['--check-auth'], { crunchyroll: { dubLang: ['invalid-language'], threads: 20, debug: true, proxy: 'http://proxy.invalid:8080', proxyAll: true } });
assert.equal(authDiagnostic.checkAuth, true);
assert.equal(authDiagnostic.debug, false);
assert.equal(authDiagnostic.proxy, 'http://proxy.invalid:8080');
assert.equal(authDiagnostic.proxyAll, true);
assert.equal(parse([]).CC, true);
assert.equal(parse([], { crunchyroll: { CC: false } }).CC, false);
for (const argv of [['--CC'], ['--CC', 'true'], ['--CC=true']]) assert.equal(parse(argv, { crunchyroll: { CC: false } }).CC, true);
for (const argv of [['--CC', 'false'], ['--CC=false']]) assert.equal(parse(argv, { crunchyroll: { CC: true } }).CC, false);
assert.equal(parse([], { crunchyroll: { CC: true } }, { CC: false }).CC, false);
assert.equal(parse([], { crunchyroll: { CC: false } }, { CC: true }).CC, true);
assert.equal(parse([], { crunchyroll: { CC: true } }, { CC: false }, false, true).CC, false);
assert.throws(() => parse(['--CC', 'maybe']), /Invalid value for --CC: expected true or false/);
assert.throws(() => parse([], { crunchyroll: { CC: 'maybe' } }), /Invalid value for --CC: expected true or false/);
for (const service of ['hidive', 'adn']) {
	const parsed = parse(['-s', '12345'], { crunchyroll: { CC: 'invalid' } }, undefined, false, false, service);
	assert.equal(parsed.s, '12345', `${service} keeps parsing a download selector with a foreign CC setting`);
	assert.equal(parsed.CC, true, `${service} ignores Crunchyroll-only CC validation`);
	assert.equal(parse(['-s', '12345'], { crunchyroll: { disctmr: 'invalid' } }, undefined, false, false, service).s, '12345');
	assert.throws(() => parse(['--disctmr', 'invalid'], {}, undefined, false, false, service), /--discovery-timmer is unavailable/);
}
assert.equal(parse([]).qall, false, 'qall is false by default');
assert.equal(parse(['-e', 'FIXTURE01'], { crunchyroll: { qall: true } }).qall, true, 'qall can be enabled from the YAML config value for downloads');
assert.equal(parse(['--qall'], { crunchyroll: { qall: false } }).qall, true);
assert.equal(parse(['-qall'], { crunchyroll: { qall: false } }).qall, true, 'the existing short spelling normalization accepts -qall');
assert.equal(parse(['--qall=false'], { crunchyroll: { qall: true } }).qall, false, 'an explicit false CLI value overrides config');
assert.equal(parse(['--no-qall'], { crunchyroll: { qall: true } }).qall, false, 'Commander negation overrides config');
assert.equal(parse(['--qall=true'], { crunchyroll: { qall: false } }).qall, true);
assert.equal(parse(['--qall=false', '--qall'], { crunchyroll: { qall: true } }).qall, true, 'the last explicit option wins');
assert.equal(parse(['--qall', '--qall=false'], { crunchyroll: { qall: true } }).qall, false);
assert.equal(parse(['--update']).update, true, 'the manual update flag remains accepted by the CLI parser');
assert.equal(parse(['-update']).update, true, 'the existing single-dash spelling remains accepted');
for (const service of ['', 'crunchy', 'hidive', 'adn']) {
	const prefix = service ? ['--service', service] : [];
	const flags = ['--update', '--debug', '--skipUpdate', '--nosess', '--proxy', 'http://proxy.invalid:8080', '--proxyAll'];
	assert.equal(parser.statusInvocation([...prefix, ...flags], '--update'), 'valid');
	const parsed = parse(flags, { global: { threads: 20, dubLang: ['fixture-invalid'] } }, undefined, false, false, service);
	assert.deepEqual([parsed.update, parsed.debug, parsed.proxy, parsed.proxyAll], [true, true, 'http://proxy.invalid:8080', true]);
}
assert.equal(parser.statusInvocation(['-service', 'adn', '-update', '-debug'], '--update'), 'valid');
assert.equal(parser.statusInvocation(['--update', '--proxy=http://proxy.invalid'], '--update'), 'valid');
for (const extra of ['--auth', '--check-auth', '--check-status', '--checklangs', '--downloadArchive', '--dry-run', '--update', '-update', '--proxy', '--proxy=', 'extra']) {
	assert.equal(parser.statusInvocation(['--update', extra], '--update'), 'invalid', extra);
}
for (const flags of [
	['--update', '--service', 'crunchy'],
	['--service', 'unknown', '--update'],
	['--service', 'hidive', '--service=adn', '--update'],
	['--service', 'hidive', '--update', '-s', '123']
]) {
	assert.equal(parser.statusInvocation(flags, '--update'), 'invalid', flags.join(' '));
}
for (const flag of ['--qall=false', '--no-qall']) {
	assert.equal(parse([flag], { crunchyroll: { qall: true } }, { e: '1' }).qall, false, 'archive argument replacement preserves explicit CLI false');
}
assert.equal(parse([], { crunchyroll: { qall: true } }, { qall: false }).qall, false, 'an explicit archive override can disable the setting');
// The optional catalogue scope never changes the requested audio list.
for (const flags of [['--qall', 'eng,jpn', 'deu'], ['--qall', 'eng', 'jpn', 'deu'], ['--qall=eng,jpn,deu'], ['-qall', 'eng,jpn,deu'], ['--qall', 'eng,jpn,deu,jpn']]) {
	const filtered = parse(['--dubLang', 'jpn', ...flags, '-e', '1']);
	assert.equal(filtered.qall, true);
	assert.deepEqual(Array.from(filtered.qallLanguages), ['eng', 'jpn', 'deu']);
	assert.deepEqual(Array.from(filtered.dubLang), ['jpn']);
	assert.equal(filtered.e, '1');
}
{
	const filtered = parse(['--dubLang', 'eng,', 'jpn', '--qall', 'deu', '-e', '1']);
	assert.deepEqual(Array.from(filtered.dubLang), ['eng', 'jpn']);
	assert.deepEqual(Array.from(filtered.qallLanguages), ['deu']);
	for (const extra of [['jpn'], ['deu,', 'jpn']]) {
		const offline = parse(['--dubLang', 'eng', '--offline-lic', '--qall', ...extra, '-e', '1']);
		assert.equal(offline.offlineLic, true);
		assert.equal(offline.qall, true);
		assert.deepEqual(Array.from(offline.dubLang), ['eng']);
		assert.deepEqual(Array.from(offline.qallLanguages), extra.length === 1 ? ['jpn'] : ['deu', 'jpn']);
	}
}
for (const flags of [['--qall'], ['--qall=true'], ['--no-qall'], ['--qall=false']]) {
	const parsed = parse(['--qall', 'invalid-overridden-tag', ...flags]);
	assert.equal(parsed.qall, !flags[0].includes('false') && flags[0] !== '--no-qall');
	assert.equal(parsed.qallLanguages, undefined);
}
assert.deepEqual(Array.from(parse(['--qall', 'eng', '--qall', 'deu']).qallLanguages), ['deu']);
assert.deepEqual(Array.from(parse(['--qall', 'deu', '--', 'eng']).qallLanguages), ['deu']);
assert.equal(parse(['--search', '--qall', '--qall=false']).qall, false, 'a required operand is not a qall occurrence');
assert.deepEqual(Array.from(parse(['--qall', 'deu'], {}, { e: '1' }).qallLanguages), ['deu']);
assert.equal(parse(['--qall', 'deu'], {}, { qall: true }).qallLanguages, undefined);
assert.equal(parse(['--qall', 'deu'], {}, { qall: false }).qallLanguages, undefined);
for (const flags of [['--qall', 'ger'], ['--qall', 'cmn'], ['--qall', ''], ['--qall='], ['--qall', ',']]) {
	assert.throws(() => parse(flags), /Invalid language tags for --qall/);
}
assert.throws(() => parse(['--dubLang', 'cmn']), /Invalid language tags for --dubLang: cmn/);
assert.deepEqual(Array.from(parse(['--dubLang', 'fixture-other']).dubLang), ['fixture-other'], 'shared dub validation remains unchanged');
assert.throws(() => parse(['--qall', 'fixture-other']), /Invalid language tags for --qall: fixture-other/);
assert.throws(() => parse([], {}, { qall: true, qallLanguages: ['fixture-other'] }), /Invalid language tags for --qall: fixture-other/);
assert.deepEqual(Array.from(parse(['--qall', 'zho,chi']).qallLanguages), ['zho', 'chi']);
// Configured catalogue scopes resolve into the same boolean and language list as CLI scopes.
const savedQall = YAML.parse('crunchyroll:\n  dubLang: [eng]\n  qall: [deu, jpn, deu]\n');
for (const [flags, enabled, tags] of [
	[[], true, ['deu', 'jpn']],
	[['--qall', 'hin'], true, ['hin']],
	[['--qall'], true, undefined],
	[['--qall=true'], true, undefined],
	[['--qall=false'], false, undefined],
	[['--no-qall'], false, undefined]
]) {
	const parsed = parse(['-e', 'FIXTURE01', ...flags], savedQall);
	assert.equal(parsed.qall, enabled);
	assert.deepEqual(parsed.qallLanguages && Array.from(parsed.qallLanguages), tags);
	assert.deepEqual(Array.from(parsed.dubLang), ['eng']);
}
assert.deepEqual(Array.from(parse(['-e', 'FIXTURE01'], { crunchyroll: { qall: 'deu, jpn' } }).qallLanguages), ['deu', 'jpn']);
assert.deepEqual(Array.from(parse(['--downloadArchive'], savedQall, { e: '1' }).qallLanguages), ['deu', 'jpn']);
assert.equal(parse([], savedQall, { qall: true }).qallLanguages, undefined);
assert.equal(parse([], savedQall, { qall: false }).qall, false);
for (const value of [[], ['fixture-other'], 'cmn', '']) {
	assert.throws(() => parse(['-e', 'FIXTURE01'], { crunchyroll: { qall: value } }), /Invalid language tags for --qall/);
	assert.equal(parse(['-e', 'FIXTURE01', '--qall=false'], { crunchyroll: { qall: value } }).qall, false, 'validate only the effective scope');
}
for (const flags of [
	[],
	['--search', 'fixture'],
	['--search', 'fixture', '-e', 'FIXTURE01'],
	['--new'],
	['-s', 'FIXTURE01'],
	['-s', 'FIXTURE01', '--extid', 'fixture'],
	['--srz', 'FIXTURE01'],
	['--checklangs', '-e', 'FIXTURE01'],
	['--addArchive', '-s', 'FIXTURE01'],
	['--device'],
	['--vstream', 'androidtv'],
	['--dry-run'],
	['--update']
]) {
	for (const cfg of [savedQall, { crunchyroll: { qall: ['fixture-invalid'] } }]) {
		const parsed = parse(flags, cfg);
		assert.equal(parsed.qall, false, `saved qall is irrelevant for ${flags.join(' ') || 'no selector'}`);
		assert.equal(parsed.qallLanguages, undefined);
	}
}
for (const flags of [
	['-e', 'FIXTURE01'],
	['--episode', 'FIXTURE01'],
	['--search', 'ab', '-e', 'FIXTURE01'],
	['-s', 'FIXTURE01', '-e', '1'],
	['-s', 'FIXTURE01', '--episode', '1'],
	['--srz', 'FIXTURE01', '-e', '1'],
	['--srz', 'FIXTURE01', '--all', '--show-list-raw'],
	['--series', 'FIXTURE01', '--all'],
	['-s', 'FIXTURE01', '--all'],
	['--srz', 'FIXTURE01', '--but', '-e', '2'],
	['--extid', 'fixture'],
	['--externalid', 'fixture'],
	['--downloadArchive'],
	['-e', 'FIXTURE01', '--dry-run']
]) {
	const parsed = parse(flags, savedQall);
	assert.equal(parsed.qall, true);
	assert.deepEqual(Array.from(parsed.qallLanguages), ['deu', 'jpn']);
}
assert.equal(parse(['--srz', 'FIXTURE01'], { crunchyroll: { qall: true, all: true } }).qall, true);
const savedTokenQall = { crunchyroll: { token: 'fixture-cookie', qall: ['deu'] } };
assert.deepEqual(Array.from(parse(['--nosess', '-e', 'FIXTURE01'], savedTokenQall).qallLanguages), ['deu']);
assert.equal(parse(['--nosess', '--token', 'fixture-cookie', '-e', 'FIXTURE01'], savedTokenQall).qall, false);
assert.throws(() => parse(['--downloadArchive'], { crunchyroll: { qall: ['fixture-invalid'] } }), /Invalid language tags for --qall/);
for (const value of [true, 'deu', ['deu']]) {
	const wrongGroup = { hidive: { qall: value }, adn: { qall: value } };
	for (const service of ['crunchy', 'hidive', 'adn']) assert.equal(parse(['-e', '123456789'], wrongGroup, undefined, false, false, service).qall, false);
	assert.deepEqual(Array.from(groupedDefaultConflicts({ ...wrongGroup, crunchyroll: { qall: true } })), []);
}
for (const [value, enabled, tags] of [
	[false, false, undefined],
	[true, true, undefined],
	['deu, jpn', true, ['deu', 'jpn']],
	[['deu', 'jpn', 'deu'], true, ['deu', 'jpn']]
]) {
	const cfg = { global: { qall: value } };
	const crunchy = parse(['-e', 'FIXTURE01'], cfg);
	assert.equal(crunchy.qall, enabled);
	assert.deepEqual(crunchy.qallLanguages && Array.from(crunchy.qallLanguages), tags);
	for (const service of ['hidive', 'adn']) assert.equal(parse(['-e', '123456789'], cfg, undefined, false, false, service).qall, false);
	assert.equal(parse(['--search', 'fixture'], cfg).qall, false);
}
const overriddenGlobalQall = { global: { qall: ['deu'] }, crunchyroll: { qall: ['jpn'] } };
assert.deepEqual(Array.from(parse(['-e', 'FIXTURE01'], overriddenGlobalQall).qallLanguages), ['jpn']);
assert.deepEqual(Array.from(parse(['-e', 'FIXTURE01', '--qall', 'hin'], overriddenGlobalQall).qallLanguages), ['hin']);
assert.deepEqual(Array.from(groupedDefaultConflicts(overriddenGlobalQall)), ['crunchyroll.qall']);
assert.equal(parse(['-e', 'FIXTURE01'], { global: { qall: true }, crunchyroll: { qall: false } }).qall, false);
assert.equal(parse(['-e', 'FIXTURE01'], { global: { qall: false }, crunchyroll: { qall: true } }).qall, true);
const invalidGlobalQall = { global: { qall: ['fixture-invalid'] } };
assert.throws(() => parse(['-e', 'FIXTURE01'], invalidGlobalQall), /Invalid language tags for --qall/);
assert.throws(() => parse(['-e', 'FIXTURE01'], { global: { qall: null } }), /Invalid value for --qall/);
assert.equal(parse(['-e', 'FIXTURE01', '--qall=false'], invalidGlobalQall).qall, false);
assert.equal(parse(['-e', 'FIXTURE01'], { ...invalidGlobalQall, crunchyroll: { qall: false } }).qall, false);
assert.equal(parse(['--search', 'fixture'], invalidGlobalQall).qall, false);
assert.equal(parse(['--check-status'], invalidGlobalQall).qall, false);
assert.throws(() => parse(['-e', 'FIXTURE01', '--', '--help'], invalidGlobalQall), /Invalid language tags for --qall/);
assert.throws(() => parse(['-e', 'FIXTURE01', '--', '--help'], { global: { threads: 20 } }), /--threads requires an integer from 1 to 16/);
for (const service of ['hidive', 'adn']) assert.equal(parse(['-e', '123456789'], invalidGlobalQall, undefined, false, false, service).qall, false);
for (const service of ['hidive', 'adn']) {
	assert.throws(() => parse(['--qall', 'deu'], {}, undefined, false, false, service), /--qall is unavailable/);
}
output.log('ok - Crunchyroll qall option, config default and CLI parsing');

assert.equal(parse([]).discoveryTimmer, undefined);
assert.equal(parse(['--discovery-timmer', '0']).discoveryTimmer, 0);
assert.equal(parse(['-disctmr', '42']).discoveryTimmer, 42);
assert.equal(parse(['--disctmr', '12']).discoveryTimmer, 12);
assert.equal(parse(['--disctmr', '12', '--discovery-timmer', '0']).discoveryTimmer, 0);
assert.equal(parse([], { crunchyroll: { disctmr: 4 } }).discoveryTimmer, 4);
assert.equal(parse([], { crunchyroll: { 'discovery-timmer': 0, disctmr: 5 } }).discoveryTimmer, 0);
assert.equal(parse([], { crunchyroll: { forcevid: true, forcevideo: true } }).bypasssync, false);
assert.equal(parse([], { crunchyroll: { bypasssync: true } }).bypasssync, true);
assert.equal(parse(['--bypasssync'], {}).bypasssync, true);
for (const old of ['--forcevideo', '--forcevid']) {
	const command = parser
		.getCommander({}, false)
		.configureOutput({ writeOut() {}, writeErr() {} })
		.exitOverride();
	assert.throws(() => command.parse(['node', 'aniDL', '--service', 'crunchy', old]), /unknown option/);
}

{
	const hd = (input, cfg = {}) => parse(input, cfg, undefined, false, false, 'hidive');
	const mixed = hd(['--vstream', 'web', '--astream', 'api']);
	assert.deepEqual([mixed.vstream, mixed.astream], ['web', 'api']);
	const inverted = hd(['--vs', 'api', '--as', 'web']);
	assert.deepEqual([inverted.vstream, inverted.astream], ['api', 'web']);
	const phone = hd(['--srz', '3926', '-e', '13', '--dubLang', 'eng', '--vstream', 'android', '--astream', 'android', '--dry-run']);
	assert.deepEqual([phone.srz, phone.e, [...phone.dubLang], phone.vstream, phone.astream, phone.dryRun], ['3926', '13', ['eng'], 'android', 'android', true]);
	assert.deepEqual([hd(['--vstream', 'androidtv']).vstream, hd(['--astream', 'androidtv']).astream], ['androidtv', 'androidtv']);
	const tracks = (opts) => [opts.vstream, opts.astream];
	const legacy = { vstream: 'web', astream: 'androidtv' };
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anidl-stream-defaults-'));
	let config;
	try {
		const configDir = path.join(dir, 'config');
		fs.mkdirSync(configDir);
		fs.writeFileSync(
			path.join(configDir, 'cli-defaults.yml'),
			YAML.stringify({ ...legacy, crunchyroll: { vstream: 'android', astream: 'web' }, hidive: { vstream: 'web', astream: 'web' } })
		);
		const { loadCliCfg } = compile('modules/module.cfg-loader.ts', {
			'./module.working-dir': { applicationDir: dir, workingDir: dir, cfgDir: path.join(dir, 'config'), ensureDataRoot() {} },
			'./module.cli-config-migration': compile('modules/module.cli-config-migration.ts'),
			'./module.args': { legacyConfigDestination },
			'./log': { console: output },
			'./module.log-mask': {},
			'./module.crunchy-session-store': {}
		});
		config = loadCliCfg();
		assert.deepEqual(tracks(parse([], config)), ['android', 'web']);
		assert.deepEqual(tracks(hd([], config)), ['web', 'web']);
		fs.writeFileSync(path.join(configDir, 'cli-defaults.user.yml'), YAML.stringify({ hidive: { vstream: 'web', astream: 'api' } }));
		assert.deepEqual(tracks(hd([], loadCliCfg())), ['web', 'api']);
		assert.deepEqual(tracks(parse([], loadCliCfg())), ['androidtv', 'android']);
		fs.writeFileSync(path.join(configDir, 'cli-defaults.user.yml'), YAML.stringify({ hidive: { vstream: 'android', astream: 'android' } }));
		assert.deepEqual(tracks(hd([], loadCliCfg())), ['android', 'android']);
		assert.deepEqual(tracks(hd(['--vstream', 'web'], loadCliCfg())), ['web', 'android']);
		assert.deepEqual(tracks(hd(['--astream', 'api'], loadCliCfg())), ['android', 'api']);
		fs.writeFileSync(path.join(configDir, 'cli-defaults.user.yml'), YAML.stringify({ hidive: { vstream: 'androidtv', astream: 'androidtv' } }));
		assert.deepEqual(tracks(hd([], loadCliCfg())), ['androidtv', 'androidtv']);
		assert.deepEqual(tracks(hd(['--vstream', 'android'], loadCliCfg())), ['android', 'androidtv']);
		assert.deepEqual(tracks(hd(['--astream', 'web'], loadCliCfg())), ['androidtv', 'web']);
		assert.deepEqual(tracks(parse([], loadCliCfg())), ['androidtv', 'android']);
	} finally {
		removeFixture(dir);
	}
	assert.deepEqual(tracks(parse([], {})), ['androidtv', 'android']);
	assert.deepEqual(tracks(parse([], legacy)), ['androidtv', 'android']);
	assert.deepEqual(tracks(parse([], { ...legacy, 'cr-vstream': null })), ['androidtv', 'android']);
	assert.deepEqual(tracks(hd([], legacy)), ['api', 'api']);
	assert.deepEqual(tracks(parse(['--vstream', 'androidtv'], config)), ['androidtv', 'web']);
	assert.deepEqual(tracks(hd(['--astream', 'api'], config)), ['web', 'api']);
	const retiredKeys = { 'cr-vstream': 'android', 'cr-astream': 'web', 'hd-vstream': 'android', 'hd-astream': 'web' };
	assert.deepEqual(tracks(parse([], { ...legacy, ...retiredKeys })), ['androidtv', 'android']);
	assert.deepEqual(tracks(parse([], retiredKeys)), ['androidtv', 'android']);
	assert.deepEqual(tracks(hd([], { ...legacy, ...retiredKeys })), ['api', 'api']);
	assert.deepEqual(tracks(parse([], yamlConfig)), ['androidtv', 'android']);
	assert.deepEqual(tracks(hd([], yamlConfig)), ['api', 'api']);
	for (const key of ['hd-vstream', 'hd-astream', 'cr-vstream', 'cr-astream']) {
		const cmd = parser
			.getCommander({}, false)
			.configureOutput({ writeOut() {}, writeErr() {} })
			.exitOverride();
		assert.throws(() => cmd.parse(['node', 'aniDL', '--' + key, 'web']), /unknown option/);
	}
	assert.match(
		throwsCliError(() => hd(['--vstream', 'ios']), /exit 1/),
		/Allowed: web, api, android, androidtv/
	);
	assert.match(
		throwsCliError(() => parse(['--astream', 'api']), /exit 1/),
		/Invalid value/
	);
	assert.throws(() => hd(['--cstream', 'web']), /unavailable with --service hidive/);
}
assert.equal(parse([], { crunchyroll: { vs: 'android' } }).vstream, 'android');
assert.equal(parse([], { crunchyroll: { as: 'web' } }).astream, 'web');
assert.equal(parse(['--server', '3']).x, 3);
assert.equal(parse(['-x', '2']).server, 2);
assert.equal(parse([], { crunchyroll: { server: 4 } }).x, 4);
assert.equal(parse([], {}, { server: 2 }).x, 2);
assert.equal(getDefault('defaultAudio', { global: { defaultAudio: 'eng' } }), 'eng', 'GUI getDefault returns raw untransformed values');
for (const key of ['discoveryTimmer', 'discovery-timmer', 'disctmr']) assert.equal(parse([], {}, { [key]: 0 }).discoveryTimmer, 0);
for (const invalid of [null, false, true, '', ' ', '-1', '1.5', 'Infinity', '1e3', 1.5, -1, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
	assert.throws(() => parse([], { crunchyroll: { 'discovery-timmer': invalid, disctmr: 5 } }), /nonnegative safe integer/);
}
for (const flag of ['--discovery-timmer', '--disctmr', '-disctmr'])
	for (const invalid of ['-1', '1.5', 'Infinity', '']) assert.throws(() => parse([flag, invalid]), /nonnegative safe integer/);
assert.equal(parse([], { crunchyroll: { 'dry-run': true, dryRun: true } }).dryRun, false);
assert.equal(parse(['--dry-run'], { crunchyroll: { 'dry-run': false } }).dryRun, true);
assert.equal(parse(['--dryRun']).dryRun, true);
assert.equal(yamlConfig.global['offline-lic'], false);
assert.equal(configCanSet(args.find((option) => option.name === 'offline-lic')), true);
assert.equal(parse([], { crunchyroll: { 'offline-lic': true } }).offlineLic, true);
assert.equal(parse(['--offline-lic'], { crunchyroll: { 'offline-lic': false } }).offlineLic, true);
const savedOffline = YAML.parse('global:\n  offline-lic: true\ncrunchyroll:\n  qall: [deu, jpn]\n');
for (const service of ['crunchy', 'hidive']) {
	const group = configGroupName(service);
	const offline = (flags, cfg = savedOffline, override, isGUI = false) => parse(flags, cfg, override, false, isGUI, service);
	assert.equal(offline([], {}).offlineLic, false);
	assert.equal(offline([]).offlineLic, true);
	assert.equal(offline([])['offline-lic'], true);
	assert.equal(offline([], { global: { 'offline-lic': true }, [group]: { 'offline-lic': false } }).offlineLic, false);
	assert.equal(offline([], { global: { 'offline-lic': false }, [group]: { 'offline-lic': true } }).offlineLic, true);
	assert.equal(offline(['--offline-lic=true'], { [group]: { 'offline-lic': false } }).offlineLic, true);
	for (const flag of ['--offline-lic=false', '--no-offline-lic']) {
		assert.equal(offline([flag]).offlineLic, false);
		assert.equal(offline([flag, '--offline-lic']).offlineLic, true);
		assert.equal(offline(['--downloadArchive', flag], savedOffline, { e: '1' }).offlineLic, false);
	}
	assert.equal(offline(['--offline-lic', '--offline-lic=false']).offlineLic, false);
	assert.equal(offline(['--downloadArchive'], savedOffline, { e: '1' }).offlineLic, true);
	assert.equal(offline([], savedOffline, { offlineLic: false }).offlineLic, false);
	assert.equal(offline([], savedOffline, undefined, true).offlineLic, false, 'GUI behavior is unchanged');
	assert.equal(offline(['--checklangs', '-e', '123456789']).offlineLic, true);
	for (const flag of ['--check-auth', '--check-status']) assert.equal(offline([flag]).offlineLic, false, 'standalone diagnostics do not use download defaults');
	for (const invalid of [null, '', 'true', 'false', 'maybe', 0, 1, [], {}]) {
		for (const scope of ['global', group]) {
			const cfg = { [scope]: { 'offline-lic': invalid } };
			assert.throws(() => offline(['-e', '123456789'], cfg), /Invalid value for offline-lic in CLI defaults: expected true or false/);
			assert.equal(offline(['-e', '123456789', '--offline-lic=false'], cfg).offlineLic, false, 'explicit CLI false overrides an invalid saved value');
		}
	}
	assert.throws(() => offline(['-e', '123456789'], YAML.parse('global:\n  offline-lic:\n')), /Invalid value for offline-lic in CLI defaults/);
	const invalidOffline = { global: { 'offline-lic': null }, [group]: { 'offline-lic': 'invalid' } };
	for (const flags of [
		[],
		['--search', 'fixture'],
		['--search', 'fixture', '-e', '123456789'],
		['--auth'],
		['--device', 'web'],
		['--update'],
		['--addArchive', '-s', '123456789']
	]) {
		assert.equal(offline(flags, invalidOffline).offlineLic, false, 'unrelated commands ignore malformed offline defaults');
	}
	for (const flags of [['--checklangs', '-e', '123456789'], ['--downloadArchive'], ['-s', '123456789', '--all'], ['--srz', '123456789', '-e', '1']]) {
		assert.throws(() => offline(flags, invalidOffline), /Invalid value for offline-lic in CLI defaults/);
	}
	for (const flags of [
		['-s', '123456789'],
		['--srz', '123456789']
	]) {
		if (service === 'hidive') assert.throws(() => offline(flags, invalidOffline), /Invalid value for offline-lic in CLI defaults/);
		else assert.equal(offline(flags, invalidOffline).offlineLic, false);
		assert.equal(offline(flags).offlineLic, true, 'valid saved preference behavior remains unchanged');
	}
	assert.equal(offline([], { global: { 'offline-lic': null }, [group]: { 'offline-lic': false } }).offlineLic, false);
	assert.equal(offline(['--offline-lic=true'], { [group]: { 'offline-lic': 'invalid' } }).offlineLic, true);
	assert.equal(offline([], { [group]: { 'offline-lic': 'invalid' } }, undefined, true).offlineLic, false, 'GUI ignores the CLI-only preference');
	for (const flag of ['--check-auth', '--check-status']) {
		assert.equal(offline([flag], { global: { 'offline-lic': null }, [group]: { 'offline-lic': 'invalid' } }).offlineLic, false);
	}
}
const configuredOfflineQall = parse(['-e', 'FIXTURE01'], savedOffline);
assert.equal(configuredOfflineQall.offlineLic, true);
assert.equal(configuredOfflineQall.qall, true);
assert.deepEqual(Array.from(configuredOfflineQall.qallLanguages), ['deu', 'jpn']);
const configuredBareQall = parse(['-e', 'FIXTURE01'], { global: { 'offline-lic': true, qall: true } });
assert.equal(configuredBareQall.offlineLic, true);
assert.equal(configuredBareQall.qall, true);
assert.equal(configuredBareQall.qallLanguages, undefined, 'bare scope reaches the existing offline guard unchanged');
assert.equal(parse([], savedOffline, undefined, false, false, 'adn').offlineLic, false);
assert.equal(parse([], { adn: { 'offline-lic': true } }, undefined, false, false, 'adn').offlineLic, false);
assert.equal(parse([], { global: { 'offline-lic': 'invalid' }, adn: { 'offline-lic': null } }, undefined, false, false, 'adn').offlineLic, false);
const crunchyOfflineWithConfiguredStreams = parse(['--offline-lic'], { crunchyroll: { vstream: 'web', astream: 'androidtv' } });
assert.deepEqual(
	[crunchyOfflineWithConfiguredStreams.offlineLic, crunchyOfflineWithConfiguredStreams.vstream, crunchyOfflineWithConfiguredStreams.astream],
	[true, 'web', 'androidtv']
);
const crunchyOfflineWithAliases = parse(['--offline-lic', '--vs', 'web', '--as', 'androidtv', '--cs', 'web']);
assert.deepEqual(
	[crunchyOfflineWithAliases.offlineLic, crunchyOfflineWithAliases.vstream, crunchyOfflineWithAliases.astream, crunchyOfflineWithAliases.cstream],
	[true, 'web', 'androidtv', 'web']
);
assert.equal(parse(['--offline-lic'], {}, undefined, false, true).offlineLic, false);
assert.equal(parse(['--offline-lic'], {}, undefined, false, false, 'hidive').offlineLic, true);
const hidiveOfflineWithConfiguredStreams = parse(['--offline-lic'], { hidive: { vstream: 'web', astream: 'androidtv' } }, undefined, false, false, 'hidive');
assert.equal(hidiveOfflineWithConfiguredStreams.offlineLic, true);
assert.equal(hidiveOfflineWithConfiguredStreams.vstream, 'web');
assert.equal(hidiveOfflineWithConfiguredStreams.astream, 'androidtv');
assert.equal(parse([], { crunchyroll: { 'offline-lic': true } }, undefined, false, false, 'hidive').offlineLic, false);
for (const flag of ['--offline-lic', '--offline-lic=true', '--offline-lic=false', '--no-offline-lic'])
	assert.throws(() => parse([flag], {}, undefined, false, false, 'adn'), /--offline-lic.*adn/i);
for (const service of ['crunchy', 'hidive']) {
	assert.equal(parse([], { crunchyroll: { checklangs: true } }, undefined, false, false, service).checklangs, false);
	const languages = parse(['--checklangs', '-s', '123456789', '-e', '2', '--offline-lic'], {}, undefined, false, false, service);
	assert.deepEqual([languages.checklangs, languages.s, languages.e, languages.offlineLic], [true, '123456789', '2', true]);
	for (const flag of ['--addArchive', '--downloadArchive', '--update'])
		assert.throws(() => parse(['--checklangs', flag], {}, undefined, false, false, service), /--checklangs cannot be combined/);
	assert.equal(parse([], {}, undefined, false, false, service).threads, 4);
	assert.equal(parse([], { global: { threads: 3 } }, undefined, false, false, service).threads, 3);
	assert.equal(parse(['--threads', '16'], { global: { threads: 3 } }, undefined, false, false, service).threads, 16);
}
assert.throws(() => parse(['--checklangs'], {}, undefined, false, false, 'adn'), /--checklangs.*adn/i);
for (const count of ['0', '17', '1.5', 'invalid']) assert.throws(() => parse(['--threads', count]), /--threads requires an integer from 1 to 16/);
assert.throws(() => parse(['--threads', '4'], {}, undefined, false, false, 'adn'), /--threads.*adn/i);
function help(argv, config = {}) {
	const auth = compile('modules/module.crunchy-cli-auth.ts');
	const mockProcess = {
		argv: ['node', 'aniDL', ...argv],
		platform: 'darwin',
		exit: () => {
			throw Error('unexpected process exit');
		}
	};
	const appArgs = compile(
		'modules/module.app-args.ts',
		{
			'./module.cli-options': cliOptions,
			'./module.args': { args, availableCliServices, groups, configuredDefault, resolveOptionDefault, optionAppliesToService },
			'./module.crunchy-cli-auth': auth,
			'./log': { console: output },
			'./module.langsData': languageData,
			'../@types/enums': enums,
			'./module.fork-display': forkDisplay,
			'../package.json': { description: 'fixture CLI', version: '1.0.0' },
			leven: () => 99
		},
		{ process: mockProcess }
	);
	let captured = '';
	const command = appArgs
		.getCommander(config, false, false, auth.leadingCliService(argv))
		.configureOutput({
			writeOut: (s) => {
				captured += s;
			},
			writeErr: (s) => {
				captured += s;
			}
		})
		.exitOverride();
	command.parse(mockProcess.argv);
	command.outputHelp();
	return captured;
}
for (const [argv, cfg, crunchy] of [
	[['--help'], {}, false],
	[['--service', 'crunchy', '--help'], {}, true],
	[['--help', '--service', 'crunchy'], {}, true],
	[['--help', '--service=crunchy'], {}, true],
	[['--help'], { service: 'crunchy' }, false],
	[['--service', 'hidive', '--help'], {}, false],
	[['--help', '--service=adn'], {}, false]
]) {
	const text = help(argv, cfg);
	assert.equal(text.includes('--discovery-timmer'), crunchy);
	assert.equal(text.includes('--bypasssync'), crunchy);
	assert(!text.includes('--forcevid'));
	assert.equal(text.includes('--check-status'), crunchy || argv.includes('hidive'));
	assert.equal(text.includes('--check-auth'), crunchy || argv.includes('hidive'));
	assert.equal(text.includes('--offline-lic'), crunchy || argv.includes('hidive'));
	if (crunchy) assert.match(text.replace(/\s+/g, ' '), /--offline-lic Use experimental Android phone downloads\./);
	assert.equal(text.includes('--device'), crunchy || argv.includes('hidive'));
	assert(text.includes('--dry-run'));
	assert(text.includes('--update'));
	assert(text.replace(/\s+/g, ' ').includes('Force a Nightly check with or without --service.'));
	assert(text.replace(/\s+/g, ' ').includes('Updates disabled on this fork. Download updates: https://github.com/XxUnkn0wnxX/multi-downloader-nx/releases/tag/nightly-fork'));
	if (crunchy) assert(text.includes('automatic per batch, or per request for multi-dub/--qall'));
	assert(text.includes('--help') && text.includes('--version'));
	assert(!text.includes('--no-qall'));
	assert(!text.includes('--no-offline-lic'));
	if (!crunchy) assert(!text.includes('Crunchyroll CLI:'));
}
const generalHelp = help(['--help']);
assert.doesNotMatch(generalHelp, /\((?:default|config):/i);
const crunchyServiceHelp = help(['--service', 'crunchy', '--help']);
const helpRow = (text, flag) =>
	text
		.replace(/\n {4,}/g, ' ')
		.split('\n')
		.find((line) => line.trimStart().startsWith(flag + ' '));
for (const text of [generalHelp, crunchyServiceHelp]) {
	for (const action of ['-v,', '--show-home', '--open-home']) assert.match(helpRow(text, action), /--debug/);
}
for (const name of ['show-home', 'open-home']) {
	assert.equal(legacyConfigDestination(name), undefined);
	assert.equal(Object.hasOwn(buildDefault().global, name), false);
	const key = name.replace('-h', 'H');
	const saved = { [name]: true, [key]: true };
	const result = parse([], { ...saved, global: saved, crunchyroll: saved });
	assert.equal(result[key], undefined);
	assert.equal(result[name], undefined);
}
const qallHelp = helpRow(crunchyServiceHelp, '--qall');
assert.match(qallHelp, /all languages in streaming mode.*rate limits.*same codes as --dubLang.*--qall jpn,deu or --qall jpn deu.*\(Default: false\)$/);
assert(!qallHelp.includes(qallOption.choices.join(', ')));
assert.match(crunchyServiceHelp.replace(/\s+/g, ' '), /--dubLang .*Crunchy Only: eng, hin, zho, chi, deu, jpn Separate language tags/);
assert.deepEqual(Array.from(qallOption.choices), [...new Set(languages.filter((language) => language.cr_locale).map((language) => language.code))]);
assert.deepEqual(Array.from(args.find((arg) => arg.name === 'dubLang').choices), languageData.dubLanguageCodes);
for (const name of ['defaultAudio', 'defaultSub']) {
	const option = args.find((arg) => arg.name === name);
	for (const field of ['sharedHelp', 'describe', 'docDescribe']) {
		assert(option[field].includes('Possible Values: ' + languageData.dubLanguageCodes.join(', ')), name + ' lists unique language codes');
	}
	assert.equal(option.transformer('eng').cr_locale, 'en-US', name + ' retains the existing locale resolution');
}
assert.match(crunchyServiceHelp.replace(/\s+/g, ' '), /--device androidtv, --device android or --device web/);
const hidiveServiceHelp = help(['--service', 'hidive', '--help']);
for (const flag of ['--show-home', '--open-home']) assert(helpRow(hidiveServiceHelp, flag));
assert.match(helpRow(hidiveServiceHelp, '--search-type'), /all, series, video, playlist or live_event.*\(Default: "all"\)$/);
for (const flag of ['--vs,', '--as,']) assert.match(helpRow(hidiveServiceHelp, flag), /\(Default: "api"\)$/);
assert.match(helpRow(crunchyServiceHelp, '--vs,'), /\(Default: "androidtv"\)$/);
assert.match(helpRow(crunchyServiceHelp, '--as,'), /\(Default: "android"\)$/);
for (const flag of ['--cs,', '--disctmr,', '--forceMuxer', '-f,']) assert.doesNotMatch(helpRow(crunchyServiceHelp, flag), /\((?:default|config):/i);
const explicitDefaults = help(['--service', 'crunchy', '--help'], { global: { q: 0, qall: false, vstream: 'api', cstream: 'web', 'discovery-timmer': 0 } });
assert.match(helpRow(explicitDefaults, '-q'), /\(Config: 0\)$/);
assert.match(helpRow(explicitDefaults, '--qall'), /\(Config: false\)$/);
assert.match(helpRow(explicitDefaults, '--vs,'), /\(Default: "androidtv"\)$/);
assert.match(helpRow(explicitDefaults, '--cs,'), /\(Config: "web"\)$/);
assert.match(helpRow(explicitDefaults, '--disctmr,'), /\(Config: 0\)$/);
assert.match(helpRow(help(['--service', 'crunchy', '--help'], yamlConfig), '--qall'), /\(Config: false\)$/);
const helpConfig = {
	global: { service: 'crunchy', q: 3, qall: ['jpn', 'deu'], vstream: 'web', astream: 'androidtv', 'search-type': 'series' },
	crunchyroll: { q: 7, vs: 'android', qall: 'jpn' },
	hidive: { as: 'android', defaultAudio: 'jpn', defaultSub: 'deu', proxy: 'https://fixture-user:fixture-password@proxy.invalid' }
};
const crHelp = help(['--service', 'crunchy', '--help'], helpConfig);
const hdHelp = help(['--service', 'hidive', '--help'], helpConfig);
for (const text of [crHelp, hdHelp]) {
	assert.match(helpRow(text, '--service'), /global\.service/);
	assert.doesNotMatch(helpRow(text, '--service'), /\((?:Config|Default):/);
}
assert.match(helpRow(crHelp, '-q'), /\(Config: 7\)$/);
assert.match(helpRow(hdHelp, '-q'), /\(Config: 3\)$/);
assert.match(helpRow(crHelp, '--qall'), /\(Config: "jpn"\)$/);
assert.match(helpRow(help(['--service=crunchy', '--help'], { global: helpConfig.global }), '--qall'), /\(Config: \["jpn","deu"\]\)$/);
assert.match(helpRow(crHelp, '--vs,'), /\(Config: "android"\)$/);
assert.match(helpRow(crHelp, '--as,'), /\(Config: "androidtv"\)$/);
assert.match(helpRow(hdHelp, '--vs,'), /\(Config: "web"\)$/);
assert.match(helpRow(hdHelp, '--as,'), /\(Config: "android"\)$/);
assert.match(helpRow(hdHelp, '--search-type'), /\(Config: "series"\)$/);
assert.doesNotMatch(hdHelp, /Defaults to (?:all|api)\.|fixture-user|fixture-password/);
assert.match(helpRow(hdHelp, '--proxy'), /\(Config: configured\)$/);
assert.match(helpRow(hdHelp, '--defaultAudio'), /\(Config: "jpn"\)$/);
assert.match(helpRow(hdHelp, '--defaultSub'), /\(Config: "deu"\)$/);
assert.match(hidiveServiceHelp.replace(/\s+/g, ' '), /--device api opens a window for the same API login as --auth/);
assert.match(hidiveServiceHelp.replace(/\s+/g, ' '), /HIDIVE --auth prompts in the terminal/);
assert.match(hidiveServiceHelp.replace(/\s+/g, ' '), /--device web for website sign-in/);
assert.match(hidiveServiceHelp.replace(/\s+/g, ' '), /--device android for phone sign-in/);
assert(!hidiveServiceHelp.includes('--device chrome'));
assert.match(hidiveServiceHelp.replace(/\s+/g, ' '), /--device androidtv for TV activation/);
assert(!crunchyServiceHelp.includes('--device api'));
assert.match(generalHelp, /Usage: .*--service <service> \[options\] \| --update \[--debug\]/);
assert.deepEqual(Array.from(availableCliServices), ['crunchy', 'hidive']);
assert(generalHelp.replace(/\s+/g, ' ').includes(adnMaintenanceNotice));
// Exercise the retained provider definitions directly, without invoking the disabled CLI route.
const adnServiceHelp = help(['--service', 'adn', '--help']);
const helpFlags = (text) => new Set(Array.from(text.matchAll(/(?:^|[^\w-])(--[\w-]+|-[A-Za-z])(?=$|[^\w-])/g), (match) => match[1]));
const helpsByService = { crunchy: crunchyServiceHelp, hidive: hidiveServiceHelp, adn: adnServiceHelp };
for (const option of args) {
	const flags = [`${option.name.length === 1 ? '-' : '--'}${option.name}`];
	if (option.alias) flags.push(`${option.alias.length === 1 ? '-' : '--'}${option.alias}`);
	for (const flag of flags) {
		assert.equal(helpFlags(generalHelp).has(flag), optionAppliesToService(option), `global help applicability for ${flag}`);
		for (const service of ['crunchy', 'hidive', 'adn'])
			assert.equal(helpFlags(helpsByService[service]).has(flag), optionAppliesToService(option, service), `${service} help applicability for ${flag}`);
	}
}
assert.match(crunchyServiceHelp, /--auth[\s\S]{0,100}Crunchyroll CLI: use --device or --token/);
for (const text of [generalHelp, hidiveServiceHelp, adnServiceHelp]) {
	assert.match(text.replace(/\s+/g, ' '), /--auth Sign in to HIDIVE with your username or email and password/);
	assert(!text.includes('Crunchyroll CLI: use --device or --token'));
}
for (const flag of ['--srz', '--series']) {
	assert(helpFlags(crunchyServiceHelp).has(flag), `Crunchyroll help should include ${flag}`);
	assert(helpFlags(hidiveServiceHelp).has(flag), `HIDIVE help should include ${flag}`);
	assert(!helpFlags(generalHelp).has(flag), `general help should hide ${flag}`);
	assert(!helpFlags(adnServiceHelp).has(flag), `ADN help should hide ${flag}`);
}
for (const text of [generalHelp, crunchyServiceHelp, hidiveServiceHelp, adnServiceHelp]) assert(helpFlags(text).has('--allDubs'));
assert(helpFlags(crunchyServiceHelp).has('--dlVideoOnce'));
assert(helpFlags(adnServiceHelp).has('--dlVideoOnce'));
assert(!helpFlags(hidiveServiceHelp).has('--dlVideoOnce'));
assert(!helpFlags(generalHelp).has('--dlVideoOnce'));
const dubLangOption = args.find((option) => option.name === 'dubLang');
assert(dubLangOption?.sharedHelp);
for (const text of [generalHelp, hidiveServiceHelp, adnServiceHelp]) {
	assert(text.replace(/\s+/g, ' ').includes(dubLangOption.sharedHelp.replace(/\s+/g, ' ')));
	assert(!text.includes('Crunchy Only:'));
	assert(!text.includes('Direct episode-ID'));
	assert(!helpFlags(text).has('--extid'));
}
for (const hint of ['--srz', '--allDubs', '--extid']) assert(helpFlags(crunchyServiceHelp).has(hint));
const privateConfig = { crunchyroll: { token: 'private-cookie' }, hidive: { username: 'private-user', password: 'private-password' } };
const tokenHelp = help(['--service', 'crunchy', '--help'], privateConfig);
const loginHelp = help(['--service', 'hidive', '--help'], privateConfig);
assert.match(helpRow(tokenHelp, '--token'), /\(Config: configured\)$/);
for (const flag of ['--username', '--password']) assert.match(helpRow(loginHelp, flag), /\(Config: configured\)$/);
for (const value of ['private-cookie', 'private-user', 'private-password']) assert(!tokenHelp.includes(value) && !loginHelp.includes(value));
output.log('ok - discovery timer, aliases, config precedence and service-aware help');

const referencePath = path.join(root, 'docs/ARGUMENTS.md');
const docs = fs.readFileSync(referencePath, 'utf8');
const headings = (text) => Array.from(text.matchAll(/^#### `([^`]+)`$/gm), (match) => match[1]);
const providerBlock = (text, service) => {
	const escaped = service.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const match = text.match(new RegExp(`<details>[\\s\\S]*?<summary>[^\\n]*--service ${escaped}[\\s\\S]*?<\\/summary>([\\s\\S]*?)<\\/details>`));
	assert(match, `reference should have an expandable ${service} options section`);
	return match[1];
};
const globalReference = docs.split(/<details>/)[0];
const providerReferences = Object.fromEntries(['crunchy', 'hidive', 'adn'].map((service) => [service, providerBlock(docs, service)]));
assert.match(providerReferences.crunchy, /`--service crunchy --device \[type\] \[browser\]`/);
assert.match(providerReferences.hidive, /`--service hidive --device api`/);
for (const command of ['--device web', '--device web firefox', '--device web chrome']) {
	assert(providerReferences.hidive.includes(`\`${command}\``));
	assert(providerReferences.crunchy.includes(`\`${command}\``));
}
assert(!providerReferences.hidive.includes('`--device chrome`'));
assert(!providerReferences.crunchy.includes('`--device chrome`'));
for (const option of args) {
	const flag = (option.name.length === 1 ? '-' : '--') + option.name;
	assert.equal(headings(globalReference).includes(flag), optionAppliesToService(option), `global reference placement for ${flag}`);
	for (const service of ['crunchy', 'hidive', 'adn']) {
		const present = headings(providerReferences[service]).includes(flag);
		const expected = !optionAppliesToService(option) && optionAppliesToService(option, service);
		assert.equal(present, expected, `${flag} should ${expected ? '' : 'not '}appear in ${service} reference`);
	}
}
const section = (name, service = 'crunchy') => {
	const scope = service ? providerReferences[service] : globalReference;
	return scope.split(`#### \`${name}\``)[1]?.split('#### `')[0] ?? '';
};
assert.match(section('--discovery-timmer'), /`automatic`[\s\S]*`crunchyroll\.discovery-timmer` or `global\.discovery-timmer`/);
assert.match(section('--service', null), /unless saved/i);
assert.match(section('--service', null), /\[`crunchy`, `hidive`\]/);
assert.doesNotMatch(section('--service', null), /crunchyroll\.service|hidive\.service|\*\*Default\*\*/);
assert.match(section('--service', null), /`global\.service`/);
assert.match(section('--service', null), /`--service <name>`/, 'keep the placeholder visible in rendered Markdown');
assert.match(section('--service', null), /`aniDL --service --help`/);
assert.match(globalReference, /Run one of `--version`.*`--show-home`.*`--open-home` at a time.*`--service <name>`.*`--debug` once/);
assert.match(globalReference, /No other arguments.*bare `--service` and `--home`.*`ANIDL_HOME`/);
assert.match(section('-v, --version', null), /aniDL --version.*aniDL -v.*fork revision.*`--debug`.*stderr.*stdout/);
assert.match(section('--show-home', null), /aniDL --service crunchy --show-home/);
for (const name of ['--show-home', '--open-home']) {
	assert.match(section(name, null), /CLI only/);
	assert.match(section(name, null), /`--debug`/);
	assert.doesNotMatch(section(name, null), /global\.|crunchyroll\.|hidive\./);
}
assert(globalReference.includes(adnMaintenanceNotice));
assert(providerReferences.adn.includes(adnMaintenanceNotice));
assert(!docs.includes('--service adn --help'));
assert.match(section('--update', null), /on its own[\s\S]*`--debug`/);
assert.match(section('--dry-run', null), /`false`[\s\S]*`—`/);
for (const [name, service] of [
	['--username', 'hidive'],
	['--password', 'hidive'],
	['--token', 'crunchy'],
	['--forceMuxer', null]
]) {
	assert.match(section(name, service), /`undefined`/);
	assert(!section(name, service).includes('`automatic`'));
}
assert.equal((section('-x', null).match(/`global\.server`/g) ?? []).length, 1);
assert.match(section('--bypasssync'), /`crunchyroll\.bypasssync`/);
assert.match(section('--qall'), /`crunchyroll\.qall` or `global\.qall`/);
assert.match(section('--qall'), /`boolean or language list`/);
for (const service of ['crunchy', 'hidive']) {
	assert.match(section('--checklangs', service), /configured `offline-lic: true`/);
	assert.match(section('--checklangs', service), /`--offline-lic=false`/);
}
assert(!docs.includes('#### `--forcevideo`'));
assert.match(section('--check-status'), /`—`/);
assert.match(section('--check-auth'), /`—`/);
assert.match(section('--home', null), /Select the root that contains config\//);
assert.match(section('--home', null), /\$HOME and %APPDATA%/);
assert.match(section('--home', null), /overrides the ANIDL_HOME environment variable/);
assert.match(section('--auth', null), /On HIDIVE, `--auth` prompts in the terminal. Use `--device api` for the same API login in a window/);
const hidiveDeviceRow = section('--device', 'hidive')
	.split('\n')
	.find((line) => line.startsWith('| HIDIVE |'));
assert(hidiveDeviceRow.includes('[api\\|android\\|androidtv\\|web] [browser]'));
assert.match(section('--offline-lic', 'hidive'), /saved HIDIVE Android phone sign-in/);
assert.match(section('--offline-lic', 'hidive'), /`hidive\.offline-lic` or `global\.offline-lic`/);
assert.match(section('--offline-lic', 'hidive'), /HIGH with `-q 3` or `-q 0`/);
assert(!section('--offline-lic', 'hidive').includes('--cstream'));
assert.match(section('--offline-lic', 'crunchy'), /--cstream/);
assert.match(section('--offline-lic', 'crunchy'), /`crunchyroll\.offline-lic` or `global\.offline-lic`/);
for (const flag of ['--device', '--check-auth', '--check-status']) assert(section(flag, 'hidive').includes('--skipUpdate'));
assert.match(section('--device', 'hidive'), /same API login as `--auth` in the terminal/);
assert.match(section('--device', 'hidive'), /`--device android` for the Android phone login/);
assert.match(section('--check-auth', 'hidive'), /`--service hidive --check-auth`/);
assert.match(section('--vstream'), /`crunchyroll\.vstream` or `global\.vstream`/);
assert.match(section('--astream'), /`crunchyroll\.astream` or `global\.astream`/);
assert.match(section('--vstream', 'hidive'), /`hidive\.vstream` or `global\.vstream`/);
assert.match(section('--astream', 'hidive'), /`hidive\.astream` or `global\.astream`/);
assert.match(section('--search-type', 'hidive'), /`all`, `series`, `video`, `playlist`, `live_event`/);
assert.match(section('--search-type', 'hidive'), /`hidive\.search-type` or `global\.search-type`/);
assert.match(section('--search-type', 'crunchy'), /`crunchyroll\.search-type` or `global\.search-type`/);

const serverOption = args.find((argument) => argument.name === 'x');
serverOption.default.name = 'server';
let generated = '';
try {
	compile('modules/build-docs.ts', {
		'../package.json': { name: 'fixture', version: '1', fork: { channel: 'Nightly', revision: 12 } },
		'./module.args': { adnMaintenanceNotice, args, availableCliServices, configCanSet, configGroupName, groups, cliServices, optionAppliesToService, preferredConfigKey },
		'./module.fork-display': forkDisplay,
		fs: {
			writeFileSync: (outputPath, text) => {
				assert.equal(outputPath, referencePath, 'write the reference to its documented path');
				generated = text;
			}
		},
		path
	});
} finally {
	delete serverOption.default.name;
}
const generatedServer = generated.split('#### `-x`')[1].split('#### `')[0];
assert(generated.startsWith('# fixture v1 (Nightly) [Rev12]'));
assert.equal((generatedServer.match(/`global\.server`/g) ?? []).length, 1, 'matching canonical and alias keys render only once');

assert.equal(parse([], { crunchyroll: { tsd: true } }).tsd, true);
assert.equal(parse([], { crunchyroll: { tsd: true } }).tsdExplicit, false);
assert.equal(parse(['--tsd'], { crunchyroll: { tsd: false } }).tsdExplicit, true);
assert.equal(parse([], { crunchyroll: { tsd: false } }).tsd, false);
assert.equal(parse(['--tsd'], { crunchyroll: { tsd: false } }).tsd, true);
assert.equal(parse([]).dlsubsExplicit, false, 'built-in dlsubs fallback is not explicit');
assert.equal(parse([], { crunchyroll: { dlsubs: ['all'] } }).dlsubsExplicit, true, 'configured dlsubs matching the built-in fallback is explicit');
const skipDefaults = { dlsubs: ['none'], skipSubMux: true, dlVideoOnce: true };
assert.deepEqual(Array.from(parse([], { crunchyroll: skipDefaults }).configuredSkipOptions).sort(), Object.keys(skipDefaults).sort());
assert.deepEqual(Array.from(parse(['--dlsubs', 'all', '--skipSubMux'], { crunchyroll: skipDefaults }).configuredSkipOptions), ['dlVideoOnce']);
assert.deepEqual(Array.from(parse([], { crunchyroll: skipDefaults }, { dlsubs: ['en'] }).configuredSkipOptions).sort(), ['dlVideoOnce', 'skipSubMux']);
assert.equal(parse(['--dlsubs', 'jpn']).dlsubsExplicit, true, 'CLI dlsubs is explicit');
for (const args of [
	['--nosubs', '--dlsubs', 'all'],
	['--dlsubs', 'all', '--nosubs']
]) {
	const parsed = parse(args);
	assert.equal(parsed.nosubs, true);
	assert.deepEqual(Array.from(parsed.dlsubs), ['all']);
	assert.equal(parsed.dlsubsExplicit, true);
}
assert.equal(parse(['--dlsubs', 'jpn'], {}, undefined, false, true).dlsubsExplicit, false, 'GUI parsing does not set the CLI-only marker');
assert.equal(parse(['--', '--dlsubs', 'jpn']).dlsubsExplicit, false, 'delimiter operands are not parsed as CLI options');
assert.equal(parse(['--downloadArchive'], {}, { s: '123' }).dlsubsExplicit, false, 'archive replay keeps built-in dlsubs fallback implicit');
assert.equal(parse(['--dlsubs', 'jpn', '--downloadArchive'], {}, { s: '123' }).dlsubsExplicit, true, 'archive replay preserves explicit CLI dlsubs');
assert.equal(parse([], { crunchyroll: { dlsubs: ['eng'] } }, { s: '123' }).dlsubsExplicit, true, 'archive replay keeps configured dlsubs explicit');
assert.equal(parse(['--', '--dlsubs', 'jpn', '--downloadArchive'], {}, { s: '123' }).dlsubsExplicit, false, 'archive replay ignores delimiter operands');
assert.equal(parse(['--tsd']).requestedActionOrSelector, false);
assert.equal(parse(['--tsd'], savedOffline).requestedActionOrSelector, false, 'a configured download preference is not an explicit action');
assert.equal(parse(['--tsd', '--offline-lic']).requestedActionOrSelector, true, 'explicit offline requests retain the existing action guard');
assert.equal(parse([], { crunchyroll: { tsd: true, all: true } }).requestedActionOrSelector, true);
assert.equal(parse([], { crunchyroll: { tsd: true, all: false } }).requestedActionOrSelector, false);
for (const argv of [
	['--search', 'ab'],
	['--search', ''],
	['--series', 'bad'],
	['-s', 'bad'],
	['--movie-listing', ''],
	['--show-raw', 'bad'],
	['--season-raw', 'bad'],
	['--tsd', 'unexpected']
]) {
	assert.equal(parse(argv).requestedActionOrSelector, true, `selector blocks standalone reset: ${argv.join(' ')}`);
}
