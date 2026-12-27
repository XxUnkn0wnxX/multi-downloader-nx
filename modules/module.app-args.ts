import { existsSync } from 'node:fs';
import { Command, Help, type Option } from 'commander';
import { args, availableCliServices, AvailableMuxer, configuredDefault, groups, normalizeLegacyStream, optionAppliesToService, resolveOptionDefault } from './module.args';
import { isWebBrowser, leadingCliService, WEB_BROWSER_INVALID, type WebBrowser } from './module.crunchy-cli-auth';
import { displayVersion } from './module.fork-display';
import { LanguageItem } from './module.langsData';
import { DownloadInfo } from '../@types/messageHandler';
import { HLSCallback } from './hls-download';
import leven from 'leven';
import { console } from './log';
import { CrunchyVideoPlayStreams, CrunchyAudioPlayStreams } from '../@types/enums';
import pj from '../package.json';

export let argvC: {
	[x: string]: unknown;
	ccTag: string;
	defaultAudio: LanguageItem;
	defaultSub: LanguageItem;
	ffmpegOptions: string[];
	mkvmergeOptions: string[];
	force: 'Y' | 'y' | 'N' | 'n' | 'C' | 'c';
	skipUpdate: boolean;
	dryRun?: boolean;
	checklangs?: boolean;
	offlineLic?: boolean;
	checkStatus?: boolean;
	checkAuth?: boolean;
	bypasssync?: boolean;
	videoTitle: string;
	override: string[];
	fsRetryTime: number;
	forceMuxer: AvailableMuxer | undefined;
	username: string | undefined;
	password: string | undefined;
	token: string | true | undefined;
	device: string | boolean | undefined;
	webProfile?: WebBrowser;
	silentAuth: boolean;
	requestedActionOrSelector?: boolean;
	crunchyAuthExplicit?: boolean;
	tsdExplicit?: boolean;
	dlsubsExplicit?: boolean;
	dubLangExplicit?: boolean;
	configuredSkipOptions?: string[];
	skipSubMux: boolean;
	downloadArchive: boolean;
	addArchive: boolean;
	but: boolean;
	auth: boolean | undefined;
	dlFonts: boolean | undefined;
	search: string | undefined;
	searchType: string;
	page: number | undefined;
	locale: string;
	new: boolean | undefined;
	movieListing: string | undefined;
	showRaw: string | undefined;
	seasonRaw: string | undefined;
	series: string | undefined;
	s: string | undefined;
	srz: string | undefined;
	e: string | undefined;
	extid: string | undefined;
	q: number;
	qall: boolean;
	qallLanguages?: string[];
	discoveryTimmer?: number;
	x: number;
	cstream: keyof typeof CrunchyVideoPlayStreams;
	vstream: keyof typeof CrunchyVideoPlayStreams;
	astream: keyof typeof CrunchyAudioPlayStreams;
	tsd: boolean | undefined;
	partsize: number;
	threads?: number;
	hslang: string;
	dlsubs: string[];
	skipMuxOnSubFail: boolean;
	novids: boolean | undefined;
	noaudio: boolean | undefined;
	nosubs: boolean | undefined;
	dubLang: string[];
	CC: boolean;
	all: boolean;
	fontSize: number;
	combineLines: boolean;
	allDubs: boolean;
	timeout: number;
	waittime: number;
	simul: boolean;
	mp4: boolean;
	skipmux: boolean | undefined;
	fileName: string;
	numbers: number;
	nosess: boolean;
	debug: boolean | undefined;
	raw: boolean;
	rawoutput: string;
	nocleanup: boolean;
	help: boolean | undefined;
	service: 'crunchy' | 'hidive' | 'adn';
	update: boolean;
	fontName: string | undefined;
	_: (string | number)[];
	$0: string;
	dlVideoOnce: boolean;
	chapters: boolean;
	removeBumpers: boolean;
	originalFontSize: boolean;
	keepAllVideos: boolean;
	syncTiming: boolean;
	callbackMaker?: (data: DownloadInfo) => HLSCallback;
	// Subtitle Fix Options
	noASSConv: boolean;
	noSubFix: boolean;
	srtAssFix: boolean;
	layoutResFix: boolean;
	scaledBorderAndShadowFix: boolean;
	scaledBorderAndShadow: 'yes' | 'no';
	originalScriptFix: boolean;
	subtitleTimestampFix: boolean;
	// Proxy
	proxy: string;
	proxyAll: boolean;
};

export type ArgvType = typeof argvC;

const singleServiceError = 'Choose one service per command. Put --service and its name first.';

const supportsSpacedEpisodeSelectors = (service?: string) => service === 'crunchy' || service === 'hidive';
const compactEpisodeSelector = (value: string) =>
	value
		.trim()
		.replace(/\s*([,-])\s*/g, '$1')
		.replace(/\s+/g, ' ');
