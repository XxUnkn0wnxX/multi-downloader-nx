import packageJSON from '../package.json';
import fs from 'fs';
import path from 'path';
import { adnMaintenanceNotice, args, availableCliServices, cliServices, configCanSet, configGroupName, groups, optionAppliesToService, preferredConfigKey } from './module.args';
import { displayVersion } from './module.fork-display';

const serviceLabels: Record<(typeof cliServices)[number], string> = {
	crunchy: 'Crunchyroll',
	hidive: 'HIDIVE',
	adn: 'ADN'
};

const transformService = (services: Array<'crunchy' | 'hidive' | 'adn' | 'all'>) => {
	if (services.includes('all')) return 'All services';
	return services.map((service) => serviceLabels[service]).join(', ');
};

const intro = `# ${packageJSON.name} v${displayVersion(packageJSON)}

[🚀 Getting started](GET-STARTED.md) · [🔑 Sign in to a service](AUTHENTICATION.md) · [Report an issue](https://github.com/${packageJSON.fork.repository}/issues)

Choose \`crunchy\` or \`hidive\` with \`aniDL --service <name> <options>\`, or [save a default service](GET-STARTED.md#cli-defaults). ${adnMaintenanceNotice}

For general help, run \`aniDL --help\`. For service-specific help, use \`aniDL --service crunchy --help\` or \`aniDL --service hidive --help\`. [Crunchyroll options](#crunchyroll-only-commands-and-options) · [HIDIVE options](#hidive-commands-and-options) · [ADN options](#adn-commands-and-options)

## Legal Warning

This application is not endorsed by or affiliated with *Crunchyroll*, *HIDIVE* or *AnimationDigitalNetwork*.
This application enables you to download videos for offline viewing which may be forbidden by law in your country.
The usage of this application may also cause a violation of the *Terms of Service* between you and the stream provider.
This tool is not responsible for your actions; please make an informed decision before using this application.

## CLI Options

### Legend

- \`\${someText}\` shows that you should replace this text with your own.
  - For example: \`--username \${someText}\` → \`--username Izuco\`.

The **Config defaults** column shows dotted YAML paths, such as \`global.q\`. Use nested mapping keys in the file. Shared settings other than \`global.service\` can also be set in a provider group. For example, \`crunchyroll.q\` overrides \`global.q\` for Crunchyroll. A CLI flag overrides both. See [CLI defaults and migration](GET-STARTED.md#set-defaults-and-output-paths).

Quality-list rates use decimal \`kb/s\` (1 kb/s = 1,000 bits/s). \`KiB/s\` measures 1,024 bytes/s. Manifest bandwidth is an advertised rate and may differ from a file's measured average.

## Global options

These options apply across services. Start the command with the service selector when required, for example \`aniDL --service hidive --auth\`.

Run one of \`--version\` (\`-v\`), \`--show-home\` or \`--open-home\` at a time. You can start with \`--service <name>\` and add \`--debug\` once before or after the action. No other arguments are accepted, including bare \`--service\` and \`--home\`. These commands prepare the data folder without reading or migrating CLI defaults. Set \`ANIDL_HOME\` to select a different folder.

AniDL reserves \`--show-home\`, \`--open-home\`, \`--version\` and \`-v\` as separate arguments, even after \`--\`. To use one as a literal filename, attach it with \`=\`, for example \`--fileName=--open-home\`.

#### \`-v, --version\`

Run \`aniDL --version\` or \`aniDL -v\` to print the version, release channel and fork revision (\`${displayVersion(packageJSON)}\`). Add \`--debug\` to print the Node.js version, platform and architecture on stderr. Only the AniDL version line goes to stdout.

#### \`--show-home\`

Run \`aniDL --show-home\` to print the absolute path of the active [AniDL data folder](GET-STARTED.md#configuration-folder). CLI only. Add \`--debug\` to see which setting selected the folder. Diagnostics go to stderr so stdout contains only the path. For example, \`aniDL --service crunchy --show-home\` prints the same path as \`aniDL --show-home\`.

#### \`--open-home\`

Run \`aniDL --open-home\` to open the active data folder in your file manager. CLI only. Add \`--debug\` to trace folder selection and the file manager launch on stderr.
`;

