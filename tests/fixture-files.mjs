import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

// Desktop file managers can add these files even after a fixture creates an empty directory.
function isDesktopMetadata(entry) {
	if (!entry.isFile()) return false;
	const { name } = entry;
	return name === '.DS_Store' || name === '.directory' || (name.startsWith('._') && name.length > 2) || /^(?:desktop\.ini|(?:eh)?thumbs\.db)$/i.test(name);
}

export function fixtureEntries(directory) {
	return fs
		.readdirSync(directory, { withFileTypes: true })
		.filter((entry) => !isDesktopMetadata(entry))
		.map((entry) => entry.name);
}

export function removeFixture(directory) {
	const options = { recursive: true, force: true, maxRetries: 3, retryDelay: 100 };
	try {
		fs.rmSync(directory, options);
	} catch (error) {
		// Node 22 retries rmdir without rescanning for files added during teardown.
		if (error.code !== 'ENOTEMPTY') throw error;
		fs.rmSync(directory, options);
	}
}

export function removeEmptyFixtureDirectory(directory) {
	// Lock simulations must still fail when an owner or any other file remains.
	try {
		fs.rmdirSync(directory);
	} catch (error) {
		if (error.code !== 'ENOTEMPTY') throw error;
		for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
			if (isDesktopMetadata(entry)) fs.rmSync(path.join(directory, entry.name), { force: true });
		}
		fs.rmdirSync(directory);
	}
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anidl-fixture-files-'));
	try {
		const lock = path.join(root, 'lock');
		fs.mkdirSync(lock);
		for (const file of ['.DS_Store', '._owner', '.keep', '.unexpected', 'owner']) fs.writeFileSync(path.join(lock, file), '');
		fs.mkdirSync(path.join(lock, '._directory'));
		assert.deepEqual(fixtureEntries(lock).sort(), ['._directory', '.keep', '.unexpected', 'owner']);
		assert.throws(() => removeEmptyFixtureDirectory(lock), { code: 'ENOTEMPTY' });
		assert.deepEqual(fixtureEntries(lock).sort(), ['._directory', '.keep', '.unexpected', 'owner']);
		const empty = path.join(root, 'empty');
		fs.mkdirSync(empty);
		for (const file of ['.DS_Store', '._entry', 'Desktop.INI', 'Thumbs.db', 'ehthumbs.db', '.directory']) fs.writeFileSync(path.join(empty, file), '');
		assert.deepEqual(fixtureEntries(empty), []);
		removeEmptyFixtureDirectory(empty);
		assert(!fs.existsSync(empty));

		const late = path.join(root, 'late');
		fs.mkdirSync(late);
		const remove = fs.rmSync;
		try {
			fs.rmSync = (target) => {
				fs.rmSync = remove;
				assert.equal(target, late);
				fs.writeFileSync(path.join(target, '.DS_Store'), '');
				throw Object.assign(new Error('Metadata appeared during teardown'), { code: 'ENOTEMPTY' });
			};
			removeFixture(late);
			assert(!fs.existsSync(late));
		} finally {
			fs.rmSync = remove;
		}
	} finally {
		removeFixture(root);
	}
	assert(!fs.existsSync(root));
}