const episodeSelectorUsage = 'Invalid episode selection for -e. For a season or series, use whole episode numbers, for example -e 1, 4, 6-10.';
const episodeSelectorTerm = /^(?:[A-Za-z]*\d+|[A-Z0-9]{9,})$/;

function validEpisodeSelector(value: string): boolean {
	return value.split(value.includes(',') ? ',' : ' ').every((part) => {
		if (episodeSelectorTerm.test(part)) return true;
		const range = /^[A-Za-z]*(\d+)-(\d+)$/.exec(part);
		if (!range) return false;
		const end = Number(range[2]);
		return Number.isSafeInteger(end) && Number(range[1]) <= end;
	});
}

function readEpisodeSelector(program: Command, operands: readonly string[], first: string, start: number) {
	let value = compactEpisodeSelector(first);
	let end = start;
	for (let index = start + 1; index < operands.length; index++) {
		const part = compactEpisodeSelector(operands[index]);
		// A following flag ends the operand. Remaining fragments must join with a separator.
		if (/^-\D/.test(part)) break;
		if (!part || (!/[,-]$/.test(value) && !/^[,-]/.test(part))) program.error(episodeSelectorUsage);
		value += part;
		end = index;
	}
	if (!validEpisodeSelector(value)) program.error(episodeSelectorUsage);
	return { value, end };
}

// Normalize legacy CLI spellings while preserving positional arguments after the delimiter.
const processArgv = (program: Command, requireSingleService = false, service?: string) => {
	const argv = process.argv.slice(0, 2);
	let requiredOperand = false;
	let sawService = false;
	let sawDevice = false;
	let webProfile: string | undefined;
	let qallLanguages: string[] | undefined;
	const push = (arg: string) => {
		argv.push(arg);
		if (requiredOperand) {
			requiredOperand = false;
			return;
		}
		// Match Commander's exact options first, then its grouped short-option grammar.
		let remaining = arg;
		while (true) {
			const option = program.options.find((candidate) => candidate.short === remaining || candidate.long === remaining);
			if (option) {
				requiredOperand = option.required;
				return;
			}
			if (remaining.length <= 2 || remaining[0] !== '-' || remaining[1] === '-') return;
			const short = program.options.find((candidate) => candidate.short === remaining.slice(0, 2));
			if (!short || short.required || short.optional) return;
			remaining = `-${remaining.slice(2)}`;
		}
	};
	const arrayFlags = args.filter((a) => a.type === 'array').map((a) => `--${a.name}`);

	for (let i = 2; i < process.argv.length; i++) {
		const arg = process.argv[i];

		if (arg === '--' && !requiredOperand) return { argv: argv.concat(process.argv.slice(i)), delimiterIndex: argv.length, webProfile, qallLanguages };
		if (requireSingleService && /^--?service(?:=|$)/.test(arg)) {
			if (sawService) program.error(singleServiceError);
			sawService = true;
		}

		const next = process.argv[i + 1];
		if (!requiredOperand && supportsSpacedEpisodeSelectors(service)) {
			const attached = /^(?:--episode=|-e(?=[A-Z\d.]|[A-Za-z]+[.\d]))(.*)$/.exec(arg)?.[1];
			if (attached !== undefined || arg === '-e' || arg === '--episode') {
				if (attached === undefined && (next === undefined || /^-\D/.test(next))) program.error(episodeSelectorUsage);
				const selection = readEpisodeSelector(program, process.argv, attached ?? next, attached === undefined ? i + 1 : i);
				push(`--episode=${selection.value}`);
				i = selection.end;
				continue;
			}
		}
		const isDeviceOption = arg === '--device' || arg === '-device' || arg.startsWith('--device=');
		if (isDeviceOption) {
			if (sawDevice) program.error('Use --device only once per command.');
			sawDevice = true;
		}
		const deviceValue = arg === '--device' || arg === '-device' ? next : arg.startsWith('--device=') ? arg.slice('--device='.length) : undefined;
		const profileIndex = arg === '--device' || arg === '-device' ? i + 2 : i + 1;
		const profileValue = process.argv[profileIndex];
		if (deviceValue === 'web' && profileValue && !profileValue.startsWith('-')) {
			webProfile = profileValue;
			push('--device=web');
			i = profileIndex;
			continue;
		}
		if (deviceValue !== undefined && deviceValue !== 'web' && isWebBrowser(profileValue)) {
			webProfile = profileValue;
			push(arg);
			if (arg === '--device' || arg === '-device') push(String(next));
			i = profileIndex;
			continue;
		}
		if ((arg === '--token' || arg === '-token') && next?.startsWith('-') && next !== '--') {
			const flag = next.split('=', 1)[0];
			const long = flag.replace(/^-(?=[a-zA-Z]{2,}$)/, '--');
			const known = program.options.some((option) => option.short === flag || option.long === flag || option.long === long);
			// A dash-prefixed file was valid with the old required token argument. Real flags still take precedence.
			if (!known) {
				if (!existsSync(next)) program.error('Invalid --token input or unknown option. With Crunchyroll selected, use --token alone for examples.');
				push(`--token=${next}`);
				i++;
				continue;
			}
		}

		// Preserve the boolean option and capture only its optional CLI language list.
		if (!requiredOperand && (arg === '--qall' || arg === '-qall' || arg.startsWith('--qall='))) {
			const value = arg.startsWith('--qall=') ? arg.slice('--qall='.length) : undefined;
			qallLanguages = undefined;
			push(value === 'false' ? '--no-qall' : '--qall');
			if (value === undefined) {
				const languages: string[] = [];
				while (i + 1 < process.argv.length && !process.argv[i + 1].startsWith('-')) languages.push(process.argv[++i]);
				if (languages.length) qallLanguages = languages;
			} else if (value !== 'true' && value !== 'false') qallLanguages = [value];
			continue;
		}
		if (!requiredOperand && arg === '--no-qall') qallLanguages = undefined;

		// Allow an explicit CLI value to override the saved offline preference.
		if (!requiredOperand && (arg === '--offline-lic=true' || arg === '--offline-lic=false')) {
			push(arg === '--offline-lic=true' ? '--offline-lic' : '--no-offline-lic');
			continue;
		}

		if (/^-[a-zA-Z]{2,}$/.test(arg)) {
			const found = args.find((a) => a.name === arg.substring(1) || a.alias === arg.substring(1));
			if (found) {
				push(`--${found.name}`);
				continue;
			}
		}

		if (arrayFlags.includes(arg)) {
			const col = [];
			let n = i + 1;

			while (n < process.argv.length && !process.argv[n].startsWith('-')) {
				col.push(process.argv[n]);
				n++;
			}

			push(arg);
			push(col.join(' '));
			i = n - 1;
			continue;
		}

		push(arg);
	}

	return { argv, delimiterIndex: undefined, webProfile, qallLanguages };
};