const renderOptions = (options: typeof args, service?: string) => {
	let docs = '';
	Object.entries(groups).forEach(([key, value]) => {
		const groupArgs = options.filter((argument) => argument.group === key);
		if (!groupArgs.length) return;
		docs += `\n\n### ${value.slice(0, -1)}\n`;

		docs += groupArgs
			.map((argument) => {
				const flag = (argument.name.length > 1 ? '--' : '-') + argument.name;
				const provider = argument.service.find((name) => name === service);
				const serviceDoc = provider && provider !== 'all' ? argument.serviceDocs?.[provider] : undefined;
				const isSelector = argument.name === 'service';
				const showDefault = !isSelector && argument.default !== undefined;
				const choices = isSelector ? availableCliServices : (serviceDoc?.choices ?? argument.choices);
				const usage = [service ? `--service ${service}` : '', flag, serviceDoc?.usage ?? argument.usage].filter(Boolean).join(' ');
				const columns = [
					'**Service**',
					'**Usage**',
					'**Type**',
					'**Required**',
					'**Alias**',
					...(choices ? ['**Choices**'] : []),
					...(showDefault ? ['**Default**'] : []),
					'**Config defaults**'
				];
				const separator = columns.map(() => '---');
				const defaultValue =
					serviceDoc?.default ??
					(argument.default === undefined
						? undefined
						: typeof argument.default === 'object'
							? Array.isArray(argument.default)
								? JSON.stringify(argument.default)
								: (argument.default as any).default === undefined
									? (argument.defaultLabel ?? 'undefined')
									: (argument.default as any).default
							: argument.default);
				const configKey = preferredConfigKey(argument);
				const configGroups = [service && configGroupName(service), 'global'].filter(Boolean);
				const configEntry = isSelector ? '`global.service`' : configCanSet(argument) ? configGroups.map((group) => `\`${group}.${configKey}\``).join(' or ') : '`—`';
				const cells = [
					transformService(argument.serviceDocs && provider ? [provider] : argument.service),
					`\`${usage}\``,
					`\`${argument.docType ?? argument.type}\``,
					`\`${isSelector ? 'For service commands unless saved' : argument.demandOption ? 'Yes' : 'No'}\``,
					`\`${(argument.alias ? `${argument.alias.length > 1 ? '--' : '-'}${argument.alias}` : undefined) ?? '—'}\``,
					...(choices ? [`[${choices.map((choice) => `\`${choice || "''"}\``).join(', ')}]`] : []),
					...(showDefault ? [`\`${defaultValue}\``] : []),
					configEntry
				];
				return [
					`#### \`${flag}\``,
					'',
					`| ${columns.join(' | ')} |`,
					`| ${separator.join(' | ')} |`,
					`| ${cells.map((cell) => cell.replace(/\|/g, '\\|')).join(' | ')} |`,
					'',
					serviceDoc?.description ?? (argument.docDescribe === true ? argument.describe : argument.docDescribe)
				].join('\n');
			})
			.join('\n');
	});
	return docs;
};

const globalOptions = args.filter((option) => optionAppliesToService(option));
const providerSections = cliServices.map((service) => {
	const label = serviceLabels[service];
	const options = args.filter((option) => !option.service.includes('all') && optionAppliesToService(option, service));
	return `<a id="${service === 'crunchy' ? 'crunchyroll-only-commands-and-options' : `${service}-commands-and-options`}"></a>

## ${label} options

<details>
<summary>Show options for <code>--service ${service}</code> (${label})</summary>

${service === 'adn' ? adnMaintenanceNotice : `Use \`--service ${service}\` unless \`${service}\` is your saved service. For the full help on your computer, run \`aniDL --service ${service} --help\`.`}
${service === 'crunchy' ? '\n[🔑 Crunchyroll sign-in walkthroughs](AUTHENTICATION.md#crunchyroll) · [How AniDL chooses video quality](QOL.md#how-anidl-chooses-crunchyroll-video-quality)\n' : service === 'hidive' ? '\n[HIDIVE sign-in](AUTHENTICATION.md#hidive-and-adn) · [HIDIVE search and streaming](GET-STARTED.md#hidive-streaming)\n' : ''}
${renderOptions(options, service)}

</details>`;
});

const docs = `${intro}${renderOptions(globalOptions)}

${providerSections.join('\n\n')}

[Back to the CLI walkthrough](GET-STARTED.md)
`;

fs.writeFileSync(path.resolve(__dirname, '..', 'docs', 'ARGUMENTS.md'), docs);
