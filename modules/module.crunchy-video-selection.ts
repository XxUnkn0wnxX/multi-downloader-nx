import { console } from './log';
import { DiscoveryClock, DiscoveryScheduler } from './module.crunchy-discovery-scheduler';
import { PlaybackRecoveryBudget, PlaybackRefusal } from './module.crunchy-playback-recovery';
import { FetchParams, Req } from './module.fetch';
import { legacyManifestCandidates, type LegacyPlaybackManifest, type selectHlsAudio } from './module.crunchy-manifests';
import {
	bestTimingMatch,
	CatalogVideo,
	describeTimingMismatch,
	inspectVideoManifest,
	rankVideoCandidates,
	scoreVideoTiming,
	timingCompatible,
	VideoFamily,
	VideoSource,
	VideoTimingScore,
	VIDEO_SELECTION_DEFAULTS
} from './module.crunchy-video-catalog';

async function requestWithTimeout<T>(
	operation: (signal: AbortSignal) => Promise<T>,
	timeoutMs: number,
	onLate?: (value: T) => Promise<void>,
	outerSignal?: AbortSignal
): Promise<T> {
	if (outerSignal?.aborted) throw new Error('discovery cancelled');
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	let timedOut = false;
	let consumed = false;
	let settled = false;
	let delivered: T;
	let lateHandled = false;
	const handleLate = () => {
		if (!settled || consumed || lateHandled || !onLate) return;
		lateHandled = true;
		void onLate(delivered).catch(() => console.warn('Failed to close a late playback session'));
	};
	const pending = Promise.resolve()
		.then(() => {
			if (outerSignal?.aborted) throw new Error('discovery cancelled');
			return operation(controller.signal);
		})
		.then((value) => {
			settled = true;
			delivered = value;
			if (timedOut) handleLate();
			return value;
		});
	let rejectAbort: ((reason: Error) => void) | undefined;
	const abort = () => {
		timedOut = true;
		controller.abort();
		handleLate();
		rejectAbort?.(new Error('discovery cancelled'));
	};
	try {
		outerSignal?.addEventListener('abort', abort, { once: true });
		const value = await Promise.race([
			pending,
			new Promise<never>((_, reject) => {
				rejectAbort = reject;
			}),
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => {
					timedOut = true;
					controller.abort();
					handleLate();
					reject(new Error('request deadline exceeded'));
				}, timeoutMs);
			})
		]);
		if (timedOut || outerSignal?.aborted) {
			handleLate();
			throw new Error('discovery cancelled');
		}
		consumed = true;
		return value;
	} finally {
		outerSignal?.removeEventListener('abort', abort);
		if (timer) clearTimeout(timer);
	}
}

export async function boundedRequest<T>(
	operation: (signal: AbortSignal) => Promise<T>,
	onLate?: (value: T) => Promise<void>,
	outerSignal?: AbortSignal,
	timeoutMs: number = VIDEO_SELECTION_DEFAULTS.requestTimeoutMs
): Promise<T> {
	return requestWithTimeout(operation, Math.min(timeoutMs, VIDEO_SELECTION_DEFAULTS.requestTimeoutMs), onLate, outerSignal);
}

export async function readLimitedManifest(response: Response): Promise<string> {
	const declared = Number(response.headers?.get('content-length') ?? 0);
	if (declared > VIDEO_SELECTION_DEFAULTS.maxManifestBytes) {
		try {
			await response.body?.cancel();
		} catch {
			/* Preserve the size-limit error. */
		}
		throw new Error('manifest too large');
	}
	const reader = response.body?.getReader();
	if (!reader) {
		const text = await response.text();
		if (Buffer.byteLength(text) > VIDEO_SELECTION_DEFAULTS.maxManifestBytes) throw new Error('manifest too large');
		return text;
	}
	const chunks: Uint8Array[] = [];
	let size = 0;
	try {
		for (;;) {
			const chunk = await reader.read();
			if (chunk.done) break;
			size += chunk.value.byteLength;
			if (size > VIDEO_SELECTION_DEFAULTS.maxManifestBytes) {
				await reader.cancel();
				throw new Error('manifest too large');
			}
			chunks.push(chunk.value);
		}
	} finally {
		reader.releaseLock();
	}
	return Buffer.concat(chunks).toString('utf8');
}

