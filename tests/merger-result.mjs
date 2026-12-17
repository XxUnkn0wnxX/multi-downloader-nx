import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import consoleOutput from 'node:console';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { findMuxTools } from '../.github/scripts/fixture-media-tools.mjs';
import { removeFixture } from './fixture-files.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'anidl-merger-result-'));
const require = createRequire(import.meta.url);
const language = { code: 'eng', name: 'English', language: 'English' };
let exec;
const fakeConsole = Object.fromEntries(['info', 'warn', 'error', 'debug'].map((method) => [method, () => {}]));
const helper = { default: { exec: (...args) => exec(...args) }, __esModule: true };
const deps = {
	'iso-639': {},
	'./module.fontsData': { fontFamilies: {}, fontMime: () => '' },
	'./module.langsData': {},
	'./module.args': {},
	'./log': { console: fakeConsole },
	'./module.helper': helper,
	'./module.ffmpegChapter': { convertChaptersToFFmpegFormat: () => '' },
	'mediainfo.js': { mediaInfoFactory: async () => ({}) }
};
const source = fs.readFileSync(path.join(root, 'modules/module.merger.ts'), 'utf8');
const code = ts.transpileModule(source, {
	compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true }
}).outputText;
const module = { exports: {} };
// MediaInfo checks read callbacks with instanceof Promise, so keep them in its realm.
vm.compileFunction(code, ['module', 'exports', 'require'], { filename: 'module.merger.ts' })(module, module.exports, (id) => deps[id] ?? require(id));
const Merger = module.exports.default;

function makeMerger(output) {
	return new Merger({
		videoAndAudio: [],
		onlyVid: [],
		onlyAudio: [],
		subtitles: [],
		chapters: [],
		ccTag: '',
		output,
		options: { ffmpeg: [], mkvmerge: [] },
		defaults: { audio: language, sub: language }
	});
}

let output = path.join(tmp, 'success.mkv');
exec = () => {
	fs.writeFileSync(output, 'valid mux output');
	return { isOk: true, out: '', err: { code: 0 } };
};
assert.equal(await makeMerger(output).merge('ffmpeg', '/fake/ffmpeg'), true, 'exit zero with nonempty output succeeds');

output = path.join(tmp, 'warning.mkv');
exec = () => {
	fs.writeFileSync(output, 'valid mux output');
	return { isOk: false, out: '', err: { code: 1 } };
};
assert.equal(await makeMerger(output).merge('mkvmerge', '/fake/mkvmerge'), true, 'mkvmerge warning exit succeeds when output exists');

output = path.join(tmp, 'fatal-partial.mkv');
exec = () => {
	fs.writeFileSync(output, 'partial');
	return { isOk: false, out: '', err: { code: 2 } };
};
assert.equal(await makeMerger(output).merge('ffmpeg', '/fake/ffmpeg'), false, 'fatal exit fails even when a partial output exists');

output = path.join(tmp, 'missing.mkv');
exec = () => ({ isOk: false, out: '', err: { code: 1 } });
assert.equal(await makeMerger(output).merge('mkvmerge', '/fake/mkvmerge'), false, 'warning exit without output fails');

output = path.join(tmp, 'empty.mkv');
exec = () => {
	fs.writeFileSync(output, '');
	return { isOk: true, out: '', err: { code: 0 } };
};
assert.equal(await makeMerger(output).merge('ffmpeg', '/fake/ffmpeg'), false, 'empty output fails');

output = path.join(tmp, 'throw.mkv');
exec = () => {
	throw new Error('interrupted');
};
assert.equal(await makeMerger(output).merge('ffmpeg', '/fake/ffmpeg'), false, 'helper interruption fails');

output = path.join(tmp, 'stale.mkv');
fs.writeFileSync(output, 'existing output');
const staleMtime = new Date('2020-01-01T00:00:00.000Z');
fs.utimesSync(output, staleMtime, staleMtime);
const originalStat = fs.statSync(output);
exec = () => ({ isOk: false, out: '', err: { code: 1 } });
assert.equal(await makeMerger(output).merge('mkvmerge', '/fake/mkvmerge'), false, 'unchanged stale output does not count as a mux result');
assert.deepEqual(fs.statSync(output).size, originalStat.size, 'mux failure preserves existing output');

