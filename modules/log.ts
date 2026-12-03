import fs from 'fs';
import path from 'path';
import { workingDir } from './module.working-dir';
import log4js from 'log4js';
import { cliServices } from './module.args';
import { leadingCliService } from './module.crunchy-cli-auth';
import { format } from 'node:util';
import { maskLogCredentials } from './module.log-mask';

const service = process.env.isGUI === 'true' ? undefined : leadingCliService(process.argv.slice(2));
const logFolder = path.join(workingDir, 'logs', service && cliServices.includes(service) ? service : '');
const latest = path.join(logFolder, 'latest.log');

const makeLogFolder = () => {
	if (!fs.existsSync(logFolder)) fs.mkdirSync(logFolder, { recursive: true, mode: 0o700 });
	if (fs.existsSync(latest)) {
		const stats = fs.statSync(latest);
		fs.renameSync(latest, path.join(logFolder, `${stats.mtimeMs}.log`));
	}
};

const makeLogger = () => {
	global.console.log =
		global.console.info =
		global.console.warn =
		global.console.error =
		global.console.debug =
			(...data: any[]) => {
				console.info(data.length >= 1 ? data.shift() : '', ...data);
			};
	makeLogFolder();
	log4js.configure({
		appenders: {
			console: {
				type: 'console',
				layout: {
					type: 'pattern',
					pattern: process.env.isGUI === 'true' ? '%[%x{info}%x{message}%]' : '%x{info}%x{message}',
					tokens: {
						message: (ev) => maskLogCredentials(format(...ev.data)),
						info: (ev) => {
							return ev.level.levelStr === 'INFO' ? '' : `[${ev.level.levelStr}] `;
						}
					}
				}
			},
			file: {
				type: 'file',
				filename: latest,
				layout: {
					type: 'pattern',
					pattern: '%x{info}%x{message}',
					tokens: {
						message: (ev) => maskLogCredentials(format(...ev.data)),
						info: (ev) => {
							return ev.level.levelStr === 'INFO' ? '' : `[${ev.level.levelStr}] `;
						}
					}
				}
			}
		},
		categories: {
			default: {
				appenders: ['console', 'file'],
				level: 'all'
			}
		}
	});
};

const getLogger = () => {
	if (!log4js.isConfigured()) makeLogger();
	return log4js.getLogger();
};

let outputClearHook: (() => void) | undefined;
export const setOutputClearHook = (hook: (() => void) | undefined) => {
	outputClearHook = hook;
};
export const console = getLogger();
for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
	const original = console[level].bind(console);
	console[level] = (...args: any[]) => {
		outputClearHook?.();
		original.apply(console, args as [any]);
	};
}