// Preserve explicit empty selectors and positional arguments for standalone actions.
const actionSelectors = new Set([
	'auth',
	'device',
	'token',
	'silentAuth',
	'dlFonts',
	'cmsindex',
	'new',
	'search',
	'search-type',
	'page',
	'series',
	'movie-listing',
	'show-raw',
	'season-raw',
	'show-list-raw',
	's',
	'e',
	'extid',
	'offline-lic',
	'checklangs',
	'all',
	'but',
	'update',
	'downloadArchive',
	'addArchive'
]);
const markActionSelection = (program: Command, parsed: ArgvType, isGUI: boolean, cfg: Record<string, unknown>) => {
	const explicit = (name: string) => program.getOptionValueSource(name) === 'cli';
	parsed.nosess = !isGUI && (parsed.service === 'crunchy' || parsed.service === 'hidive') && explicit('nosess') && parsed.nosess === true;
	if (parsed.nosess) {
		for (const name of ['auth', 'device', 'token', 'silentAuth', 'username', 'password']) {
			if (!explicit(name)) delete parsed[name];
		}
	}
	parsed.crunchyAuthExplicit = explicit('device') || explicit('token');
	if (!isGUI && parsed.service === 'hidive' && explicit('device')) {
		const allowed = ['service', 'device', 'debug', 'dryRun', 'nosess', 'skipUpdate', 'help', 'version'];
		if (program.options.some((option) => explicit(option.attributeName()) && !allowed.includes(option.attributeName())))
			program.error(
				'Use HIDIVE --device api, --device android, --device androidtv or --device web [firefox|chrome] with optional --debug, --dry-run, --nosess or --skipUpdate.'
			);
		for (const name of ['token', 'username', 'password', 'silentAuth', 'auth']) delete parsed[name];
	}
	if (!isGUI && parsed.service === 'crunchy' && (parsed.crunchyAuthExplicit || explicit('auth') || explicit('silentAuth'))) {
		// Saved CLI defaults must not turn an explicit login or help request into two competing methods.
		for (const name of ['token', 'username', 'password', 'silentAuth']) {
			if (!explicit(name)) delete parsed[name];
		}
	}
	const crunchyConfigScopes = [cfg.global, cfg.crunchyroll];
	const configuredForCrunchy = (name: string) =>
		crunchyConfigScopes.some((scope) => scope && typeof scope === 'object' && (scope as Record<string, unknown>)[name] !== undefined);
	if (parsed.service === 'crunchy') {
		const skipOptions = ['novids', 'noaudio', 'nosubs', 'dlsubs', 'hslang', 'dlVideoOnce', 'skipmux', 'skipSubMux', 'skipMuxOnSubFail'];
		parsed.configuredSkipOptions = skipOptions.filter((name) => !explicit(name) && configuredForCrunchy(name));
		parsed.dubLangExplicit = !isGUI && (explicit('dubLang') || configuredForCrunchy('dubLang'));
	}
	parsed.tsdExplicit = program.getOptionValueSource('tsd') === 'cli' && parsed.tsd === true;
	parsed.checklangs = !isGUI && explicit('checklangs') && parsed.checklangs === true;
	if (parsed.checklangs && ['auth', 'device', 'token', 'update', 'addArchive', 'downloadArchive'].some(explicit)) {
		console.error('--checklangs cannot be combined with sign-in, update or archive commands.');
		process.exit(1);
	}
	const offlineConfigApplies = !isGUI && (parsed.service === 'crunchy' || parsed.service === 'hidive') && !parsed.checkStatus && !parsed.checkAuth;
	if (offlineConfigApplies && typeof parsed.offlineLic !== 'boolean' && savedOfflineValidationApplies(parsed)) {
		console.error('Invalid value for offline-lic in CLI defaults: expected true or false (YAML boolean).');
		process.exit(1);
	}
	parsed['offline-lic'] = parsed.offlineLic = offlineConfigApplies && parsed.offlineLic === true;
	parsed.dlsubsExplicit = !isGUI && parsed.service === 'crunchy' && (explicit('dlsubs') || configuredForCrunchy('dlsubs'));
	parsed.requestedActionOrSelector =
		program.args.length > 0 ||
		args.some((item) => {
			if (!actionSelectors.has(item.name)) return false;
			const option = declaredOption(program, item.name);
			if (!option) return false;
			const native = option.attributeName();
			// A configured offline preference is not an explicit action selector.
			if (item.name === 'offline-lic') return explicit(native) && parsed[native] === true;
			return item.type === 'boolean'
				? parsed[native] === true
				: program.getOptionValueSource(native) === 'cli' || (item.default === undefined && parsed[native] !== undefined);
		});
};

