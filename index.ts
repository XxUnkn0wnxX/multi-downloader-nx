// Capture the window loader's launch environment before configuration loads .env.
import './modules/module.crunchy-phone-runtime';
import packageJson from './package.json';
import { displayVersion, forkReleaseUrl } from './modules/module.fork-display';
import { adnMaintenanceNotice, availableCliServices, cliServices, groupedDefaultConflicts, savedCliService } from './modules/module.args';
import { cliInvocation, crunchyCliAuthDecision, leadingCliService } from './modules/module.crunchy-cli-auth';

(async () => {
	process.env.isGUI = 'false';
	const { cfgDir, ensureDataRoot, parseDataDirArgs, runHomeCommand } = await import('./modules/module.working-dir');
	const dirOption = parseDataDirArgs(process.argv.slice(2));
	if (dirOption.error) {
		global.console.error(dirOption.error);
		process.exitCode = 1;
		return;
	}
	let raw = dirOption.args;
	if (dirOption.directory !== undefined) process.argv = [...process.argv.slice(0, 2), ...raw];
	const [first] = raw;
	const version = raw.length === 1 && (first === '--version' || first === '-v');
	const helpFlags = ['--help', '-h', '-help'];
	const debugFlags = ['--debug', '-debug'];
	let selectedService = leadingCliService(raw);
	const serviceFlag = first === '--service' || first === '-service';
	const bareService = serviceFlag && (raw.length === 1 || raw[1]?.startsWith('-'));

	// Validate standalone actions before saved-service lookup, locking or defaults migration.
	let actionStart = 0;
	if (bareService) actionStart = 1;
	else if (selectedService && cliServices.includes(selectedService)) actionStart = serviceFlag ? 2 : 1;
	const { homeAction, versionFlag } = dirOption;
	if (homeAction && (selectedService === undefined || actionStart > 0)) {
		const options = raw.slice(actionStart);
		const debug = options.some((arg) => debugFlags.includes(arg));
		if (!options.includes(homeAction) || options.length !== (debug ? 2 : 1)) {
			global.console.error(`Use ${homeAction} on its own, with optional --service, --home <path> or --debug.`);
			process.exitCode = 1;
		} else if (!(await runHomeCommand(homeAction, debug))) process.exitCode = 1;
		return;
	}
	if (versionFlag && (raw[actionStart] !== versionFlag || (dirOption.delimiterIndex ?? raw.length) !== actionStart + 1)) {
		global.console.error(`Use ${versionFlag} on its own, with optional --service or --home <path>.`);
		process.exitCode = 1;
		return;
	}
	if (version || raw.every((arg) => helpFlags.includes(arg) || debugFlags.includes(arg))) {
		try {
			// Leave stdout usable for scripts even during first-run setup or repair.
			ensureDataRoot(version ? global.console.error : global.console.info);
		} catch {
			process.exitCode = 1;
			return;
		}
		if (version) {
			global.console.log(displayVersion(packageJson));
			return;
		}
		const { prepareCliDefaults } = await import('./modules/module.cfg-loader');
		try {
			prepareCliDefaults();
		} catch {
			process.exitCode = 1;
		}
		if (!raw.length || raw.some((arg) => helpFlags.includes(arg))) {
			const { getCommander } = await import('./modules/module.app-args');
			getCommander({}, false).outputHelp();
		}
		if (raw.some((arg) => debugFlags.includes(arg)))
			global.console.info(
				`AniDL ${displayVersion(packageJson)}\nNode ${process.version} | ${process.platform} ${process.arch}\nTo debug a service command, put --service first and add --debug. You can omit --service if you saved a default.`
			);
		return;
	}
	const globalUpdate = selectedService === undefined && (raw.includes('--update') || raw.includes('-update'));
	const optionStart = bareService ? 1 : 0;
	// A saved preference never repairs a misspelled name, a late selector or a repeated selector.
	const useSavedService =
		!globalUpdate &&
		(bareService || selectedService === undefined) &&
		(raw.length === optionStart || /^--?[^-]/.test(raw[optionStart])) &&
		!raw.slice(optionStart, dirOption.delimiterIndex).some((arg) => /^--?service(?:=|$)/.test(arg));
	if (globalUpdate || useSavedService || (selectedService && availableCliServices.includes(selectedService))) {
		try {
			// Prepare the profile before reading it, taking a service lock or opening logs.
			ensureDataRoot();
		} catch {
			process.exitCode = 1;
			return;
		}
	}
	if (useSavedService) {
		try {
			const { readCliDefaultsForSelection } = await import('./modules/module.cli-config-migration');
			selectedService = savedCliService(readCliDefaultsForSelection(cfgDir));
		} catch (error) {
			global.console.error(error instanceof Error ? error.message : String(error));
			process.exitCode = 1;
			return;
		}
	}
	if (!globalUpdate && (!selectedService || !availableCliServices.includes(selectedService))) {
		const message = `Choose a service first. Use --service with exactly one name (${availableCliServices.join(', ')}).`;
		if (selectedService === 'adn') global.console.error(adnMaintenanceNotice);
		else if (raw.length === 1 && (first === '--auth' || first === '-auth')) global.console.error(message);
		else {
			const example = raw.length === 1 && (first === '--device' || first === '--token' || first === '--check-auth') ? first : '--help';
			global.console.error(`${message} For example:\n  ${cliInvocation()} --service crunchy ${example}`);
		}
		process.exitCode = 1;
		return;
	}
	if (useSavedService && selectedService) {
		// Give logging, diagnostics, argument parsing and archive replay the same explicit selection.
		raw = ['--service', selectedService, ...raw.slice(optionStart)];
		process.argv = [...process.argv.slice(0, 2), ...raw];
	}
	try {
		if (selectedService) {
			const { claimServiceInstance } = await import('./modules/module.service-instance');
			claimServiceInstance(selectedService);
		}
	} catch (error) {
		global.console.error(error instanceof Error ? error.message : String(error));
		process.exitCode = 1;
		return;
	}
	const [{ console }, { appArgv, overrideArguments, statusInvocation, checkAuthUsage, checkStatusUsage, updateUsage }, yamlCfg] = await Promise.all([
		import('./modules/log'),
		import('./modules/module.app-args'),
		import('./modules/module.cfg-loader')
	]);
	const recoveryBudget = { used: false };
	const status = statusInvocation(raw);
	const authStatus = statusInvocation(raw, '--check-auth');
	if (status === 'invalid' || authStatus === 'invalid') {
		console.error(authStatus === 'invalid' ? checkAuthUsage : checkStatusUsage);
		process.exitCode = 1;
		return;
	}
	const updateStatus = statusInvocation(raw, '--update');
	if (updateStatus === 'invalid') {
		console.error(updateUsage);
		process.exitCode = 1;
		return;
	}
	let cliDefaults: ReturnType<typeof yamlCfg.loadCliCfg>;
	try {
		cliDefaults = yamlCfg.loadCliCfg();
	} catch {
		process.exitCode = 1;
		if (raw.some((arg) => helpFlags.includes(arg))) {
			const { getCommander } = await import('./modules/module.app-args');
			const help = getCommander({}, false, false, selectedService);
			help.setOptionValue('service', selectedService);
			help.outputHelp();
		}
		return;
	}
	if (useSavedService) {
		try {
			if (savedCliService(cliDefaults) !== selectedService) throw new Error('global.service changed during startup. Run the command again.');
		} catch (error) {
			console.error(error instanceof Error ? error.message : String(error));
			process.exitCode = 1;
			return;
		}
	}
	const conflicts = groupedDefaultConflicts(cliDefaults);
	if (conflicts.length) console.warn(`CLI config duplicates global defaults in ${conflicts.join(', ')}. Provider settings take precedence.`);
	const argv = appArgv(cliDefaults);
	if (updateStatus === 'valid') {
		const { default: update } = await import('./modules/module.updater');
		await update(true);
		console.warn(`Updates disabled on this fork. Download updates: ${forkReleaseUrl(packageJson.fork)}`);
		process.exitCode = 1;
		return;
	}
	if (argv.nosess) yamlCfg.ignoreSavedProviderSessions();
	const authDecision = crunchyCliAuthDecision(argv);
	if (argv.service === 'crunchy' && (argv.checklangs || status === 'valid' || authStatus === 'valid' || authDecision.kind === 'continue') && yamlCfg.isCRDeviceSignInPending()) {
		console.error('A Crunchyroll device sign-in is in progress. Finish it or press Ctrl-C in its terminal, then try again.');
		process.exitCode = 1;
		return;
	}
	if (status === 'valid' || authStatus === 'valid') {
		const service = argv.service === 'hidive' ? new (await import('./hidive')).default(false, true) : new (await import('./crunchy')).default(false, recoveryBudget, true);
		if (!(await service.cli())) process.exitCode = 1;
		return;
	}
	if (argv.checklangs) {
		if (argv.all && argv.but) {
			console.error('--all and --but exclude each other!');
			process.exitCode = 1;
			return;
		}
		const service = argv.service === 'hidive' ? new (await import('./hidive')).default(false, true) : new (await import('./crunchy')).default(false, recoveryBudget, true);
		if (!(await service.cli())) process.exitCode = 1;
		return;
	}
	if (argv.dryRun && argv.addArchive) {
		console.error('--dry-run cannot be combined with --update or --addArchive.');
		process.exitCode = 1;
		return;
	}
	if (authDecision.kind !== 'continue') {
		(authDecision.kind === 'notice' ? console.info : console.error)(authDecision.message);
		if (authDecision.kind === 'error') process.exitCode = 1;
		return;
	}
	if (argv.service === 'hidive' && argv.crunchyAuthExplicit && (argv.device === 'api' || argv.device === 'web' || argv.device === 'android' || argv.device === 'androidtv')) {
		const service = new (await import('./hidive')).default(false, true);
		if (!(await service.cli())) process.exitCode = 1;
		return;
	}
	const { makeCommand, addToArchive } = await import('./modules/module.downloadArchive');
	const archiveCommands = argv.downloadArchive && !argv.addArchive && !(argv.all && argv.but) ? makeCommand(argv.service) : undefined;
	if (archiveCommands?.length === 0) {
		const name = argv.service === 'crunchy' ? 'Crunchyroll' : argv.service.toUpperCase();
		console.info(`No archived entries for ${name}.`);
		return;
	}
	const [{ default: Crunchy }, { default: Hidive }, { default: ADN }, { default: update }] = await Promise.all([
		import('./crunchy'),
		import('./hidive'),
		import('./adn'),
		import('./modules/module.updater')
	]);
	const SERVICES: Record<string, any> = { crunchy: Crunchy, hidive: Hidive, adn: ADN };
	if (!argv.dryRun && !argv.skipUpdate) await update();

	if (argv.all && argv.but) {
		console.error('--all and --but exclude each other!');
		return;
	}

	if (argv.addArchive) {
		if (argv.service === 'crunchy') {
			if (argv.s === undefined && argv.series === undefined) return console.error('`-s` or `--srz` not found');
			if (argv.s && argv.series) return console.error('Both `-s` and `--srz` found');
			await addToArchive(
				{
					service: 'crunchy',
					type: argv.s === undefined ? 'srz' : 's'
				},
				(argv.s === undefined ? argv.series : argv.s) as string
			);
			console.info('Added %s to the downloadArchive list', argv.s === undefined ? argv.series : argv.s);
		} else if (argv.service === 'hidive') {
			if (argv.s === undefined) return console.error('`-s` not found');
			await addToArchive(
				{
					service: 'hidive',
					//type: argv.s === undefined ? 'srz' : 's'
					type: 's'
				},
				(argv.s === undefined ? argv.series : argv.s) as string
			);
			console.info('Added %s to the downloadArchive list', argv.s === undefined ? argv.series : argv.s);
		}
	} else if (archiveCommands) {
		for (const command of archiveCommands) {
			overrideArguments(cliDefaults, command);
			const Service = SERVICES[argv.service];
			if (!Service) {
				console.error('Unknown service:', argv.service);
				process.exit(1);
			}

			const service = argv.service === 'crunchy' ? new Crunchy(false, recoveryBudget) : new Service();
			const result = await service.cli();
			if ((argv.service === 'crunchy' || argv.service === 'hidive') && result === false) {
				process.exitCode = 1;
				if (argv.service === 'crunchy') break;
			}
		}
	} else if (argv.service) {
		const Service = SERVICES[argv.service];
		if (!Service) {
			console.error('Unknown service:', argv.service);
			process.exit(1);
		}

		const service = argv.service === 'crunchy' ? new Crunchy(false, recoveryBudget) : new Service();
		const result = await service.cli();
		if ((argv.service === 'crunchy' || argv.service === 'hidive') && result === false) process.exitCode = 1;
	}
})();