export type PlaybackLease = { token: string; url: string; legacyPlayback?: LegacyPlaybackManifest };
type ProbeInput = {
	req: Req;
	headers: FetchParams;
	manifestHeaders?: (url: string) => FetchParams;
	acceptCurrentManifest?: (source: VideoSource, body: string, url: string) => boolean | 'skip-source';
	sources: VideoSource[];
	requested: string[];
	ordinal: number;
	ignoreTiming: boolean;
	noAudio?: boolean;
	debug: boolean;
	signal?: AbortSignal;
	clock?: DiscoveryClock;
	onWaiting?: (retry: number, ms: number, kind: 'manifest' | 'playback', playbackRetry: number) => void;
	recoveryBudget?: PlaybackRecoveryBudget;
	scheduler?: DiscoveryScheduler;
	replayLimit?: () => number;
	recover?: (attempt: number, scheduler: DiscoveryScheduler, signal: AbortSignal | undefined, headers: Headers, refusedAt: number, refusedWall: number) => Promise<boolean>;
	fixedPauseMs?: number;
	qall?: boolean;
	traceSelection?: '--qall' | '--dubLang';
	onSlow?: () => void;
	onAcquired?: () => void;
	authorize?: (signal: AbortSignal) => Promise<void>;
	resolutions?: readonly number[];
	acquire: (source: VideoSource, signal: AbortSignal, resolution?: number) => Promise<PlaybackLease>;
	close: (source: VideoSource, token: string, signal: AbortSignal) => Promise<boolean>;
	prepareDownload?: (source: VideoSource, signal: AbortSignal) => Promise<{ status: 'ok'; token?: string; url?: string } | { status: 'unavailable' }>;
	resolve?: (source: VideoSource, lease: PlaybackLease, downloadUrl: string) => string;
};

export type VideoCatalogue = {
	status: 'ok';
	ranked: CatalogVideo[];
	entries: CatalogVideo[];
	references: CatalogVideo[];
	scores?: VideoTimingScore[];
	timingFallbackReason?: string;
};

export type DiscoveryResult =
	| VideoCatalogue
	| { status: 'fallback'; reason: string; requestedVideos?: CatalogVideo[] }
	| { status: 'unsafe'; reason?: string }
	| { status: 'rate-limited'; reason: string }
	| { status: 'cancelled' };

export type VideoChoice = {
	status: 'selected';
	entries: CatalogVideo[];
	selected: CatalogVideo;
	quality: number;
	score?: VideoTimingScore;
	allowTimingExceptions: boolean;
	byQuality: boolean;
};

type VideoDecision = VideoChoice | { status: 'strict'; best: VideoTimingScore } | { status: 'unavailable'; entries: CatalogVideo[] };

/** Keep the displayed rows in their original order even when the automatic winner is in the middle. */
function chooseFromRows(
	entries: CatalogVideo[],
	scores: VideoTimingScore[] | undefined,
	quality: number,
	allowTimingExceptions: boolean,
	replacements?: CatalogVideo[]
): VideoChoice | undefined {
	const numbered = !replacements && quality !== 0;
	const pool = replacements ?? entries;
	let best: VideoTimingScore | undefined;
	if (!numbered && allowTimingExceptions && scores) {
		const candidates = new Set(pool);
		best = bestTimingMatch(scores.filter(({ video }) => candidates.has(video)));
	}
	const selected = numbered ? entries[quality - 1] : best && best.matches >= 2 ? best.video : pool[pool.length - 1];
	if (!selected) return;
	return {
		status: 'selected',
		entries,
		selected,
		quality,
		score: scores?.find(({ video }) => video === selected),
		allowTimingExceptions,
		byQuality: !!best && best.matches < 2
	};
}

