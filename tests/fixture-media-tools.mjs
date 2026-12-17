import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import test from 'node:test';
import { findMediaTool, findMuxTools } from '../.github/scripts/fixture-media-tools.mjs';
import { fixtureEntries, removeFixture } from './fixture-files.mjs';

test('media fixture prerequisites are checked without starting any tools', (t) => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anidl-tools-'));
	t.after(() => removeFixture(root));
	const bin = path.join(root, 'second directory');
	fs.mkdirSync(bin);
	const searchPath = [root, bin].join(path.delimiter);
	const file = (dir, name) => path.join(dir, name + (process.platform === 'win32' ? '.exe' : ''));
	const install = (name) => fs.writeFileSync(file(bin, name), '#!/bin/sh\n: > "$0.started"\nexit 1\n', { mode: 0o755 });

	assert.deepEqual(findMuxTools(searchPath).missing, ['ffmpeg', 'ffprobe', 'mkvmerge']);
	fs.mkdirSync(file(root, 'ffmpeg'));
	assert.equal(findMediaTool('ffmpeg', searchPath), undefined);
	if (process.platform !== 'win32') {
		fs.writeFileSync(file(root, 'ffprobe'), '', { mode: 0o644 });
		assert.equal(findMediaTool('ffprobe', searchPath), undefined);
	}
	install('ffmpeg');
	install('ffprobe');
	assert.deepEqual(findMuxTools(searchPath).missing, ['mkvmerge']);
	install('mkvmerge');
	const { tools, missing } = findMuxTools(path.relative(process.cwd(), bin));
	assert.deepEqual(missing, []);
	assert.deepEqual(tools, { ffmpeg: file(bin, 'ffmpeg'), ffprobe: file(bin, 'ffprobe'), mkvmerge: file(bin, 'mkvmerge') });
	install('packager');
	assert.equal(findMediaTool('packager', searchPath), file(bin, 'packager'));
	assert.equal(findMediaTool('mp4decrypt', searchPath), undefined);
	assert.deepEqual(
		fixtureEntries(bin).filter((name) => name.endsWith('.started')),
		[]
	);
});