const flagName = (name: string) => (name.length === 1 ? '-' : '--') + name;
const declaredOption = (program: Command, name: string) => program.options.find((option) => (name.length === 1 ? option.short === `-${name}` : option.long === `--${name}`));

const acceptsServiceOption = (item: (typeof args)[number], service: string) =>
	optionAppliesToService(item, service) || item.compatibilityServices?.some((name) => name === service);

const currentCliService = (isGUI: boolean) => (isGUI ? undefined : leadingCliService(process.argv.slice(2)));

const validateServiceOptions = (program: Command, service: ArgvType['service']) => {
	if (!service) return;
	for (const item of args) {
		if (acceptsServiceOption(item, service)) continue;
		const option = declaredOption(program, item.name);
		if (!option || program.getOptionValueSource(option.attributeName()) !== 'cli') continue;
		const allowed = item.service
			.filter((name) => availableCliServices.includes(name))
			.map((name) => `--service ${name}`)
			.join(' or ');
		console.error(`${flagName(item.name)} is unavailable with --service ${service}.${allowed ? ` Use ${allowed}.` : ' This option has no effect in this CLI version.'}`);
		process.exit(1);
	}
};

const normalizeParsed = (program: Command, parsed: ArgvType) => {
	for (const item of args) {
		const native = declaredOption(program, item.name)?.attributeName();
		if (!native || parsed[native] === undefined) continue;
		parsed[item.name] = parsed[native];
		if (item.alias) parsed[item.alias] = parsed[native];
	}
};

// Normalize and validate only the effective language input, after CLI/config precedence.
const normalizeLanguageCodes = (input: unknown, flag: '--dubLang' | '--qall', validate: boolean) => {
	const values: unknown[] = Array.isArray(input) ? input : [input];
	const codes = values.flatMap((value) =>
		typeof value === 'string'
			? value
					.trim()
					.split(/[\s,]+/)
					.filter(Boolean)
			: [String(value)]
	);
	const choices = args.find((item) => item.name === flag.slice(2))?.choices ?? [];
	const invalid = [...new Set(codes.filter((code) => !choices.includes(code)))];
	if (!codes.length || values.some((value) => typeof value === 'string' && !value.trim())) invalid.push('<empty>');
	if (validate && invalid.length) {
		console.error(`Invalid language tags for ${flag}: ${invalid.join(', ')}`);
		process.exit(1);
	}
	return codes;
};

const normalizeDubLang = (parsed: ArgvType, validate: boolean) => {
	parsed.dubLang = normalizeLanguageCodes(parsed.dubLang, '--dubLang', validate);
};