export function chooseCatalogueVideo(catalogue: VideoCatalogue, quality: number, allDubs: boolean, bypassSync: boolean): VideoDecision {
	const { scores } = catalogue;
	const allowTimingExceptions = !!scores && allDubs && !bypassSync;
	let entries = catalogue.entries;
	if (!entries.length && scores?.length) {
		if (!allowTimingExceptions) return { status: 'strict', best: bestTimingMatch(scores)! };
		entries = catalogue.ranked;
	}
	return chooseFromRows(entries, scores, quality, allowTimingExceptions) ?? { status: 'unavailable', entries };
}

/** Call once, only for a recoverable pre-transfer loss after release. Never widen a numbered group. */
export function chooseVideoReplacement(original: VideoChoice, catalogue: VideoCatalogue, preferred: string[]): VideoChoice | undefined {
	const { entries, selected, quality, allowTimingExceptions } = original;
	if (quality !== 0 && (!Number.isFinite(selected.height) || selected.height <= 0)) return;
	const pool = entries.filter((entry) =>
		quality === 0
			? preferred.includes(entry.source.guid) && entry.family === 'Current'
			: entry.height === selected.height && entry.representationKey !== selected.representationKey
	);
	return chooseFromRows(entries, catalogue.scores, quality, allowTimingExceptions, pool);
}

type DubName = (source: VideoSource) => string;
export function describeDubMismatch({ source, timing }: VideoTimingScore['results'][number], name: DubName): string {
	const label = `${name(source)} (${source.languageCode})`;
	if (timing.reason?.endsWith('frame rate differs')) return `${label} frame rate differs from this video.`;
	if (timing.driftSeconds === undefined || !Number.isFinite(timing.driftSeconds)) return `${label} timing is unknown.`;
	return `${label} differs from this video by ${timing.driftSeconds.toFixed(2)} s.`;
}

export function strictTimingFailure(best: VideoTimingScore, name: DubName): string {
	const { video, results, matches } = best;
	const exceptions = results.filter(({ timing }) => !timing.compatible);
	const codes = [...new Set(exceptions.map(({ source }) => source.languageCode))];
	// A regional outlier may share its CLI code with a matching version.
	const canRemove = matches > 0 && !results.some(({ source, timing }) => timing.compatible && codes.includes(source.languageCode));
	const retry = canRemove ? `Remove ${codes.join(', ')} from --dubLang and retry, or rerun` : 'Rerun';
	return [
		`No video matches all ${results.length} requested dubs. Best match: ${video.source.languageCode}, ${matches}/${results.length} within tolerance.`,
		...exceptions.map((result) => describeDubMismatch(result, name)),
		`${retry} with --bypasssync to keep all dubs despite the sync risk.`
	].join('\n');
}

export function timingNotices(score: VideoTimingScore, byQuality: boolean, name: DubName) {
	const { video, results, matches } = score;
	return {
		noPair: byQuality ? 'No video in the eligible group matches two dubs. Ignoring timing for this DASH selection only.' : undefined,
		notice: `[Notice] Selected ${video.source.languageCode} video${byQuality ? ' by quality' : ''}. ${matches}/${results.length} dubs within tolerance.`,
		warnings: results.filter(({ timing }) => !timing.compatible).map((result) => `${describeDubMismatch(result, name)} Keeping the audio. It may be out of sync.`)
	};
}

type FallbackQuality = Pick<CatalogVideo, 'height' | 'width' | 'bandwidth'>;

type RequestedVideo = { format: 'HLS'; guid: string; quality: FallbackQuality } | { format: 'DASH'; guid: string; quality: CatalogVideo; rows: CatalogVideo[] };

