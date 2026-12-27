import 'dotenv/config';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import path from 'path';
import os from 'node:os';
import fs from 'node:fs';
import { args as cliOptions } from './module.args';
import { developerDataFolder, seedReleaseUserData, seedUserData, userDataDir } from './module.user-config';
import { dataArchiveName } from './module.data-archive';
import { maskLogCredentials } from './module.log-mask';

export { userDataDir };

function expandHomePath(value: string, option: string): { directory?: string; error?: string } {
	let missing: string | undefined;
	const expandedPath = value.replace(/\$\{([A-Za-z_]\w*)\}|\$(?:env:)?([A-Za-z_]\w*)|%([A-Za-z_]\w*)%/g, (reference, braced, shell, windows) => {
		const name = (braced ?? shell ?? windows) as string;
		const expanded = process.env[name];
		if (expanded === undefined) missing ??= name;
		return expanded ?? reference;
	});
	if (missing) return { error: `Environment variable ${missing} is not set for ${option}.` };
	if (!expandedPath.trim() || expandedPath.includes('\0')) return { error: `Set ${option} to a folder path.` };
	return { directory: expandedPath.replace(/^~(?=$|[/\\])/, () => os.homedir()) };
}

const requiredOptions = new Set(
	cliOptions
		.filter(({ name, type }) => type !== 'boolean' && !['CC', 'device', 'token', 'service'].includes(name))
		.flatMap(({ name, alias }) => [name, alias])
		.flatMap((name) => (name ? (name.length === 1 ? [`-${name}`] : [`--${name}`, `-${name}`]) : []))
);

// Commander also accepts grouped short flags, e.g. -he for -h -e.
const shortBooleans = new Set([
	'v',
	...cliOptions
		.filter((option) => option.type === 'boolean')
		.flatMap(({ name, alias }) => [name, alias])
		.filter((flag) => flag?.length === 1)
]);
function needsOperand(flag: string): boolean {
	if (requiredOptions.has(flag)) return true;
	if (!/^-[a-zA-Z]{2,}$/.test(flag)) return false;
	return [...flag.slice(1, -1)].every((letter) => shortBooleans.has(letter)) && requiredOptions.has('-' + flag.slice(-1));
}

type StandaloneAction = '--show-home' | '--open-home' | '--version' | '-v';
function isStandaloneAction(arg: string): arg is StandaloneAction {
	return arg === '--show-home' || arg === '--open-home' || arg === '--version' || arg === '-v';
}

// Unlike ordinary required values, these arguments stop before another flag.
const stopAtFlag = new Set(['-e', '--episode', '-episode', '--home', '-home', ...cliOptions.filter(({ type }) => type === 'array').map(({ name }) => `--${name}`)]);

// -vq1 contains -v. An attached value (-qv) or a legacy name (-vstream) does not.
function hasShortVersion(arg: string): boolean {
	if (!arg.startsWith('-') || arg.startsWith('--') || !arg.includes('v')) return false;
	const name = arg.slice(1);
	if (cliOptions.some((option) => option.name === name || option.alias === name)) return false;
	return [...name.slice(0, name.indexOf('v'))].every((letter) => shortBooleans.has(letter));
}

function standaloneAction(args: string[]): StandaloneAction | undefined {
	// Reserve exact query tokens even after a missing value or --. Attached values stay literal.
	const action = args.find(isStandaloneAction);
	if (action) return action;

	// Reject malformed queries like --version=true and -hv only in option positions.
	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === '--') break;
		const flag = arg.split('=', 1)[0];
		if (isStandaloneAction(flag)) return flag;
		if (hasShortVersion(arg)) return '-v';
		if (!stopAtFlag.has(arg) && needsOperand(arg)) i++;
	}
}

export function parseDataDirArgs(argv: string[]): { args: string[]; action?: StandaloneAction; delimiterIndex?: number; directory?: string; error?: string } {
	// Validate a query against the original command before expanding or removing --home.
	const action = standaloneAction(argv);
	if (action) return { args: argv, action };
	const args: string[] = [];
	let directory: string | undefined;
	let requiredOperand: string | undefined;
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === '--' && !requiredOperand) {
			const raw = args.concat(argv.slice(i));
			return { args: raw, delimiterIndex: args.length, directory };
		}
		const flag = arg.split('=', 1)[0];
		if (flag !== '--home' && flag !== '-home') {
			args.push(arg);
			requiredOperand = !requiredOperand && needsOperand(arg) ? arg : undefined;
			continue;
		}
		if (requiredOperand) return { args, error: `Provide a value for ${requiredOperand} before ${flag}.` };
		if (directory !== undefined) return { args, error: 'Use --home once per command.' };
		const value = arg === flag ? argv[++i] : arg.slice(flag.length + 1);
		if (!value?.trim() || (arg === flag && value.startsWith('-')) || value.includes('\0')) return { args, error: `Use ${flag} followed by a folder path.` };
		const expanded = expandHomePath(value, flag);
		if (expanded.error) return { args, error: expanded.error };
		directory = expanded.directory;
	}
	return { args, directory };
}

