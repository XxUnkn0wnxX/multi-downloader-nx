// Helper functions
import readline from 'readline/promises';
import { Writable } from 'node:stream';
import { stdin as input, stdout as output } from 'process';
import childProcess from 'child_process';
import { console } from './log';

export default class Helper {
	static openBrowser(url: string, signal: AbortSignal) {
		void import('open')
			.then(({ default: open }) => {
				if (!signal.aborted) return open(url);
			})
			.catch(() => {});
	}

	static async question(q: string, signal?: AbortSignal) {
		const rl = readline.createInterface({ input, output });
		try {
			return signal ? await rl.question(q, { signal }) : await rl.question(q);
		} finally {
			rl.close();
		}
	}
	static async password(q: string, source = input, destination: NodeJS.WritableStream = output, signal?: AbortSignal): Promise<string | undefined> {
		if (signal?.aborted) return;
		// Readline handles editing in raw mode. Its redraws may contain the entire password.
		const silent = new Writable({ write: (_chunk, _encoding, done) => done() });
		const rl = readline.createInterface({ input: source, output: silent, terminal: !!source.isTTY, historySize: 0 });
		const controller = new AbortController();
		const cancel = () => controller.abort();
		let shown = 0;
		const mask = (_text: string, key?: { name?: string }) => {
			if (key?.name === 'return' || key?.name === 'enter' || controller.signal.aborted) return;
			const length = Array.from(rl.line).length;
			if (length > shown) destination.write('*'.repeat(length - shown));
			if (length < shown) destination.write('\b \b'.repeat(shown - length));
			shown = length;
		};
		rl.once('SIGINT', cancel);
		rl.once('close', cancel);
		signal?.addEventListener('abort', cancel, { once: true });
		if (source.isTTY) source.on('keypress', mask);
		try {
			const answer = rl.question('', { signal: controller.signal });
			destination.write(q);
			return await answer;
		} catch (error) {
			if (!controller.signal.aborted) throw error;
			return undefined;
		} finally {
			signal?.removeEventListener('abort', cancel);
			source.off('keypress', mask);
			rl.off('close', cancel);
			rl.close();
			silent.end();
			destination.write('\n');
		}
	}
	static formatTime(t: number) {
		const days = Math.floor(t / 86400);
		const hours = Math.floor((t % 86400) / 3600);
		const minutes = Math.floor(((t % 86400) % 3600) / 60);
		const seconds = +(t % 60).toFixed(0);
		const daysS = days > 0 ? `${days}d` : '';
		const hoursS = daysS || hours ? `${daysS}${daysS && hours < 10 ? '0' : ''}${hours}h` : '';
		const minutesS = minutes || hoursS ? `${hoursS}${hoursS && minutes < 10 ? '0' : ''}${minutes}m` : '';
		const secondsS = `${minutesS}${minutesS && seconds < 10 ? '0' : ''}${seconds}s`;
		return secondsS;
	}

	static cleanupFilename(n: string) {
		/* eslint-disable no-useless-escape, no-control-regex */
		// Smart Replacer
		const rep: Record<string, string> = {
			'/': '⧸',
			'\\': '⧹',
			':': '：',
			'*': '∗',
			'?': '？',
			'"': "'",
			'<': '‹',
			'>': '›'
		};
		n = n.replace(/[\/\\:\*\?"<>\|]/g, (ch) => rep[ch] || '_');

		// Old Replacer
		const controlRe = /[\x00-\x1f\x80-\x9f]/g;
		const reservedRe = /^\.+$/;
		const windowsReservedRe = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;
		const windowsTrailingRe = /[\. ]+$/;

		return n.replace(controlRe, '_').replace(reservedRe, '_').replace(windowsReservedRe, '_').replace(windowsTrailingRe, '_');
	}

	static exec(
		pname: string,
		fpath: string,
		pargs: string,
		spc = false
	):
		| {
				isOk: true;
		  }
		| {
				isOk: false;
				err: Error & { code: number };
		  } {
		pargs = pargs ? ' ' + pargs : '';
		console.info(`\n> "${pname}"${pargs}${spc ? '\n' : ''}`);
		try {
			if (process.platform === 'win32') {
				childProcess.execSync('& ' + fpath + pargs, { stdio: 'inherit', shell: 'powershell.exe', windowsHide: true });
			} else {
				childProcess.execSync(fpath + pargs, { stdio: 'inherit' });
			}
			return {
				isOk: true
			};
		} catch (er) {
			const err = er as Error & { status: number };
			return {
				isOk: false,
				err: {
					...err,
					code: err.status
				}
			};
		}
	}
}