/** Compare the original per-source rows. A mixed catalogue does not have a global DASH row number. */
export function chooseRequestedVideo(requested: string[], hls: Map<string, FallbackQuality>, dash: CatalogVideo[], quality: number): RequestedVideo | undefined {
	let best: RequestedVideo | undefined;
	for (const guid of requested) {
		const rows = dash.filter((item) => item.source.guid === guid);
		const variant = hls.get(guid);
		const row = rows[(quality === 0 ? rows.length : Math.min(quality, rows.length)) - 1];
		if (!variant && !row) continue;
		const candidate: RequestedVideo = variant ? { format: 'HLS', guid, quality: variant } : { format: 'DASH', guid, quality: row, rows };
		const prior = best?.quality;
		const { height, width, bandwidth } = candidate.quality;
		if (!prior || (height - prior.height || width - prior.width || bandwidth - prior.bandwidth) > 0) best = candidate;
	}
	return best;
}

type HlsAudioSource = 'main' | 'separate' | 'extra';

/** Only for selected multi-dub streaming audio. A failed request never proves in-band audio. */
export function chooseHlsDubAudio(
	selection: ReturnType<typeof selectHlsAudio>,
	variantHasAudio: boolean,
	reuseMain: boolean,
	identifyUri: (uri: string) => HlsAudioSource = () => 'separate'
) {
	const { matches, groupId } = selection;
	const candidates = matches.length ? matches : selection.entries.filter(([, track]) => !track.language);
	const inBand = reuseMain ? 'main' : 'extra';
	const sources = candidates.map((entry) => ({ entry, kind: entry[1].uri ? identifyUri(entry[1].uri) : inBand }));
	for (const kind of ['main', 'separate', 'extra'] as const) {
		const preferred = sources.filter((item) => item.kind === kind).map((item) => item.entry);
		const selected = preferred.find(([, track]) => track.default) ?? preferred.find(([, track]) => track.autoselect) ?? preferred[0];
		if (selected) return { kind, selected };
	}
	if (groupId || !variantHasAudio) return { kind: 'missing' as const };
	return { kind: reuseMain ? ('main' as const) : ('extra' as const) };
}

export function embeddedAudioNotice(language: { name: string; code: string }, dryRun: boolean): string {
	return `${dryRun ? '[Dry-Run] ' : ''}[Notice] [HLS] ${language.name} (${language.code}) audio is embedded. Downloading an additional video for its audio only.`;
}

