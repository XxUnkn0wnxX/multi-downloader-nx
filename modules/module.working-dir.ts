import 'dotenv/config';
import path from 'path';
import os from 'node:os';
import { args as cliOptions } from './module.args';
import { seedReleaseUserData, seedUserData, userDataDir } from './module.user-config';
import { dataArchiveName } from './module.data-archive';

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
		.filter(({ name, type }) => type !== 'boolean' && !['CC', 'device', 'token'].includes(name))
		.flatMap(({ name, alias }) => [name, alias])
		.flatMap((name) => (name ? (name.length === 1 ? [`-${name}`] : [`--${name}`, `-${name}`]) : []))
);

export function parseDataDirArgs(argv: string[]): { args: string[]; directory?: string; error?: string } {
	const args: string[] = [];
	let directory: string | undefined;
	let requiredOperand: string | undefined;
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === '--') {
			args.push(...argv.slice(i));
			break;
		}
		const flag = arg.split('=', 1)[0];
		if (flag !== '--home') {
			args.push(arg);
			requiredOperand = !requiredOperand && requiredOptions.has(arg) ? arg : undefined;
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
export const workingDir = path.resolve(explicitDataDir || configuredHome?.directory || process.env.contentDirectory || userDataDir());
export const defaultConfigDir = path.join(applicationDir, 'config-defaults');
export const cfgDir = path.join(workingDir, 'config');

let ready = false;
export function ensureDataRoot(): void {
	if (ready) return;
	try {
		if (configuredHome?.error) throw new Error(configuredHome.error);
		if (packaged) seedReleaseUserData(workingDir, path.join(applicationDir, dataArchiveName));
		else seedUserData(workingDir, defaultConfigDir);
		ready = true;
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		global.console.error(`Could not prepare the AniDL data folder at ${workingDir}. ${reason}`);
		throw error;
	}
}