// Crunchyroll output maps retain the selected video while reordering only output tracks.
const en = { code: 'eng', name: 'English', locale: 'en', cr_locale: 'en-US' };
const enIndia = { code: 'eng', name: 'English (India)', locale: 'en-IN', cr_locale: 'en-IN' };
const ja = { code: 'jpn', name: 'Japanese', locale: 'ja', cr_locale: 'ja-JP' };
const fr = { code: 'fra', name: 'French', language: 'Français', locale: 'fr', cr_locale: 'fr-FR' };
const hi = { code: 'hin', name: 'Hindi', language: 'हिन्दी', locale: 'hi', cr_locale: 'hi-IN' };
const vi = (name, lang, delay) => ({ path: `/fake/${name}`, lang, delay });
const sub = (name, language, flags = {}) => ({ file: `/fake/${name}`, language, ...flags });
const layout = {
	videoAndAudio: [],
	onlyVid: [vi('video', en)],
	onlyAudio: [vi('ja-audio', ja), vi('en-audio', en), { ...vi('india-audio', en), orderLang: enIndia }],
	subtitles: [
		sub('en-cc', en, { closedCaption: true, signs: true }),
		sub('ja-full', ja),
		sub('en-full', en),
		sub('ja-signs', ja, { signs: true }),
		sub('en-signs', en, { signs: true }),
		sub('fr-full', fr)
	],
	chapters: [],
	fonts: [],
	ccTag: 'CC',
	output: '/fake/result.mkv',
	options: { ffmpeg: [], mkvmerge: [] },
	defaults: { audio: fr, sub: fr },
	trackOrder: { languages: [enIndia, en, ja], allDubs: false, noaudio: false }
};
const orderMerger = new Merger(layout);
const mkv = orderMerger.MkvMerge();
assert(mkv.includes('--track-order 0:0,3:0,2:0,1:0,8:0,6:0,4:0,7:0,5:0,9:0'), mkv);
assert(mkv.includes('--default-track-flag 0:1'));
assert.equal((mkv.match(/--forced-display-flag 0:1/g) ?? []).length, 2, 'only the two signs are forced, including malformed CC/signs');
assert(mkv.includes('English CC') && !mkv.includes('English CC Signs'));
const ff = orderMerger.FFmpeg();
assert.deepEqual(
	[...ff.matchAll(/-map (\d+):([vas]):0/g)].map((match) => `${match[1]}:${match[2]}`),
	['0:v', '3:a', '2:a', '1:a', '8:s', '6:s', '4:s', '7:s', '5:s', '9:s']
);
assert.equal((ff.match(/\+default\+forced/g) ?? []).length, 2);
assert.equal((ff.match(/\+default-forced/g) ?? []).length, 8);
assert(ff.includes('-metadata:s:a:0 title="English (India)"'));
assert(ff.includes('-disposition:s:2 +default-forced'), 'CC marked signs cannot be forced');
const combined = new Merger({
	...layout,
	onlyVid: [],
	onlyAudio: [],
	subtitles: [],
	videoAndAudio: [vi('short-ja', ja), vi('long-en', en, 1.25)],
	trackOrder: { languages: [en, ja], allDubs: false, noaudio: false }
});
assert(combined.MkvMerge().includes('--track-order 0:0,1:1,0:1'), 'retained shortest video stays first while requested English audio is first');
assert(combined.MkvMerge().includes('--sync 1:-1250'), 'combined audio offset remains on its original input');
const combinedFF = combined.FFmpeg();
assert.deepEqual(
	[...combinedFF.matchAll(/-map (\d+):([va]):0/g)].map((match) => `${match[1]}:${match[2]}`),
	['0:v', '1:a', '0:a']
);
assert(combinedFF.includes('-itsoffset -1250ms -i "/fake/long-en"'));
const noAudio = new Merger({
	...layout,
	onlyVid: [],
	onlyAudio: [],
	subtitles: [],
	videoAndAudio: [vi('combined', en)],
	trackOrder: { languages: [en], allDubs: false, noaudio: true }
});
assert(noAudio.MkvMerge().includes('--no-audio') && noAudio.MkvMerge().includes('--track-order 0:0'));
assert(!/-map \d+:a:0/.test(noAudio.FFmpeg()));
// A locked, later main input is authoritative before as well as after timing analysis.
const timingLanguages = [en, ja, fr, hi, { code: 'spa', name: 'Spanish' }];
const timingInputs = timingLanguages.map((lang, i) => {
	const file = path.join(tmp, `duration-${i}`);
	fs.writeFileSync(file, Uint8Array.of(i));
	return { path: file, lang, isPrimary: lang === fr, sourceIndex: i };
});
const durations = [1199.5, 1200, 1200.75, 1200, 1200.0024];
deps['mediainfo.js'].mediaInfoFactory = async () => ({
	async analyzeData(size, read) {
		const [index] = await read(size(), 0);
		return { media: { track: [{ '@type': 'Video', Duration: durations[index] }] } };
	}
});
function timingLayout(inputs) {
	return {
		...layout,
		onlyVid: [],
		onlyAudio: [],
		videoAndAudio: inputs,
		lockedVideo: inputs[1],
		trackOrder: { languages: timingLanguages, allDubs: false, noaudio: false },
		subtitles: [
			sub('English CC', en, { closedCaption: true }),
			sub('English Full', en),
			sub('English Signs', en, { signs: true }),
			sub('French Full', fr),
			sub('French Signs', fr, { signs: true }),
			sub('French CC', fr, { closedCaption: true }),
			sub('Japanese CC', ja, { closedCaption: true })
		]
	};
}
for (const syncTiming of [false, true]) {
	const options = timingLayout(timingInputs.map((input) => ({ ...input })));
	const merger = new Merger(options);
	if (syncTiming) await merger.createDelays();
	const ff = merger.FFmpeg(),
		mkv = merger.MkvMerge();
	assert.deepEqual(
		[...ff.matchAll(/-map (\d+):v:0/g)].map((match) => match[1]),
		['1']
	);
	assert.match(mkv, /--track-order 1:0,0:1,1:1,2:1,3:1,4:1,/);
	assert.deepEqual(
		options.videoAndAudio.map((item) => item.sourceIndex),
		[0, 1, 2, 3, 4]
	);
	const expected = syncTiming ? [500, -750, -3, 500, -750, -750, -750] : [];
	assert.deepEqual(
		[...ff.matchAll(/-itsoffset (\S+)ms/g)].map((match) => Number(match[1])),
		expected
	);
	assert.deepEqual(
		[...mkv.matchAll(/--sync \d+:(\S+)/g)].map((match) => Number(match[1])),
		expected
	);
	assert.deepEqual(
		options.subtitles.map((item) => item.delay ?? 0),
		syncTiming ? [-0.5, 0, 0, 0.75, 0.75, 0.75, 0] : Array(7).fill(0)
	);
	assert.equal((ff.match(/-i "/g) ?? []).length, 12, 'each mux input is used exactly once');
}
for (const keepAllVideos of [false, true]) {
	const opts = timingLayout([timingInputs[2], timingInputs[1], timingInputs[0]].map((item) => ({ ...item })));
	delete opts.lockedVideo;
	opts.keepAllVideos = keepAllVideos;
	const merger = new Merger(opts);
	await merger.createDelays();
	assert.deepEqual(
		opts.videoAndAudio.map((item) => item.sourceIndex),
		[0, 1, 2],
		'unlocked duration sorting remains shortest-first'
	);
	assert.deepEqual(
		opts.videoAndAudio.map((item) => item.delay ?? 0),
		[0, 0.5, 1.25]
	);
	assert.equal((merger.FFmpeg().match(/-map \d+:v:0/g) ?? []).length, keepAllVideos ? 3 : 1);
	assert(merger.MkvMerge().includes(keepAllVideos ? '--track-order 0:0,1:0,2:0,' : '--track-order 0:0,0:1,'));
}
// Mixed DASH/HLS descriptors retain the original source-first video even though inputs use different arrays.
for (const splitFirst of [true, false]) {
	const split = { ...vi('mixed-split', en), sourceIndex: splitFirst ? 0 : 1 };
	const joined = { ...vi('mixed-combined', ja), sourceIndex: splitFirst ? 1 : 0 };
	const mixed = new Merger({
		...layout,
		onlyVid: [split],
		videoAndAudio: [joined],
		onlyAudio: [vi('mixed-audio', en)],
		subtitles: [],
		trackOrder: { languages: [en, ja], allDubs: false, noaudio: false }
	});
	const mkvMixed = mixed.MkvMerge();
	assert(mkvMixed.includes(splitFirst ? '--track-order 0:0,2:0,1:1' : '--track-order 0:0,1:0,0:1'), mkvMixed);
	const ffMixed = mixed.FFmpeg();
	const mappedVideo = [...ffMixed.matchAll(/-map (\d+):v:0/g)].map((match) => match[1]);
	assert.deepEqual(mappedVideo, [splitFirst ? '1' : '0']);
	const allMixed = new Merger({
		...layout,
		onlyVid: [split],
		videoAndAudio: [joined],
		onlyAudio: [vi('mixed-audio', en)],
		subtitles: [],
		keepAllVideos: true,
		trackOrder: { languages: [en, ja], allDubs: false, noaudio: false }
	});
	const outputVideos = [...allMixed.FFmpeg().matchAll(/-map (\d+):v:0/g)].map((match) => match[1]);
	assert.deepEqual(outputVideos, splitFirst ? ['1', '0'] : ['0', '1']);
	assert(allMixed.MkvMerge().includes(splitFirst ? '--track-order 0:0,1:0,2:0,1:1' : '--track-order 1:0,0:0,2:0,1:1'), 'mixed MKV keeps videos in original source order');
}
const splitVideo = new Merger({
	...layout,
	onlyVid: [vi('one', en), vi('two', ja)],
	onlyAudio: [],
	videoAndAudio: [],
	subtitles: [],
	keepAllVideos: true,
	trackOrder: { languages: [], allDubs: false, noaudio: true }
});
assert(splitVideo.MkvMerge().includes('--track-order 0:0,1:0'));
assert.deepEqual(
	[...splitVideo.FFmpeg().matchAll(/-map (\d+):v:0/g)].map((match) => match[1]),
	['0', '1']
);
const allDubs = new Merger({
	...layout,
	onlyAudio: [vi('hindi', hi), vi('french', fr), vi('japanese', ja), vi('english', en)],
	subtitles: [],
	trackOrder: { languages: [], allDubs: true, noaudio: false }
});
assert(allDubs.MkvMerge().includes('--track-order 0:0,4:0,3:0,2:0,1:0'), 'allDubs sorts by English names rather than native labels');
const extraLocales = new Merger({
	...layout,
	onlyAudio: [vi('en', en)],
	subtitles: [sub('extra-hi', hi), sub('extra-fr', fr), sub('extra-ja', ja), sub('extra-en', en)],
	trackOrder: { languages: [en], allDubs: false, noaudio: false }
});
assert(extraLocales.MkvMerge().includes('--track-order 0:0,1:0,5:0,4:0,3:0,2:0'), 'subtitle-only languages follow audio then English-name ordering');
const regionOrder = new Merger({
	...layout,
	onlyAudio: [vi('usa', en), { ...vi('india', en), orderLang: { ...enIndia, name: 'English' } }],
	subtitles: [],
	trackOrder: { languages: [], allDubs: true, noaudio: false }
});
assert(regionOrder.MkvMerge().includes('--track-order 0:0,2:0,1:0'), 'same-name regional ties use normalized locale');
const legacyOptions = { ...layout, trackOrder: undefined, onlyVid: [vi('legacy-video', en)], onlyAudio: [vi('legacy-audio', en)], subtitles: [] };
const legacy = new Merger(legacyOptions);
assert(!legacy.MkvMerge().includes('--track-order') && !legacy.MkvMerge().includes('--forced-display-flag'));
assert(!legacy.FFmpeg().includes('-disposition:'), 'other providers retain their existing mux policy');
const sidecars = new Merger({ ...layout, skipSubMux: true });
assert(!sidecars.FFmpeg().includes('/fake/en-signs'));
assert(!sidecars.MkvMerge().includes('/fake/en-signs'));

// Distinct packet hashes catch a wrong video or a relabelled dub, even when the track order looks right.
async function verifyMuxedTiming(tools) {
	const run = (bin, ...args) => execFileSync(tools[bin], args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 15000 });
	const inspect = (file) => {
		const { streams, packets } = JSON.parse(run('ffprobe', '-v', 'error', '-show_streams', '-show_packets', '-show_data_hash', 'sha256', '-of', 'json', file));
		return streams.map(({ index, codec_type, tags, disposition }) => {
			const content = packets.filter((packet) => packet.stream_index === index).map((packet) => ({ hash: packet.data_hash, ms: Math.round(Number(packet.pts_time) * 1000) }));
			assert(content.length && content.every((packet) => packet.hash && Number.isFinite(packet.ms)), file);
			return { type: codec_type, content, ms: content[0].ms, title: tags?.title, lang: tags?.language, forced: disposition.forced, default: disposition.default };
		});
	};
	const sources = [en, ja, fr].map((lang, i) => {
		const file = path.join(tmp, lang.code + '.mp4');
		// Offset the AAC encoder's 1,024-sample lead-in so all inputs start at zero.
		run(
			'ffmpeg',
			'-nostdin',
			'-v',
			'error',
			'-f',
			'lavfi',
			'-i',
			'color=c=' + ['red', 'green', 'blue'][i] + ':size=32x32:rate=4:d=' + [2.5, 3, 3.75][i],
			'-itsoffset',
			'0.064',
			'-f',
			'lavfi',
			'-i',
			'sine=frequency=' + [300, 550, 820][i] + ':sample_rate=16000:duration=2',
			'-c:v',
			'libx264',
			'-preset',
			'ultrafast',
			'-threads',
			'1',
			'-c:a',
			'aac',
			'-b:a',
			'32k',
			file
		);
		return { path: file, lang, isPrimary: lang === fr, sourceIndex: i };
	});
	const originals = sources.map((source) => inspect(source.path));
	for (const index of [0, 1]) assert.equal(new Set(originals.map((tracks) => tracks[index].content[0].hash)).size, 3);
	const subtitles = timingLayout(sources).subtitles;
	for (const [i, item] of subtitles.entries()) {
		item.file = path.join(tmp, 'cue-' + i + '.srt');
		fs.writeFileSync(item.file, '1\n00:00:01,100 --> 00:00:01,350\ncue ' + i + '\n\n');
	}
	deps['mediainfo.js'].mediaInfoFactory = require('mediainfo.js').mediaInfoFactory;
	exec = (tool, _bin, command) => {
		const args = command.match(/(?:[^\s"]+|"[^"]*")+/g).map((arg) => arg.replaceAll('"', ''));
		const result = spawnSync(tools[tool], args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 15000 });
		assert.ifError(result.error);
		assert(result.status === 0 || (tool === 'mkvmerge' && result.status === 1), result.stdout + result.stderr);
		return { isOk: result.status === 0, err: { code: result.status } };
	};
	for (const syncTiming of [false, true]) {
		const options = { ...timingLayout(sources), subtitles };
		const merger = new Merger(options);
		if (syncTiming) {
			await merger.createDelays();
			assert.deepEqual(
				sources.map((source) => source.duration),
				[2.5, 3, 3.75]
			);
		}
		for (const tool of ['ffmpeg', 'mkvmerge']) {
			const label = tool + ' sync=' + syncTiming;
			options.output = path.join(tmp, tool + '-' + syncTiming + '.mkv');
			assert.equal(await merger.merge(tool, tool), true, label);
			const tracks = inspect(options.output);
			assert.deepEqual(
				tracks.map((track) => track.type),
				['video', 'audio', 'audio', 'audio', ...Array(7).fill('subtitle')],
				label
			);
			const relativePackets = (track) => track.content.map(({ hash, ms }) => ({ hash, ms: ms - tracks[0].ms }));
			assert.deepEqual(relativePackets(tracks[0]), originals[1][0].content, label);
			assert.deepEqual(
				tracks.slice(1, 4).map((track) => track.lang),
				['eng', 'jpn', tool === 'mkvmerge' ? 'fre' : 'fra'],
				label
			);
			assert(
				tracks.every((track) => track.default === 1),
				label
			);
			assert.deepEqual(
				tracks.map((track) => track.forced),
				[0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0],
				label
			);
			const times = tracks.map((track) => track.ms - tracks[0].ms);
			const shift = syncTiming ? [500, 0, -750] : [0, 0, 0];
			for (const [i, pair] of originals.entries()) {
				// MKVmerge discards packets before zero. FFmpeg moves the timeline as a whole.
				const expected = pair[1].content.map(({ hash, ms }) => ({ hash, ms: ms - pair[0].ms + shift[i] })).filter((packet) => tool !== 'mkvmerge' || packet.ms >= 0);
				assert(expected.length > 0);
				assert.deepEqual(relativePackets(tracks[1 + i]), expected, label + ' ' + sources[i].lang.code);
			}
			assert.deepEqual(
				times.slice(4),
				[0, 0, shift[0], 0, shift[2], shift[2], shift[2]].map((delta) => 1100 + delta),
				label
			);
		}
	}
	consoleOutput.log('Verified selected video, dub packets, signed timing and subtitle cues with FFmpeg and MKVmerge');

	// Reuse the same samples as standalone DASH-style files. No combined-video
	// duration adjustment applies here, even when --syncTiming is requested.
	const videoFile = path.join(tmp, 'picture.mp4');
	const audioFiles = [en, ja].map((lang) => ({ lang, path: path.join(tmp, lang.code + '.m4a') }));
	run(
		'ffmpeg',
		'-nostdin',
		'-v',
		'error',
		'-i',
		sources[0].path,
		'-i',
		sources[1].path,
		'-map',
		'1:v:0',
		'-c',
		'copy',
		videoFile,
		'-map',
		'0:a:0',
		'-c',
		'copy',
		audioFiles[0].path,
		'-map',
		'1:a:0',
		'-c',
		'copy',
		audioFiles[1].path
	);
	for (const tool of ['ffmpeg', 'mkvmerge']) {
		// An explicit multi-video, video-only mux stays outside the lock.
		const retained = path.join(tmp, tool + '-all-videos.mkv');
		const allVideos = new Merger({
			...layout,
			onlyVid: [],
			onlyAudio: [],
			videoAndAudio: sources.map(({ path, lang }) => ({ path, lang })),
			subtitles: [],
			keepAllVideos: true,
			trackOrder: { languages: [en, ja, fr], allDubs: true, noaudio: true },
			output: retained
		});
		assert.equal(await allVideos.merge(tool, tool), true, tool);
		assert.deepEqual(
			inspect(retained).map((track) => [track.type, track.content]),
			originals.map(([video]) => ['video', video.content]),
			tool
		);
		for (const skipSubMux of [false, true]) {
			const label = tool + '-split-' + skipSubMux;
			const clone = (file) => {
				const copy = path.join(tmp, label + '-' + path.basename(file));
				fs.copyFileSync(file, copy);
				return copy;
			};
			const video = { path: clone(videoFile), lang: ja };
			const audio = audioFiles.map((item) => ({ ...item, path: clone(item.path) }));
			const cues = subtitles.slice(0, 3).map(({ file, language, signs, closedCaption }) => ({ file: clone(file), language, signs, closedCaption }));
			const output = path.join(tmp, label + '.mkv');
			const merger = new Merger({
				...layout,
				onlyVid: [video],
				onlyAudio: audio,
				lockedVideo: video,
				subtitles: cues,
				trackOrder: { languages: [ja, en], allDubs: false, noaudio: false },
				skipSubMux,
				ccTag: 'SDH',
				output
			});
			await merger.createDelays();
			assert.doesNotMatch(merger.FFmpeg(), /-itsoffset/);
			assert.doesNotMatch(merger.MkvMerge(), /--sync /);
			assert.equal(await merger.merge(tool, tool), true, label);
			const tracks = inspect(output);
			assert.deepEqual(
				tracks.slice(0, 3).map(({ type, content }) => [type, content]),
				[originals[1][0], originals[1][1], originals[0][1]].map(({ type, content }) => [type, content]),
				label
			);
			assert.deepEqual(
				tracks.slice(1, 3).map(({ lang }) => lang),
				['jpn', 'eng'],
				label
			);
			assert.deepEqual(
				tracks.slice(3).map((track) => [track.title, track.default, track.forced, track.ms]),
				skipSubMux
					? []
					: [
							['English Signs', 1, 1, 1100],
							['English', 1, 0, 1100],
							['English SDH', 1, 0, 1100]
						],
				label
			);
			merger.cleanUp();
			assert(fs.existsSync(output));
			for (const input of [video, ...audio]) assert(!fs.existsSync(input.path), label);
			for (const cue of cues) assert.equal(fs.existsSync(cue.file), skipSubMux, label);
		}
	}
	consoleOutput.log('Verified separate tracks, subtitle roles and sidecar cleanup with FFmpeg and MKVmerge');
}

try {
	const { tools, missing } = findMuxTools();
	if (missing.length) consoleOutput.log('# SKIP actual mux verification requires ' + missing.join(', '));
	else await verifyMuxedTiming(tools);
} finally {
	removeFixture(tmp);
}
consoleOutput.log('Mux result handling tests passed');
