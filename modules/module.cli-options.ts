import { args } from './module.args';

// Startup must recognize the same options as Commander without loading settings or logging.
export const flagName = (name: string) => (name.length === 1 ? '-' : '--') + name;
export const arrayFlags = new Set(args.filter(({ type }) => type === 'array').map(({ name }) => flagName(name)));

export function optionValueMode({ name, type }: Pick<(typeof args)[number], 'name' | 'type'>) {
	if (name === 'CC' || name === 'device' || name === 'token') return 'optional';
	return type === 'boolean' ? 'none' : 'required';
}

const legacyFlags = new Map<string, string>();
const requiredFlags = new Set<string>();
const shortBooleans = new Set(['v']);
for (const option of args) {
	const mode = optionValueMode(option);
	for (const spelling of [option.name, option.alias]) {
		if (!spelling) continue;
		// Only letters participate in the legacy rewrite. -search-type is -s with an attached value.
		if (/^[a-zA-Z]{2,}$/.test(spelling)) legacyFlags.set('-' + spelling, '--' + option.name);
		if (mode === 'required') requiredFlags.add(flagName(spelling));
		if (mode === 'none' && spelling.length === 1) shortBooleans.add(spelling);
	}
}

export const legacyCliFlag = (arg: string) => legacyFlags.get(arg);

// Inspect a normalized token. Only a short boolean can expose another option in the
// same token: -hv contains -v, -h-version exposes --version, and -qv consumes v.
export function inspectCliOption(arg: string) {
	let groupedVersion = false;
	let index = 1;
	if (arg[0] === '-') {
		while (index < arg.length - 1 && shortBooleans.has(arg[index])) {
			if (arg[index] === 'v') groupedVersion = true;
			index++;
		}
	}
	const flag = index === 1 ? arg : '-' + arg.slice(index);
	return { flag, groupedVersion, required: requiredFlags.has(flag) };
}
