import fs from 'node:fs';

const desktopFiles = ['.DS_Store', '.directory', 'desktop.ini', 'Desktop.ini', 'Thumbs.db', 'thumbs.db', 'ehthumbs.db', 'ehThumbs.db'];
const desktopNames = new Set(desktopFiles.map((file) => file.toLowerCase()));

export function isDesktopMetadata(name: string) {
	return desktopNames.has(name.toLowerCase()) || (name.startsWith('._') && name.length > 2);
}

// File managers can add metadata after staging, right up to the archive command.
export const archiveExclusions = [...desktopFiles, '._?*'].map((file) => '-xr!' + file);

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
