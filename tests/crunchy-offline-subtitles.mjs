import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import vm from 'node:vm';
import output from 'node:console';
import { URL } from 'node:url';
import ts from 'typescript';

function compile(file, deps = {}) {
	const code = ts.transpileModule(fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'), {
		compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true }
	}).outputText;
	const module = { exports: {} };
	vm.runInNewContext(code, { module, exports: module.exports, require: (id) => deps[id] ?? {}, URL, console: output }, { filename: file });
	return module.exports;
}
const languages = compile('modules/module.langsData.ts');
const fonts = compile('modules/module.fontsData.ts');
const Crunchy = compile('crunchy.ts', { 'node:async_hooks': { AsyncLocalStorage }, './modules/module.langsData': languages }).default;
const handler = Object.create(Crunchy.prototype);
const subtitles = {
	signs: { language: 'en-US', format: 'ass', url: 'https://subtitle.example.test/signs.ass' },
	full: { language: 'ja-JP', format: 'ass', url: 'https://subtitle.example.test/full.ass' }
};
const captions = { cc: { language: 'en-US', format: 'vtt', url: 'https://subtitle.example.test/cc.vtt' } };
const response = { audioLocale: 'ja-JP', subtitles, captions, assetId: 'synthetic-asset' };
const meta = handler.playbackMetadata(response, 'en-US');
assert.equal(meta.audio_locale, 'en-US', 'offline signs follow the selected dub');
assert.equal(meta.subtitles, subtitles);
assert.equal(meta.closed_captions, captions);
const tracks = handler.subtitleTracks(meta, true);
assert.equal(tracks.length, 3);
const signs = tracks.find((item) => item.url.endsWith('/signs.ass'));
const full = tracks.find((item) => item.url.endsWith('/full.ass'));
const caption = tracks.find((item) => item.url.endsWith('/cc.vtt'));
assert(signs.isSigns && !signs.isCC && signs.locale.cr_locale === 'en-US');
assert(!full.isSigns && !full.isCC && full.locale.cr_locale === 'ja-JP');
assert(caption.isCC && !caption.isSigns && caption.locale.cr_locale === 'en-US');
assert.equal(handler.subtitleTracks(meta, false).length, 2, 'disabled captions are excluded');
const japanese = handler.playbackMetadata({ audioLocale: 'ja-JP', subtitles: { full: subtitles.full } }, 'ja-JP');
assert.equal(handler.subtitleTracks(japanese, true).length, 1, 'absent captions do not suppress subtitles');
assert(handler.subtitleTracks(japanese, true)[0].isSigns);
const captionOnly = handler.playbackMetadata({ audioLocale: 'en-US', captions });
assert.equal(handler.subtitleTracks(captionOnly, true).length, 1, 'absent subtitles do not suppress captions');
assert(handler.subtitleTracks(captionOnly, true)[0].isCC);
const unknownAudio = handler.playbackMetadata(response, 'unknown');
assert(handler.subtitleTracks(unknownAudio, true).every((item) => !item.isSigns));
const ass = '[V4+ Styles]\nStyle: Default,Arial,20\n[Events]\nDialogue: 0,0,0,Default,,0,0,0,,{\\fnDejaVu Sans}Example';
assert.deepEqual(Array.from(fonts.assFonts(ass)), ['Arial', 'DejaVu Sans']);
output.log('Crunchyroll offline subtitle metadata contracts passed');
