import fs from 'node:fs';

const desktopNames = new Set(['.ds_store', '.directory', 'desktop.ini', 'thumbs.db', 'ehthumbs.db']);

export function isDesktopMetadata(name: string) {
	return desktopNames.has(name.toLowerCase()) || (name.startsWith('._') && name.length > 2);
}

// 7-Zip's case mode applies to every input. Keep Guide.md and guide.md distinct
// and expand only the metadata names in a list file, off the command line.
export function writeArchiveExclusions(listFile: string) {
	const patterns = ['._?*'];
	for (const name of desktopNames) {
		let variants = [''];
		for (const char of name) {
			const upper = char.toUpperCase();
			variants = variants.flatMap((prefix) => (char === upper ? [prefix + char] : [prefix + char, prefix + upper]));
		}
		patterns.push(...variants);
	}
	fs.writeFileSync(listFile, patterns.join('\n'));
	return ['-ssc', '-xr@' + listFile];
}

export function removeBuildOutput(target: string) {
	const options = { recursive: true, force: true, maxRetries: 2, retryDelay: 100 };
	try {
		fs.rmSync(target, options);
	} catch (error) {
		// Node 22 can retry rmdir without rescanning for newly created desktop files.
		if ((error as NodeJS.ErrnoException).code !== 'ENOTEMPTY') throw error;
		fs.rmSync(target, options);
	}
}