const crunchyDownloadSelected = (parsed: ArgvType) => {
	if (parsed.checklangs || parsed.addArchive || parsed.update || (parsed.all && parsed.but)) return false;
	if (parsed.auth || parsed.silentAuth || parsed.device !== undefined || parsed.token !== undefined || parsed.username !== undefined || parsed.password !== undefined)
		return false;
	if (parsed.dlFonts || parsed.cmsindex || parsed.new || (parsed.search && parsed.search.length > 2)) return false;
	if (parsed.downloadArchive) return true;
	const catalogueId = (value: unknown) => typeof value === 'string' && /^[0-9A-Z]{9,}$/.test(value);
	const selectedEpisodes = Boolean(parsed.e || parsed.all || parsed.but);
	// Match the existing Crunchyroll CLI dispatch precedence without changing its paths.
	if (catalogueId(parsed.series)) return selectedEpisodes;
	if ([parsed.movieListing, parsed.showRaw, parsed.seasonRaw].some(catalogueId) || parsed.showListRaw) return false;
	if (catalogueId(parsed.s)) return selectedEpisodes;
	return Boolean(parsed.e || parsed.extid);
};

const savedOfflineValidationApplies = (parsed: ArgvType) => {
	if (parsed.checklangs) return true;
	if (parsed.service === 'crunchy') return crunchyDownloadSelected(parsed);
	if (parsed.service !== 'hidive' || parsed.addArchive || parsed.update || (parsed.all && parsed.but)) return false;
	if (parsed.auth || parsed.device !== undefined || (parsed.search && parsed.search.length > 2)) return false;
	if (parsed.downloadArchive) return true;
	// HIDIVE intentionally uses its selected playback profile even for ordinary season/series listings.
	const catalogueId = (value: unknown) => typeof value === 'string' && parseInt(value, 10) > 0;
	if (catalogueId(parsed.s) || catalogueId(parsed.series)) return true;
	return !parsed.new && Boolean(parsed.e);
};

const normalizeQallLanguages = (program: Command, parsed: ArgvType, isGUI: boolean, languages?: string[]) => {
	// A saved discovery preference is not part of a non-download CLI action.
	// Keep explicit CLI validation and the existing GUI behavior unchanged.
	if (!isGUI && parsed.service === 'crunchy' && program.getOptionValueSource('qall') !== 'cli' && languages === undefined && !crunchyDownloadSelected(parsed)) {
		parsed.qall = false;
		return;
	}
	const scope: unknown = parsed.qall;
	let effectiveLanguages: unknown = languages;
	// Commander retains the YAML default only when no explicit CLI override wins.
	if (scope === true || scope === 'true') parsed.qall = true;
	else if (scope === false || scope === 'false') parsed.qall = false;
	else if (typeof scope === 'string' || (Array.isArray(scope) && scope.every((tag) => typeof tag === 'string'))) {
		parsed.qall = true;
		effectiveLanguages ??= scope;
	} else {
		console.error('Invalid value for --qall: expected true, false or Crunchyroll language tags');
		process.exit(1);
	}
	if (parsed.qall && effectiveLanguages !== undefined) parsed.qallLanguages = [...new Set(normalizeLanguageCodes(effectiveLanguages, '--qall', true))];
};

const normalizeCC = (parsed: ArgvType, isGUI: boolean) => {
	const value: unknown = parsed.CC;
	if (value === true || value === 'true') parsed.CC = true;
	else if (value === false || value === 'false') parsed.CC = false;
	else if (isGUI || !parsed.service || parsed.service === 'crunchy') {
		console.error('Invalid value for --CC: expected true or false');
		process.exit(1);
	}
};

const validateWebProfile = (parsed: ArgvType, profile?: string) => {
	if (profile === undefined) return;
	if (parsed.device !== 'web' || !isWebBrowser(profile)) {
		console.error(WEB_BROWSER_INVALID);
		process.exit(1);
	}
	parsed.webProfile = profile;
};

const rejectDevicePositionals = (program: Command) => {
	if (program.getOptionValueSource('device') === 'cli' && program.args.length) {
		program.error('Unexpected argument after --device. For web sign-in, use --device web [firefox|chrome].');
	}
};

const diagnosticModifiers = 'with optional --debug, --nosess, --skipUpdate, --home <path>, --proxy <url> or --proxyAll.';
export const checkStatusUsage = `Use --service crunchy --check-status or --service hidive --check-status ${diagnosticModifiers}`;
export const checkAuthUsage = `Use --service crunchy --check-auth or --service hidive --check-auth ${diagnosticModifiers}`;
export const updateUsage = `Use --update on its own or after --service <crunchy|hidive> ${diagnosticModifiers}`;