/** Metadata-only sequential probes. A failed/unknown lease closure stops the entire discovery. */
export async function discoverVideoCandidates(input: ProbeInput): Promise<DiscoveryResult> {
	if (input.signal?.aborted) return { status: 'cancelled' };
	const byGuid = new Map<string, VideoSource>();
	for (const source of input.sources) {
		const previous = byGuid.get(source.guid);
		if (previous && (previous.locale !== source.locale || previous.languageCode !== source.languageCode)) return { status: 'fallback', reason: 'version metadata unavailable' };
		byGuid.set(source.guid, source);
	}
	const sources = [...byGuid.values()];
	if (input.traceSelection && input.debug)
		console.debug(
			`${input.traceSelection} discovery validation: ${sources.length} distinct sources, ${input.requested.length} requested references, source limit ${VIDEO_SELECTION_DEFAULTS.maxVersions}.`
		);
	if (!sources.length || sources.length > VIDEO_SELECTION_DEFAULTS.maxVersions || !input.requested.length) return { status: 'fallback', reason: 'version metadata unavailable' };
	const resolutions = input.resolutions ? [...new Set(input.resolutions)] : [undefined];
	if (!resolutions.length || resolutions.some((resolution) => resolution !== undefined && (!Number.isSafeInteger(resolution) || resolution <= 0)))
		return { status: 'fallback', reason: 'invalid offline resolutions' };

	let playbackRetry = 0;
	const scheduler =
		input.scheduler ??
		new DiscoveryScheduler(
			sources.length * resolutions.length * (input.prepareDownload ? 7 : 5),
			input.clock,
			input.signal,
			(retry, ms, kind) => input.onWaiting?.(retry, ms, kind, playbackRetry),
			input.fixedPauseMs,
			undefined,
			input.qall,
			input.onSlow
		);
	const entries: CatalogVideo[] = [];
	const currentSources = new Set<string>();
	const references = new Map<string, CatalogVideo>();
	const deadline = async <T>(operation: (signal: AbortSignal) => Promise<T>, cleanup = false, onLate?: (value: T) => Promise<void>): Promise<T> => {
		await scheduler.dispatch(cleanup);
		const remaining = cleanup ? VIDEO_SELECTION_DEFAULTS.requestTimeoutMs : scheduler.remaining();
		if (remaining <= 0) throw new Error('discovery deadline exceeded');
		return requestWithTimeout(operation, Math.min(remaining, VIDEO_SELECTION_DEFAULTS.requestTimeoutMs), onLate, cleanup ? undefined : input.signal);
	};

	let replay = 0;
	for (const { source, resolution } of sources.flatMap((source) => resolutions.map((resolution) => ({ source, resolution })))) {
		const debugSource = resolution === undefined ? source.guid : `${source.guid} offline ${resolution}p`;
		for (;;) {
			let refusal: PlaybackRefusal | undefined;
			let refusedAt = 0;
			let refusedWall = 0;
			let lease: PlaybackLease | undefined;
			let failed = false;
			let terminalRateFailure = false;
			let unsafe = false;
			let cleanupFailed = false;
			let acquireStarted = false;
			let preparationUncertain = false;
			let fallbackReason = 'metadata unavailable';
			try {
				let downloadUrl: string | undefined;
				if (input.prepareDownload) {
					const prepared = await deadline(
						(signal) => {
							preparationUncertain = true;
							return input.prepareDownload!(source, signal);
						},
						false,
						async (late) => {
							if (late.status === 'ok' && late.token && !(await deadline((signal) => input.close(source, late.token!, signal), true)))
								console.warn('Failed to close a late download session');
						}
					);
					if (prepared.status === 'unavailable') preparationUncertain = false;
					else {
						if (!prepared.token) throw new Error('unknown download session');
						if (!(await deadline((signal) => input.close(source, prepared.token!, signal), true))) {
							cleanupFailed = true;
							throw new Error('download session cleanup failed');
						}
						preparationUncertain = false;
						if (!prepared.url || !/^https?:\/\//i.test(prepared.url)) throw new Error('invalid download URL');
						downloadUrl = prepared.url;
					}
				}

				lease = await deadline(
					async (signal) => {
						if (input.authorize) await input.authorize(signal);
						signal.throwIfAborted();
						acquireStarted = true;
						return input.acquire(source, signal, resolution);
					},
					false,
					async (late) => {
						if (late.token && !(await deadline((signal) => input.close(source, late.token, signal), true))) console.warn('Failed to close a late playback session');
					}
				);
				if (!lease?.token || !lease.url) throw new Error('invalid playback lease');
				input.onAcquired?.();
				if (downloadUrl && input.resolve) lease = { ...lease, url: input.resolve(source, lease, downloadUrl) };
				if (!input.acceptCurrentManifest && !/\.mpd(?:[?#]|$)/i.test(lease.url)) throw new Error('unsupported playback manifest');
				const candidates: { family: VideoFamily; url: string }[] = [{ family: 'Current', url: lease.url }, ...legacyManifestCandidates(lease.url, lease.legacyPlayback)];
				for (const candidate of candidates) {
					try {
						if (input.debug) console.debug(`[DEBUG] ${debugSource} ${candidate.family} manifest request: ${candidate.url}`);
						let body: string | undefined;
						for (;;) {
							let limited: Response | undefined;
							try {
								body = await deadline(async (signal) => {
									const response = await input.req.getData(candidate.url, {
										...(input.manifestHeaders?.(candidate.url) ?? input.headers),
										quietErrors: true,
										signal,
										skipErrorBody: true,
										onResponse: (res) => {
											if (res.status === 429) {
												limited = res;
												scheduler.observedRateLimit = true;
											}
										}
									});
									const status = response.res?.status ?? response.error?.res?.status;
									if (input.debug) console.debug(`[DEBUG] ${debugSource} ${candidate.family} manifest status: ${status ?? 'request failed'}`);
									if (status === 429) {
										limited = response.res ?? response.error?.res;
										scheduler.observedRateLimit = true;
										throw new Error('manifest rate limited');
									}
									if (resolution !== undefined && candidate.family === 'Current' && !response.error && response.res?.status === 404) return undefined;
									if (!response.ok || !response.res) throw new Error('manifest unavailable');
									return readLimitedManifest(response.res);
								});
								break;
							} catch (error) {
								if (!limited || !/manifest rate limited/.test(String(error))) throw error;
								scheduler.retry(limited.headers);
							}
						}
						if (body === undefined) continue;
						if (candidate.family === 'Current' && input.acceptCurrentManifest) {
							const accepted = input.acceptCurrentManifest(source, body, candidate.url);
							if (accepted === 'skip-source') break;
							if (!accepted) throw new Error('unsupported playback manifest');
						}
						const tracks = inspectVideoManifest(body, source, candidate.family, candidate.url, input.ordinal).map((track) =>
							resolution === undefined ? track : { ...track, offlineResolution: resolution }
						);
						if (input.debug) console.debug(`[DEBUG] ${debugSource} ${candidate.family} parsed ${tracks.length} tracks`);
						if (!tracks.length && candidate.family === 'Current') throw new Error('unusable current manifest');
						if (candidate.family === 'Current') currentSources.add(source.guid);
						entries.push(...tracks);
						if (candidate.family === 'Current' && input.requested.includes(source.guid)) {
							const ranked = rankVideoCandidates(tracks, input.requested);
							if (ranked.length) {
								const current = references.get(source.guid);
								const candidates = current ? [current, ranked[ranked.length - 1]] : [ranked[ranked.length - 1]];
								const referencesRanked = rankVideoCandidates(candidates, input.requested);
								references.set(source.guid, referencesRanked[referencesRanked.length - 1]);
							}
						}
					} catch (error) {
						if (input.debug) console.debug(`[DEBUG] ${debugSource} ${candidate.family} excluded: ${String(error)}`);
						if (candidate.family === 'Current' || /rate limited|deadline exceeded|cancelled/.test(String(error))) throw error;
					}
				}
			} catch (error) {
				failed = true;
				if (error instanceof PlaybackRefusal && input.recoveryBudget && input.recover && replay < (input.replayLimit?.() ?? 3)) {
					try {
						refusedAt = scheduler.clock.now();
						refusedWall = scheduler.clock.wallNow();
						scheduler.reservePlaybackRetry();
						refusal = error;
						playbackRetry = replay + 1;
						acquireStarted = false;
						preparationUncertain = false;
					} catch {
						/* Exhausted budget or deadline is terminal. */
					}
				}
				terminalRateFailure = /rate limited|deadline exceeded/.test(String(error));
				if (/rate limited|HTTP 429/.test(String(error))) fallbackReason = String(error).replace(/^Error: /, '');
				else if (/deadline exceeded/.test(String(error))) fallbackReason = 'discovery timed out';
				else if (/unsupported playback manifest|unusable current manifest/.test(String(error))) fallbackReason = 'unsupported manifest';
				else if (/manifest too large/.test(String(error))) fallbackReason = 'manifest too large';
				unsafe = preparationUncertain || (!lease?.token && acquireStarted) || /session limit|invalid download URL|download session cleanup failed/.test(String(error));
				if (input.debug) console.debug(`[DEBUG] ${debugSource} discovery stopped: ${String(error)}`);
			} finally {
				if (lease?.token) {
					try {
						if (!(await deadline((signal) => input.close(source, lease!.token, signal), true))) {
							failed = true;
							unsafe = true;
							cleanupFailed = true;
						}
					} catch {
						failed = true;
						unsafe = true;
						cleanupFailed = true;
					}
				} else if (acquireStarted) {
					failed = true;
					unsafe = true;
				}
			}
			if (failed) {
				if (refusal && !cleanupFailed && !unsafe) {
					try {
						if (await input.recover!(replay + 1, scheduler, input.signal, refusal.headers, refusedAt, refusedWall)) {
							replay++;
							continue;
						}
					} catch {
						/* A failed reset/check or deadline is terminal. */
					}
					return { status: 'unsafe', reason: 'playback recovery failed' };
				}
				if (cleanupFailed || unsafe) return { status: 'unsafe', reason: cleanupFailed ? 'session cleanup failed' : fallbackReason };
				if (input.signal?.aborted) return { status: 'cancelled' };
				const expired = scheduler.remaining() <= 0;
				if (terminalRateFailure || expired) return { status: 'rate-limited', reason: expired ? 'discovery timed out' : fallbackReason };
				return { status: 'fallback', reason: fallbackReason };
			}
			break;
		}
	}
	if (input.signal?.aborted) return { status: 'cancelled' };
	if (scheduler.remaining() <= 0) return { status: 'rate-limited', reason: 'discovery timed out' };
	if (input.resolutions && currentSources.size !== sources.length) return { status: 'fallback', reason: 'offline manifest unavailable for a video source' };
	if (input.traceSelection && input.debug) console.debug(`${input.traceSelection} timing references: ${references.size}/${new Set(input.requested).size} resolved.`);
	const ranked = rankVideoCandidates([...new Map(entries.map((entry) => [entry.representationKey, entry])).values()], input.requested);
	if (references.size !== new Set(input.requested).size) {
		// An HLS master has no DASH reference. Keep already discovered requested rows for the format fallback.
		return { status: 'fallback', reason: 'metadata unavailable', requestedVideos: ranked.filter((item) => input.requested.includes(item.source.guid)) };
	}
	const referenceTracks = [...references.values()];
	// Only score a complete streaming DASH catalogue, after every discovery lease has closed.
	const scores =
		!input.resolutions && !input.noAudio && referenceTracks.length > 1 && ranked.length ? ranked.map((video) => scoreVideoTiming(video, referenceTracks)) : undefined;
	const eligible = ranked.filter((item, index) => {
		const score = scores?.[index];
		const compatible = score ? score.matches === referenceTracks.length : timingCompatible(item, referenceTracks).compatible;
		if (!compatible && input.debug)
			console.debug(`[DEBUG] ${item.source.guid} ${item.family} ${item.representationId} timing: ${timingCompatible(item, referenceTracks).reason}`);
		return input.ignoreTiming || compatible;
	});
	if (input.traceSelection && input.debug)
		console.debug(
			`${input.traceSelection} ranking and timing: ${entries.length} raw qualities, ${ranked.length} distinct ranked qualities, ${eligible.length} eligible; timing checks ${input.ignoreTiming ? 'not enforced' : 'enforced'}.`
		);
	const best = ranked[ranked.length - 1];
	const chosen = eligible[eligible.length - 1];
	const better =
		best &&
		(!chosen ||
			best.height > chosen.height ||
			(best.height === chosen.height && (best.width > chosen.width || (best.width === chosen.width && best.bandwidth > chosen.bandwidth))));
	const timing = best && !input.ignoreTiming && better ? timingCompatible(best, referenceTracks) : undefined;
	const timingFallbackReason = timing && !timing.compatible ? describeTimingMismatch(timing) : undefined;
	return { status: 'ok', ranked, entries: eligible, references: referenceTracks, scores, timingFallbackReason };
}
