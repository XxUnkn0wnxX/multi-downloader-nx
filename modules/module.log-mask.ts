// An in-flight request can still log the previous token after a refresh.
const historyByLogin = new Map<string, string[][]>();
const replacements = new Map<string, string>();
let pattern: RegExp | undefined;

const formValue = (value: string) => new URLSearchParams([['', value]]).toString().slice(1);

export function registerLogCredentials(login: string, data: Record<string, unknown>, fields: readonly string[]) {
	const values = fields.map((field) => data[field]).filter((value): value is string => typeof value === 'string' && value.length > 0);
	if (!values.length) return;
	const previous = historyByLogin.get(login)?.[0] ?? [];
	if (values.length === previous.length && values.every((value, i) => value === previous[i])) return;
	historyByLogin.set(login, [values, previous]);

	replacements.clear();
	const alternatives = new Map<string, string>();
	for (const value of new Set([...historyByLogin.values()].flat(2))) {
		const suffix = value.length > 4 ? value.slice(-4) : '';
		const add = (text: string, visible: string) => {
			const literal = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
			alternatives.set(text, value.length <= 4 ? `(?<![A-Za-z0-9_])${literal}(?![A-Za-z0-9_])` : literal);
			replacements.set(text, `****${visible}`);
		};
		add(value, suffix);
		try {
			add(encodeURIComponent(value), encodeURIComponent(suffix));
			add(formValue(value), formValue(suffix));
		} catch {
			// An ill-formed Unicode value may have only its unencoded representation.
		}
	}
	const ordered = [...alternatives.keys()].sort((a, b) => b.length - a.length);
	pattern = new RegExp(ordered.map((key) => alternatives.get(key)).join('|'), 'g');
}

export function maskLogCredentials(message: string): string {
	return pattern ? message.replace(pattern, (match) => replacements.get(match)!) : message;
}