/** Validate raw diagnostic arguments before Commander can exit for help or version. */
export function statusInvocation(argv: string[], flag: '--check-status' | '--check-auth' | '--update' = '--check-status'): 'none' | 'valid' | 'invalid' {
	const update = flag === '--update';
	if (!argv.some((arg) => arg === flag || arg.startsWith(`${flag}=`) || (update && arg === '-update'))) return 'none';
	const serviceAllowed = (service: string) => service === 'crunchy' || service === 'hidive' || (update && service === 'adn');
	let status = 0,
		service = 0;
	for (let i = 0; i < argv.length; i++) {
		const arg = update ? argv[i].replace(/^-(?=[a-zA-Z]+$)/, '--') : argv[i];
		const allowService = !update || i === 0;
		if (arg === flag) status++;
		else if (['--nosess', '--skipUpdate', '--debug', '--proxyAll'].includes(arg)) continue;
		else if (arg === '--proxy' && argv[i + 1]?.trim() && !argv[i + 1].startsWith('-')) i++;
		else if (arg.startsWith('--proxy=') && arg.slice('--proxy='.length).trim()) continue;
		else if (allowService && arg === '--service' && serviceAllowed(argv[i + 1])) {
			service++;
			i++;
		} else if (allowService && arg.startsWith('--service=') && serviceAllowed(arg.slice('--service='.length))) service++;
		else return 'invalid';
	}
	return status === 1 && (service === 1 || (update && service === 0)) ? 'valid' : 'invalid';
}

const guiArguments = new Map<string, ArgvType>();

const appArgv = (
	cfg: {
		[key: string]: unknown;
	},
	isGUI = false,
	guiService?: 'crunchy' | 'hidive' | 'adn'
) => {
	const provider = isGUI ? guiService : currentCliService(false);
	const cached = isGUI && guiService ? guiArguments.get(guiService) : argvC;
	if (cached) return cached;
	const raw = process.argv.slice(2);
	const authStatus = isGUI ? 'none' : statusInvocation(raw, '--check-auth');
	const status = isGUI ? 'none' : statusInvocation(raw);
	if (authStatus === 'invalid') throw new Error(checkAuthUsage);
	if (status === 'invalid') throw new Error(checkStatusUsage);
	const diagnostic = authStatus === 'valid' || status === 'valid' || (!isGUI && statusInvocation(raw, '--update') === 'valid');
	const defaults = diagnostic
		? {
				global: Object.fromEntries(
					args.filter(({ name }) => name === 'proxy' || name === 'proxyAll').map((option) => [option.name, configuredDefault(option, cfg, provider)])
				)
			}
		: cfg;
	const defaultErrors: unknown[] = [];
	const argv = getCommander(defaults, isGUI, !isGUI, provider, isGUI ? undefined : defaultErrors);
	const processed = processArgv(argv, !isGUI, isGUI ? undefined : provider);
	argv.parse(processed.argv);
	const parsed = argv.opts() as ArgvType;
	validateWebProfile(parsed, processed.webProfile);
	if (!isGUI) validateServiceOptions(argv, parsed.service);
	rejectDevicePositionals(argv);
	if (!isGUI && parsed.version && !defaultErrors.length) {
		global.console.log(displayVersion(pj));
		process.exit(0);
	}
	// Help is informational. Do not validate saved media preferences or dispatch an action.
	if (!isGUI && (process.argv.length <= 2 || parsed.help)) {
		argv.outputHelp();
		process.exit(0);
	}
	if (defaultErrors.length) throw defaultErrors[0];
	if (!isGUI && supportsSpacedEpisodeSelectors(provider) && typeof parsed.episode === 'string') {
		if (!validEpisodeSelector(parsed.episode)) argv.error(episodeSelectorUsage);
		if (provider === 'hidive' && !parsed.s && !parsed.series && !parsed.checklangs) {
			const id = Number(parsed.episode);
			if (!/^\d+$/.test(parsed.episode) || !Number.isSafeInteger(id) || id <= 0) {
				argv.error('Use one numeric HIDIVE content ID for a direct download. With -s or --srz, use a list or range such as -e 1, 4, 6-10.');
			}
		}
	}

	if (!diagnostic) {
		normalizeDubLang(parsed, !isGUI && !(parsed.downloadArchive && argv.getOptionValueSource('dubLang') !== 'cli'));
		normalizeCC(parsed, isGUI);
	}
	normalizeParsed(argv, parsed);
	markActionSelection(argv, parsed, isGUI, defaults);
	// Resolve the saved scope after effective selectors and temporary sign-in preferences are known.
	if (!diagnostic) normalizeQallLanguages(argv, parsed, isGUI, processed.qallLanguages);

	if (isGUI && guiService) guiArguments.set(guiService, parsed);
	else argvC = parsed;
	return parsed;
};

