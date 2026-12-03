import 'dotenv/config';
import path from 'path';
import os from 'node:os';
import { args as cliOptions } from './module.args';

const requiredOptions = new Set(
	cliOptions
		.filter(({ name, type }) => type !== 'boolean' && !['CC', 'device', 'token'].includes(name))
		.flatMap(({ name, alias }) => [name, alias])
		.flatMap((name) => (name ? (name.length === 1 ? [`-${name}`] : [`--${name}`, `-${name}`]) : []))
);

export function parseConfigDirArgs(argv: string[]): { args: string[]; directory?: string; error?: string } {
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
		if (flag !== '--configdir' && flag !== '--config') {
			args.push(arg);
			requiredOperand = !requiredOperand && requiredOptions.has(arg) ? arg : undefined;
			continue;
		}
		if (requiredOperand) return { args, error: `Provide a value for ${requiredOperand} before ${flag}.` };
		if (directory !== undefined) return { args, error: 'Use --configdir or --config once per command.' };
		const value = arg === flag ? argv[++i] : arg.slice(flag.length + 1);
		if (!value?.trim() || (arg === flag && value.startsWith('-')) || value.includes('\0')) return { args, error: `Use ${flag} followed by a folder path.` };
		let missing: string | undefined;
		directory = value.replace(/\$\{([A-Za-z_]\w*)\}|\$(?:env:)?([A-Za-z_]\w*)|%([A-Za-z_]\w*)%/g, (reference, braced, shell, windows) => {
			const name = (braced ?? shell ?? windows) as string;
			const expanded = process.env[name];
			if (expanded === undefined) missing ??= name;
			return expanded ?? reference;
		});
		if (missing) return { args, error: `Environment variable ${missing} is not set for ${flag}.` };
		if (!directory.trim()) return { args, error: `Use ${flag} followed by a folder path.` };
		directory = directory.replace(/^~(?=$|[/\\])/, () => os.homedir());
	}
	return { args, directory };
}

export function userConfigDir(platform = process.platform, home = os.homedir(), appData = process.env.APPDATA): string {
	if (platform === 'win32') {
		const roaming = appData && path.win32.isAbsolute(appData) ? appData : path.win32.join(home, 'AppData', 'Roaming');
		return path.win32.join(roaming, 'AniDL');
	}
	return path.posix.join(home, '.AniDL');
}

const packaged = (process as NodeJS.Process & { pkg?: unknown }).pkg;
const applicationDir = packaged ? path.dirname(process.execPath) : path.join(__dirname, '/..');

export const workingDir = packaged ? applicationDir : process.env.contentDirectory || applicationDir;
export const defaultConfigDir = path.join(applicationDir, 'config-defaults');
const explicitConfigDir = process.env.isGUI === 'true' ? undefined : parseConfigDirArgs(process.argv.slice(2)).directory;
export const cfgDir = explicitConfigDir ? path.resolve(explicitConfigDir) : process.env.contentDirectory ? path.resolve(process.env.contentDirectory, 'config') : userConfigDir();
