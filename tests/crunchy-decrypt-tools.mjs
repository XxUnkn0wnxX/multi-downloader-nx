import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { findMediaTool } from '../.github/scripts/fixture-media-tools.mjs';
import { removeFixture } from './fixture-files.mjs';

function run(tool, ...args) {
	return execFileSync(tool, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 15000 });
}

test('Shaka Packager and Bento4 decrypt synthetic video and audio segments', async (t) => {
	const packager = findMediaTool('shaka-packager') ?? findMediaTool('packager');
	const ffmpegPath = findMediaTool('ffmpeg');
	if (!packager || !ffmpegPath) return t.skip('Generating the local CENC fixture requires FFmpeg and Shaka Packager on PATH');
	const mp4decrypt = findMediaTool('mp4decrypt');
	const dir = mkdtempSync(path.join(os.tmpdir(), 'anidl-cenc-'));
	t.after(() => removeFixture(dir));
	const source = path.join(dir, 'source.mp4');
	const ffmpeg = (...args) => run(ffmpegPath, '-hide_banner', '-loglevel', 'error', '-nostdin', ...args);
	ffmpeg(
		'-f',
		'lavfi',
		'-i',
		'testsrc2=size=64x48:rate=8',
		'-f',
		'lavfi',
		'-i',
		'sine=frequency=420:sample_rate=48000',
		'-t',
		'1',
		'-c:v',
		'libx264',
		'-threads',
		'1',
		'-pix_fmt',
		'yuv420p',
		'-c:a',
		'aac',
		'-b:a',
		'64k',
		source
	);
	for (const [track, kid, key] of [
		['video', '11'.repeat(16), '33'.repeat(16)],
		['audio', '22'.repeat(16), '44'.repeat(16)]
	]) {
		const clear = path.join(dir, track + '.reference.mp4');
		const encrypted = path.join(dir, track + '.enc.m4s');
		run(packager, `input=${source},stream=${track},output=${clear}`);
		run(
			packager,
			`input=${source},stream=${track},output=${encrypted},drm_label=TEST`,
			'--enable_raw_key_encryption',
			'--keys',
			`label=TEST:key_id=${kid}:key=${key}`,
			'--protection_scheme',
			'cenc'
		);
		const encryptedBytes = readFileSync(encrypted);
		assert(encryptedBytes.includes(Buffer.from('tenc')) && encryptedBytes.includes(Buffer.from(kid, 'hex')), 'the input declares the fixture encryption key ID');
		const hash = (file) => ffmpeg('-i', file, '-map', `0:${track[0]}:0`, '-threads', '1', '-f', 'hash', '-hash', 'sha256', '-').trim();
		const expected = hash(clear);
		assert.match(expected, /^SHA256=[a-f0-9]{64}$/);
		await t.test(`Shaka Packager ${track}`, () => {
			const output = path.join(dir, track + '.shaka.m4s');
			run(packager, `input=${encrypted},stream=${track},output=${output}`, '--enable_raw_key_decryption', '--keys', `label=KEY1:key_id=${kid}:key=${key}`);
			assert.equal(hash(output), expected);
		});
		await t.test(`Bento4 mp4decrypt ${track}`, { skip: !mp4decrypt && 'mp4decrypt is unavailable' }, () => {
			const output = path.join(dir, track + '.bento.m4s');
			run(mp4decrypt, '--key', `${kid}:${key}`, encrypted, output);
			assert.equal(hash(output), expected);
		});
	}
});