const overrideArguments = (cfg: { [key: string]: unknown }, override: Partial<typeof argvC>, isGUI = false) => {
	const defaultErrors: unknown[] = [];
	const service = currentCliService(isGUI);
	const argv = getCommander(cfg, isGUI, false, service, isGUI ? undefined : defaultErrors);
	const { argv: baseArgv, delimiterIndex, webProfile: cliWebProfile, qallLanguages: cliQallLanguages } = processArgv(argv, false, service);
	const overrides: string[] = [];
	let overrideWebProfile: string | undefined;

	for (const [rawKey, val] of Object.entries(override)) {
		if (val === undefined || rawKey === 'qallLanguages') continue;
		if (rawKey === 'webProfile') {
			overrideWebProfile = String(val);
			continue;
		}
		const item = args.find((arg) => arg.name === rawKey || arg.alias === rawKey || declaredOption(argv, arg.name)?.attributeName() === rawKey);
		const key = item?.name ?? rawKey;
		const normalizedVal = normalizeLegacyStream(key, val);
		if (typeof normalizedVal === 'boolean') {
			if (key === 'CC') {
				overrides.push('--CC', String(val));
				continue;
			}
			if (!normalizedVal && (key === 'qall' || key === 'offline-lic')) overrides.push(`--no-${key}`);
			if (normalizedVal) overrides.push(key.length > 1 ? `--${key}` : `-${key}`);
		} else {
			overrides.push(key.length > 1 ? `--${key}` : `-${key}`, String(normalizedVal));
		}
	}

	baseArgv.splice(delimiterIndex ?? baseArgv.length, 0, ...overrides);
	const data = argv.parse(baseArgv);
	const parsed = data.opts() as ArgvType;
	validateWebProfile(parsed, overrideWebProfile ?? cliWebProfile);
	rejectDevicePositionals(data);
	if (!isGUI && (process.argv.length <= 2 || parsed.help)) {
		argv.outputHelp();
		process.exit(0);
	}
	if (defaultErrors.length) throw defaultErrors[0];
	// Archive replay must honor its exclusions even when --all is set on the CLI or in the defaults.
	if (override.all === false) parsed.all = false;

	normalizeDubLang(parsed, !isGUI);
	normalizeCC(parsed, isGUI);
	normalizeParsed(data, parsed);
	markActionSelection(data, parsed, isGUI, cfg);
	normalizeQallLanguages(data, parsed, isGUI, override.qallLanguages ?? (override.qall === undefined ? cliQallLanguages : undefined));

	argvC = parsed;
};

export { appArgv, overrideArguments, getCommander };