const packaged = (process as NodeJS.Process & { pkg?: unknown }).pkg;
export const applicationDir = packaged ? path.dirname(process.execPath) : path.join(__dirname, '/..');

const explicitDataDir = process.env.isGUI === 'true' ? undefined : parseDataDirArgs(process.argv.slice(2)).directory;
const envHome = process.env.ANIDL_HOME;
const configuredHome = !explicitDataDir && envHome?.trim() ? expandHomePath(envHome, 'ANIDL_HOME') : undefined;
const override = explicitDataDir || configuredHome?.directory || process.env.contentDirectory;
export const workingDir = path.resolve(override || (packaged ? userDataDir() : path.join(applicationDir, developerDataFolder)));
const installedDefaults = path.join(applicationDir, 'config-defaults');
// Plain tsc emits lib/*.js but leaves loose starter assets in the checkout.
const checkout = path.dirname(applicationDir);
export const sourceCheckout = !packaged && path.basename(applicationDir) === 'lib' && fs.existsSync(path.join(checkout, 'modules', 'module.working-dir.ts')) ? checkout : undefined;
export const defaultConfigDir = sourceCheckout && !fs.existsSync(installedDefaults) ? path.join(sourceCheckout, 'config-defaults') : installedDefaults;
export const cfgDir = path.join(workingDir, 'config');

function removeLegacyDeveloperLink(directory: string): void {
	// Earlier compiled builds linked their default to the release profile.
	if (!fs.lstatSync(directory, { throwIfNoEntry: false })?.isSymbolicLink()) return;
	try {
		const target = fs.readlinkSync(directory);
		if (path.relative(path.toNamespacedPath(path.resolve(applicationDir, target)), path.toNamespacedPath(userDataDir())) === '') fs.unlinkSync(directory);
	} catch (error) {
		// Another startup may have replaced the old link with the developer directory.
		if (fs.lstatSync(directory, { throwIfNoEntry: false })?.isSymbolicLink()) throw error;
	}
}

let ready = false;
export function ensureDataRoot(report = global.console.info): void {
	if (ready) return;
	try {
		if (configuredHome?.error) throw new Error(configuredHome.error);
		if (packaged) seedReleaseUserData(workingDir, path.join(applicationDir, dataArchiveName), report);
		else {
			if (!override && __filename.endsWith('.js')) removeLegacyDeveloperLink(path.join(applicationDir, developerDataFolder.toLowerCase()));
			seedUserData(workingDir, defaultConfigDir, report);
		}
		ready = true;
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		const location = configuredHome?.error ? '' : ` at ${workingDir}`;
		global.console.error(`Could not prepare the AniDL data folder${location}. ${reason}`);
		throw error;
	}
}

// These commands run before service logging. Keep stdout usable for scripts and leave existing logs alone.
export async function runHomeCommand(action: '--show-home' | '--open-home', debug: boolean): Promise<boolean> {
	const trace = (message: string) => {
		if (debug) global.console.error(maskLogCredentials(`[DEBUG] ${action}: ${message}`));
	};
	const source = configuredHome ? 'ANIDL_HOME' : override ? 'contentDirectory' : packaged ? 'packaged default' : 'developer default';
	trace(`Resolving the data folder from ${source}.`);
	if (!configuredHome?.error) trace(`Resolved data folder: ${workingDir}`);
	try {
		ensureDataRoot(global.console.error);
	} catch {
		trace(configuredHome?.error ? 'Data folder resolution failed.' : 'Data folder setup failed.');
		return false;
	}
	if (action === '--show-home') {
		global.console.log(workingDir);
		return true;
	}
	try {
		await openDataRoot(trace);
		return true;
	} catch (error) {
		trace(`File manager launch failed: ${error instanceof Error ? error.message : 'unknown error'}`);
		global.console.error(`Could not open the AniDL data folder. Open it manually at ${workingDir}`);
		return false;
	}
}

/** Pass the resolved directory as a single argument, never as a shell command. */
async function openDataRoot(trace: (message: string) => void): Promise<void> {
	if (process.platform === 'win32') {
		const explorer = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe');
		trace(`Opening the folder with ${explorer}.`);
		const child = spawn(explorer, [workingDir], { stdio: 'ignore', detached: true });
		// Explorer may hand off to the desktop and exit with status 1 even on success.
		await once(child, 'spawn');
		child.unref();
		trace('Explorer started.');
		return;
	}
	const finder = process.platform === 'darwin';
	const command = finder ? '/usr/bin/open' : 'xdg-open';
	trace(`Opening the folder with ${command}${finder ? ' -a Finder' : ''}.`);
	const child = spawn(command, finder ? ['-a', 'Finder', workingDir] : [workingDir], { stdio: 'ignore' });
	const [status, signal] = await once(child, 'exit');
	if (status !== 0) throw new Error(`${command} exited with ${signal ?? 'code ' + status}.`);
	trace(`${command} exited with code 0.`);
}
