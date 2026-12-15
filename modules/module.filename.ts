import path from 'path';
import { AvailableFilenameVars } from './module.args';
import { console } from './log';
import Helper from './module.helper';

export type Variable<T extends string = AvailableFilenameVars> = (
	| {
			type: 'number';
			replaceWith: number;
	  }
	| {
			type: 'string';
			replaceWith: string;
	  }
) & {
	name: T;
	sanitize?: boolean;
};

const parseFileName = (input: string, variables: Variable[], numbers: number, override: string[]): string[] => render(input, parseOverride(variables, override), numbers);

type EpisodeName = { id: string | number; dryRun?: boolean; ccTag?: string };

export const episodeFileName = (input: string, variables: Variable[], numbers: number, override: string[], { id, dryRun, ccTag }: EpisodeName) => {
	const values = parseOverride(variables, override);
	const base = render(input, values, numbers).join(path.sep);
	// Cover the longest language, track, saved checkpoint or subtitle suffix, including custom CC labels.
	const budget = 255 - 48 - Math.max(0, Buffer.byteLength(ccTag ?? '') - 2);
	const fits = (name: string) => Buffer.byteLength(name) <= budget;
	const leaf = path.basename(base);
	if (fits(leaf)) {
		// Preserve legacy checkpoint paths. A trailing dot or space is only cleaned when it ends the complete name.
		return { base, media: base, track: (language: string) => render(input + '.' + language, values, numbers).join(path.sep) };
	}

	// Only edit the last template component. Never remove matching text from metadata or a parent directory.
	const template = path.basename(input);
	const withoutTitle = template
		.replace(/\[\${title}\]|\(\${title}\)/g, '${title}')
		.replace(/^\${title}[\s._–—-]*/, '')
		.replace(/[\s._–—-]*\${title}/g, '');
	const service = variables.find((item) => item.name === 'service')?.replaceWith;
	const episodeID = Helper.cleanupFilename(String(id));
	const directory = base.slice(0, -leaf.length);
	const retains = (key: string) => input.includes('${' + key + '}') && String(values.find((item) => item.name === key)?.replaceWith ?? '').trim().length > 0;
	const identified = retains('episode') && (retains('showTitle') || retains('seriesTitle'));
	let name = withoutTitle !== template && identified ? render(withoutTitle, values, numbers)[0] : '';
	// Direct transfers and their .resume files need distinct names even when two titles collapse to the same display name.
	let media = `${name}.${service}-${episodeID}`;
	if (!name || !fits(media)) {
		const height = values.find((item) => item.name === 'height')?.replaceWith;
		const quality = height ? ` [${template.includes('WEB-DL') ? 'WEB-DL ' : ''}${height}p]` : '';
		name = media = `[${service}] ${episodeID}${quality}`;
	}
	if (!fits(name)) throw new Error('The episode ID and filename suffixes exceed the filesystem limit. Check the CC tag.');
	console.warn(`${dryRun ? '[Dry-Run] ' : ''}Filename too long. Using "${name}".`);
	media = directory + media;
	return { base: directory + name, media, track: (language: string, locale?: string) => media + '.' + language + (locale ? '.' + locale : '') };
};

const render = (input: string, values: Variable<string>[], numbers: number): string[] => {
	const varRegex = /\${[A-Za-z1-9]+}/g;
	const vars = input.match(varRegex);
	if (!vars) return [input];
	for (let i = 0; i < vars.length; i++) {
		const type = vars[i];
		const varName = type.slice(2, -1);
		let use = values.find((a) => a.name === varName);
		if (use === undefined && type === '${height}') {
			use = { type: 'number', replaceWith: 0 } as Variable<string>;
		}
		if (use === undefined) {
			console.info(`[ERROR] Found variable '${type}' in fileName but no values was internally found!`);
			continue;
		}

		if (use.type === 'number') {
			const len = use.replaceWith.toFixed(0).length;
			const replaceStr = len < numbers ? '0'.repeat(numbers - len) + use.replaceWith : use.replaceWith + '';
			input = input.replace(type, replaceStr);
		} else {
			input = input.replace(type, use.sanitize ? Helper.cleanupFilename(use.replaceWith) : use.replaceWith);
		}
	}
	return input.split(path.sep).map((a) => Helper.cleanupFilename(a));
};

const parseOverride = (variables: Variable[], override: string[]): Variable<string>[] => {
	const vars: Variable<string>[] = variables.map((variable) => ({ ...variable }));
	override.forEach((item) => {
		const index = item.indexOf('=');
		if (index === -1) return logError(item, 'invalid');
		const parts = [item.slice(0, index), item.slice(index + 1)];
		if (!(parts[1].startsWith("'") && parts[1].endsWith("'") && parts[1].length >= 2)) return logError(item, 'invalid');
		parts[1] = parts[1].slice(1, -1);
		const already = vars.findIndex((a) => a.name === parts[0]);
		if (already > -1) {
			if (vars[already].type === 'number') {
				if (isNaN(parseFloat(parts[1]))) return logError(item, 'wrongType');
				vars[already].replaceWith = parseFloat(parts[1]);
			} else {
				vars[already].replaceWith = parts[1];
			}
		} else {
			const isNumber = !isNaN(parseFloat(parts[1]));
			vars.push({
				name: parts[0],
				replaceWith: isNumber ? parseFloat(parts[1]) : parts[1],
				type: isNumber ? 'number' : 'string'
			} as Variable<string>);
		}
	});

	return vars;
};

const logError = (override: string, reason: 'invalid' | 'wrongType') => {
	switch (reason) {
		case 'wrongType':
			console.error(`[ERROR] Invalid type on \`${override}\`. Expected number but found string. It has been ignored`);
			break;
		case 'invalid':
		default:
			console.error(`[ERROR] Invalid override \`${override}\`. It has been ignored`);
	}
};

export default parseFileName;