const getCommander = (cfg: Record<string, unknown>, isGUI: boolean, requireSingleService = false, service?: string, defaultErrors?: unknown[]) => {
	const program = new Command();
	program
		.name(process.platform === 'win32' ? 'aniDL.exe' : 'aniDL')
		.description(pj.description)
		.usage(
			service
				? '--service <service> [options]'
				: '--service <service> [options] | --update [--debug] | --help [--debug] | --debug | --version [--debug] | --show-home [--debug] | --open-home [--debug]'
		)
		.allowUnknownOption(false)
		.allowExcessArguments(true);

	// Let the CLI validate the entire invocation before displaying a requested version.
	const versionHelp = isGUI ? 'Show version' : 'Show version, channel and fork revision. Add --debug for Node.js and platform details.';
	if (requireSingleService) program.option('-v, --version', versionHelp);
	else program.version(displayVersion(pj), '-v, --version', versionHelp);

	const data = args.map((a) => {
		const provider = a.service.find((name) => name === service && name !== 'all');
		const scoped = provider && provider !== 'all' ? a.serviceDocs?.[provider] : undefined;
		// CLI startup already selected the service. A provider group cannot select itself.
		const resolved = resolveOptionDefault(a, !isGUI && a.name === 'service' ? {} : cfg, service);
		return {
			...a,
			demandOption: !isGUI && a.demandOption,
			group: groups[a.group],
			default: resolved.value,
			fromConfig: resolved.fromConfig,
			choices: scoped?.choices ?? a.choices,
			// A setting for another service can be present in the same YAML file.
			transformer: !service || acceptsServiceOption(a, service) ? a.transformer : undefined
		};
	});

	const helpMetadata = new Map<Option, (typeof data)[number]>();
	for (const item of data) {
		const option = program.createOption(
			(item.alias
				? `${item.alias.length === 1 ? `-${item.alias}` : `--${item.alias}`}, ${item.name.length === 1 ? `-${item.name}` : `--${item.name}`}`
				: item.name.length === 1
					? `-${item.name}`
					: `--${item.name}`) + (['CC', 'device', 'token'].includes(item.name) ? ' [value]' : item.type === 'boolean' ? '' : ` <value>`),
			item.describe ?? ''
		);
		if (item.default !== undefined) {
			let value = item.default;
			try {
				if (item.transformer) value = item.transformer(item.default as any);
			} catch (error) {
				// Preserve the configured value for help, but never run a command with a failed default transform.
				if (!defaultErrors) throw error;
				defaultErrors.push(error);
			}
			option.default(value, ['token', 'password', 'username'].includes(item.name) ? 'configured' : undefined);
		}

		const optionNames = [...args.map((a) => `--${a.name}`), ...args.map((a) => (a.alias ? `-${a.alias}` : null)).filter(Boolean)];

		option.argParser((value) => {
			if (item.name === 'service' && requireSingleService && program.getOptionValueSource('service') === 'cli') program.error(singleServiceError);
			if (['CC', 'device', 'token'].includes(item.name)) return value;
			if (item.transformer) return item.transformer(value);
			const checkedChoice = ['cstream', 'vstream', 'astream'].includes(item.name) || (service === 'hidive' && item.name === 'search-type');
			if (checkedChoice && item.choices && !item.choices.includes(value)) {
				const hint = service !== 'hidive' && ['chrome', 'firefox'].includes(value) ? ' Use web and choose the browser at sign-in with --device web <browser>.' : '';
				program.error(`Invalid value '${value}' for --${item.name}. Allowed: ${item.choices.join(', ')}.${hint}`);
			}

			if (item.name === 'e' && !isGUI && supportsSpacedEpisodeSelectors(service)) return compactEpisodeSelector(value);

			// Prevent from passing other options als value for option
			if (value && typeof value === 'string' && value.startsWith('-') && optionNames.includes(value)) return undefined;

			if (item.type === 'boolean') {
				if (value === undefined) return true;
				if (value === 'true') return true;
				if (value === 'false') return false;
				return Boolean(value);
			}

			if (item.name === 'dubLang') return value;

			if (item.type === 'array') {
				if (typeof value === 'string' && value.includes(',')) {
					return value.split(',').map((v) => v.trim());
				}

				if (typeof value === 'string' && value.includes(' ')) {
					return value.split(' ').map((v) => v.trim());
				}

				return Array.isArray(value) ? value : [value];
			}

			if (item.type === 'number') {
				const num = Number(value);
				return Number.isFinite(num) ? num : 0;
			}

			if (item.type === 'string') {
				if (value === undefined) return undefined;
				return value;
			}

			return value;
		});

		helpMetadata.set(option, item);
		program.addOption(option);
	}

	program.addOption(program.createOption('--no-qall').hideHelp());
	program.addOption(program.createOption('--no-offline-lic').hideHelp());

	program.configureHelp({
		visibleOptions(command) {
			const selected = command.opts().service as string | undefined;
			const options = Help.prototype.visibleOptions.call(this, command).filter((option) => {
				const metadata = helpMetadata.get(option);
				return !metadata || optionAppliesToService(metadata, selected);
			});
			// Startup handles these actions. Show them in CLI help without accepting them alongside service actions.
			if (!isGUI) {
				options.push(command.createOption('--show-home', 'Print the absolute path of the active AniDL data folder. Add --debug to trace folder selection.'));
				options.push(command.createOption('--open-home', 'Open the active AniDL data folder in your file manager. Add --debug to trace the launch.'));
			}
			return options;
		},
		optionDescription(option) {
			const selected = program.opts().service;
			const item = helpMetadata.get(option);
			const description = selected === 'crunchy' ? option.description : (item?.sharedHelp ?? option.description);
			if (!selected || item?.default === undefined || item.name === 'service') return description;

			// Use the setting before runtime transforms turn language codes into objects.
			// Commander would also hide string and list defaults on boolean flags such as --qall.
			const value = item.default;
			const privateProxy = item.name === 'proxy' && value && (typeof value !== 'string' || !/^https?:\/\/[^/?#@\s]+\/?$/i.test(value));
			const label = privateProxy ? 'configured' : (option.defaultValueDescription ?? JSON.stringify(value));
			return `${description} (${item.fromConfig ? 'Config' : 'Default'}: ${label})`;
		}
	});

	// Custom logic for suggesting corrections for misspelled options
	program.hook('preAction', (_, command) => {
		const used = command.parent?.args || [];

		const validOptions = [...args.map((a) => a.name), ...args.map((a) => a.alias).filter((a): a is string => a !== undefined)];

		const unknownOptions = used.filter((arg) => arg.startsWith('-'));
		const suggestions: Record<string, boolean> = {};

		unknownOptions.forEach((opt) => {
			const cleaned = opt.replace(/^-+/, '');

			const closest = validOptions.find((vo) => {
				const dist = leven(vo, cleaned);
				return dist <= 2 && dist > 0;
			});

			if (closest && !suggestions[closest]) {
				console.info(`Unknown option ${opt}, did you mean --${closest}?`);
				suggestions[closest] = true;
			} else if (!suggestions[cleaned]) {
				console.info(`Unknown option ${opt}`);
				suggestions[cleaned] = true;
			}
		});
	});

	return program;
};
