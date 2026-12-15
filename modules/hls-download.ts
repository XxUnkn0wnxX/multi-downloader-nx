// build-in
import crypto from 'crypto';
import fs from 'fs/promises';
import fsp from 'fs';
import path from 'path';
import url from 'url';

import { console } from './log';
import { ProgressData } from '../@types/messageHandler';
import Helper from './module.helper';
import * as reqModule from './module.fetch';
import { aria2SafeOptions, downloadAria2Parts, isAria2Url } from './module.aria2';
import { Manifest } from 'm3u8-parser';

let req: reqModule.Req | undefined;
const getReq = (): reqModule.Req => (req ??= new reqModule.Req());
const activeDownloads = new Set<string>();

export type HLSCallback = (data: ProgressData) => unknown;

export type M3U8Json = {
	segments: Record<string, unknown>[];
	mediaSequence?: number;
};

export type MediaRequestObservation = {
	part: 'initialization' | 'media';
	backend: 'native' | 'aria2c';
	url: string;
	range?: string;
	response?: Pick<Response, 'status' | 'url' | 'redirected'>;
};

type Segment = {
	uri: string;
	key?: Key;
	map?: Segment;
	byterange?: {
		offset: number;
		length: number;
	};
};

type Key = {
	uri: string;
	iv?: number[];
};

export type HLSOptions = {
	m3u8json: M3U8Json | Partial<Manifest>;
	output?: string;
	threads?: number;
	aria2c?: string;
	aria2Threads?: number;
	retries?: number;
	offset?: number;
	baseurl?: string;
	skipInit?: boolean;
	mediaHttp1?: boolean;
	timeout?: number;
	fsRetryTime?: number;
	override?: 'Y' | 'y' | 'N' | 'n' | 'C' | 'c';
	callback?: HLSCallback;
	userAgent?: string;
	signal?: AbortSignal;
	request?: reqModule.Req;
	observeMediaRequest?: (event: MediaRequestObservation) => void;
};

type Data = {
	parts: {
		first: number;
		total: number;
		completed: number;
	};
	m3u8json: M3U8Json | Partial<Manifest>;
	outputFile: string;
	threads: number;
	aria2c?: string;
	aria2Threads: number;
	retries: number;
	offset: number;
	baseurl?: string;
	skipInit?: boolean;
	mediaHttp1?: boolean;
	keys: {
		[uri: string]: Buffer | string;
	};
	timeout: number;
	checkPartLength: boolean;
	isResume: boolean;
	bytesDownloaded: number;
	waitTime: number;
	callback?: HLSCallback;
	userAgent?: string;
	signal?: AbortSignal;
	override?: string;
	dateStart: number;
};

// hls class
class hlsDownload {
	private data: Data;
	private readonly playlistIdentity: string;
	private readonly request?: reqModule.Req;
	private readonly mediaObserver?: HLSOptions['observeMediaRequest'];
	constructor(options: HLSOptions) {
		// check playlist
		if (!options || !options.m3u8json || !options.m3u8json.segments || options.m3u8json.segments.length === 0) {
			throw new Error('Playlist is empty!');
		}
		this.request = options.request;
		this.mediaObserver = options.observeMediaRequest;
		const threads = options.threads || 5;
		if (!Number.isSafeInteger(threads) || threads < 1) throw new Error('The media segment batch size must be a positive integer.');
		// init options
		this.data = {
			parts: {
				first: options.m3u8json.mediaSequence || 0,
				total: options.m3u8json.segments.length,
				completed: 0
			},
			m3u8json: options.m3u8json,
			outputFile: options.output || 'stream.ts',
			threads,
			aria2c: options.aria2c,
			aria2Threads: options.aria2Threads ?? 4,
			retries: options.retries || 10,
			offset: options.offset || 0,
			baseurl: options.baseurl,
			skipInit: options.skipInit,
			mediaHttp1: options.mediaHttp1,
			keys: {},
			timeout: options.timeout ? options.timeout : 60 * 1000,
			checkPartLength: false,
			isResume: options.offset ? options.offset > 0 : false,
			bytesDownloaded: 0,
			waitTime: options.fsRetryTime ?? 1000 * 5,
			callback: options.callback,
			signal: options.signal,
			userAgent: options.userAgent,
			override: options.override,
			dateStart: 0
		};
		const canonicalURI = (uri: string) => {
			const resolved = extFn.getURI(uri, this.data.baseurl);
			const address = URL.parse(resolved);
			if (!address) return resolved;
			const { searchParams } = address;
			// Rotate known CDN signatures without ignoring query parameters that select content.
			if (searchParams.has('Signature') && searchParams.has('Key-Pair-Id') && (searchParams.has('Policy') || searchParams.has('Expires'))) {
				for (const field of ['Signature', 'Key-Pair-Id', 'Policy', 'Expires']) searchParams.delete(field);
			}
			for (const field of ['hdnea', 'hdnts']) {
				if (searchParams.has(field)) searchParams.delete(field);
			}
			address.hash = '';
			return address.href;
		};
		const describe = (segment: Segment | undefined) =>
			segment && [
				canonicalURI(segment.uri),
				segment.byterange?.offset,
				segment.byterange?.length,
				segment.key && [canonicalURI(segment.key.uri), segment.key.iv && Array.from(segment.key.iv)]
			];
		const hash = crypto.createHash('sha256');
		hash.update(JSON.stringify([this.data.parts.first, !!this.data.skipInit]));
		for (const segment of options.m3u8json.segments as Segment[]) hash.update(JSON.stringify([describe(segment), describe(segment.map)]));
		this.playlistIdentity = hash.digest('hex');
	}
	async download() {
		if (this.data.signal?.aborted) return { ok: false, parts: this.data.parts };
		const output = path.resolve(this.data.outputFile);
		if (activeDownloads.has(output)) {
			console.error('A download is already writing this media file.');
			return { ok: false, parts: this.data.parts };
		}
		activeDownloads.add(output);
		try {
			return await this.downloadTrack();
		} finally {
			activeDownloads.delete(output);
		}
	}

	private async downloadTrack() {
		if (this.data.signal?.aborted) return { ok: false, parts: this.data.parts };
		// set output
		const fn = this.data.outputFile;
		let resumeBytes: number | undefined;
		// try load resume file
		const hasCheckpoint = fsp.existsSync(fn) && fsp.existsSync(`${fn}.resume`);
		if (hasCheckpoint) {
			this.data.isResume = false;
			try {
				const { mtimeMs } = await fs.stat(`${fn}.resume`);
				const { completed, total, bytes, playlist } = JSON.parse(await fs.readFile(`${fn}.resume`, 'utf-8'));
				const recoverable =
					playlist === this.playlistIdentity &&
					Date.now() - mtimeMs < 24 * 60 * 60 * 1000 &&
					total === this.data.parts.total &&
					Number.isSafeInteger(completed) &&
					completed >= 0 &&
					completed <= total &&
					Number.isSafeInteger(bytes) &&
					bytes >= (completed === 0 ? 0 : 1) &&
					(this.data.offset === 0 || this.data.offset === completed);
				if (recoverable) {
					const actualBytes = (await fs.stat(fn)).size;
					if (bytes > actualBytes) {
						console.error('The download is shorter than its saved checkpoint.');
					} else {
						if (actualBytes > bytes) await fs.truncate(fn, bytes);
						resumeBytes = bytes;
						this.data.offset = completed;
						this.data.isResume = true;
					}
				}
			} catch {
				console.warn('Could not read or restore the media checkpoint.');
			}
			if (this.data.isResume) {
				if (this.data.offset === this.data.parts.total) {
					this.data.parts.completed = this.data.offset;
					return this.finishDownload();
				}
				console.info('Resuming from the saved media checkpoint.');
			} else {
				console.warn('This media checkpoint cannot be reused. Choose overwrite to start this track again.');
			}
		}
		// ask before rewrite file
		if (fsp.existsSync(`${fn}`) && !this.data.isResume) {
			let rwts: string;
			try {
				rwts =
					this.data.override ??
					(await Helper.question(`[Q] File «${fn}» already exists! Rewrite? ${hasCheckpoint ? '([y]es/[N]o)' : '([y]es/[N]o/[c]ontinue)'}`, this.data.signal));
			} catch (error) {
				if (this.data.signal?.aborted) return { ok: false, parts: this.data.parts };
				throw error;
			}
			if (this.data.signal?.aborted) return { ok: false, parts: this.data.parts };
			rwts = rwts || 'N';
			if (['Y', 'y'].includes(rwts[0])) {
				console.info(`Deleting «${fn}»...`);
				await fs.unlink(fn);
				if (hasCheckpoint) await fs.unlink(`${fn}.resume`);
				this.data.offset = 0;
			} else if (!hasCheckpoint && ['C', 'c'].includes(rwts[0])) {
				return { ok: true, parts: this.data.parts };
			} else {
				return { ok: false, parts: this.data.parts };
			}
		}
		// show output filename
		if (fsp.existsSync(fn) && this.data.isResume) {
			console.info(`Adding content to «${fn}»...`);
		} else {
			console.info(`Saving stream to «${fn}»...`);
		}
		// start time
		this.data.dateStart = Date.now();
		let segments = this.data.m3u8json.segments as Segment[];
		const initSeg = segments[0].map;
		const needsInit = !!initSeg && this.data.offset === 0 && (!this.data.isResume || resumeBytes === 0);
		const aria2 = await this.aria2Options(segments, needsInit && !this.data.skipInit ? initSeg : undefined);
		if (this.data.signal?.aborted) return { ok: false, parts: this.data.parts };
		let committedBytes: number;
		try {
			committedBytes = resumeBytes ?? (fsp.existsSync(fn) ? (await fs.stat(fn)).size : 0);
			await this.commitParts([], this.data.offset, committedBytes);
		} catch {
			console.error('Could not prepare the media checkpoint.');
			return { ok: false, parts: this.data.parts };
		}
		if (aria2) console.info('Downloader: aria2c');
		// download init part
		if (initSeg && needsInit && !this.data.skipInit) {
			console.info('Downloading track initialization data (codec & container metadata)...');
			try {
				if (aria2) {
					const parts = await downloadAria2Parts([extFn.getURI(initSeg.uri, this.data.baseurl)], this.aria2Trace(aria2, 'initialization'));
					committedBytes = await this.commitParts(parts, 0, committedBytes);
				} else {
					const initDl = await this.downloadPart(segments[0].key ? { ...initSeg, key: segments[0].key } : initSeg, 0, 0, 'initialization');
					committedBytes = await this.commitParts([initDl.dec], 0, committedBytes);
				}
				console.info('Track initialization data saved.');
			} catch (e: any) {
				console.error(`Part init download error:\n\t${e.message}`);
				return { ok: false, parts: this.data.parts };
			}
		} else if (needsInit && this.data.skipInit) {
			console.warn('Skipping init part can lead to broken video!');
		}
		// resuming ...
		if (this.data.offset > 0) {
			segments = segments.slice(this.data.offset);
			console.info(`Resuming download from part ${this.data.offset + 1}...`);
			this.data.parts.completed = this.data.offset;
		}
		// Give aria2c another wave of work so it can refill slots as segments finish.
		const batchSize = this.data.threads * (aria2 ? 2 : 1);
		for (let offset = 0; offset < segments.length; offset += batchSize) {
			if (this.data.signal?.aborted) return { ok: false, parts: this.data.parts };
			const end = Math.min(offset + batchSize, segments.length);
			const downloadedSeg = end + this.data.offset;
			const totalSeg = this.data.parts.total;
			try {
				let parts: Buffer[] | undefined;
				if (aria2) {
					const urls = segments.slice(offset, end).map((segment) => extFn.getURI(segment.uri, this.data.baseurl));
					parts = await downloadAria2Parts(urls, this.aria2Trace(aria2, 'media'));
				} else {
					parts = await this.downloadNativeBatch(segments, offset, end);
				}
				if (!parts) return { ok: false, parts: this.data.parts };
				if (this.data.signal?.aborted) return { ok: false, parts: this.data.parts };
				committedBytes = await this.commitParts(parts, downloadedSeg, committedBytes);
			} catch (error) {
				console.error(error instanceof Error ? error.message : 'Media download failed.');
				return { ok: false, parts: this.data.parts };
			}
			this.data.parts.completed = downloadedSeg;
			const data = extFn.getDownloadInfo(this.data.dateStart, downloadedSeg, totalSeg, this.data.bytesDownloaded);
			function formatDLSpeedB(s: number) {
				if (s < 1000000) return `${(s / 1000).toFixed(2)} KB/s`;
				if (s < 1000000000) return `${(s / 1000000).toFixed(2)} MB/s`;
				return `${(s / 1000000000).toFixed(2)} GB/s`;
			}
			function formatDLSpeedBit(s: number) {
				if (s * 8 < 1000000) return `${((s * 8) / 1000).toFixed(2)} KBit/s`;
				if (s * 8 < 1000000000) return `${((s * 8) / 1000000).toFixed(2)} MBit/s`;
				return `${((s * 8) / 1000000000).toFixed(2)} GBit/s`;
			}
			console.info(
				`${downloadedSeg} of ${totalSeg} parts downloaded [${data.percent}%] (${Helper.formatTime(parseInt((data.time / 1000).toFixed(0)))} | ${formatDLSpeedB(data.downloadSpeed)} / ${formatDLSpeedBit(data.downloadSpeed)})`
			);
			if (this.data.callback)
				this.data.callback({
					total: this.data.parts.total,
					cur: this.data.parts.completed,
					bytes: this.data.bytesDownloaded,
					percent: data.percent,
					time: data.time,
					downloadSpeed: data.downloadSpeed
				});
		}
		return this.data.signal?.aborted ? { ok: false, parts: this.data.parts } : this.finishDownload();
	}

	private async finishDownload() {
		try {
			await fs.unlink(`${this.data.outputFile}.resume`);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
				console.error('The media file is complete. AniDL could not remove its .resume file. Check file access and run the same command again.');
				return { ok: false, parts: this.data.parts };
			}
		}
		return { ok: true, parts: this.data.parts };
	}
	private notifyMediaObserver(event: MediaRequestObservation) {
		try {
			this.mediaObserver?.(event);
		} catch {
			/* A diagnostic failure cannot interrupt a media request. */
		}
	}

	private aria2Trace(options: Parameters<typeof downloadAria2Parts>[1], part: MediaRequestObservation['part']) {
		if (!this.mediaObserver) return options;
		return {
			...options,
			trace: (url: string) => {
				this.notifyMediaObserver({ part, backend: 'aria2c', url });
				return () => {};
			}
		};
	}

	private async aria2Options(segments: Segment[], init?: Segment) {
		const { aria2c, aria2Threads, threads, baseurl, retries, timeout } = this.data;
		if (!aria2c || !Number.isSafeInteger(threads) || threads < 1 || !Number.isInteger(aria2Threads) || aria2Threads < 1 || aria2Threads > 16) return;
		try {
			const eligible = (segment: Segment) => !segment.byterange && !segment.key && isAria2Url(extFn.getURI(segment.uri, baseurl));
			if ((init && !eligible(init)) || !segments.every(eligible)) return;
		} catch {
			return;
		}
		const request = this.request ?? getReq();
		if (request.argv.proxyAll) return;
		const safeOptions = await aria2SafeOptions(aria2c);
		if (safeOptions)
			return {
				executable: aria2c,
				safeOptions,
				concurrency: threads,
				threads: aria2Threads,
				retries,
				timeout,
				directory: path.dirname(path.resolve(this.data.outputFile)),
				signal: this.data.signal,
				userAgent: this.data.userAgent
			};
	}

	private async saveCheckpoint(completed: number, bytes: number): Promise<void> {
		const resume = `${this.data.outputFile}.resume`;
		const suffix = `.${crypto.randomUUID()}.tmp`;
		// Only shorten the staging file. Keep the same directory, exclusive creation and per-track .resume path.
		const temporary = Buffer.byteLength(path.basename(resume) + suffix) <= 255 ? resume + suffix : path.join(path.dirname(resume), `.anidl${suffix}`);
		try {
			await fs.writeFile(temporary, JSON.stringify({ completed, total: this.data.parts.total, bytes, playlist: this.playlistIdentity }), {
				flag: 'wx',
				mode: 0o600,
				flush: true
			});
			await fs.rename(temporary, resume);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'EEXIST') await fs.rm(temporary, { force: true }).catch(() => {});
			throw error;
		}
	}

	private async commitParts(parts: Buffer[], completed: number, committedBytes: number): Promise<number> {
		const bytes = parts.reduce((total, part) => total + part.byteLength, committedBytes);
		for (let attempt = 1; ; attempt++) {
			let safeToRetry = true;
			try {
				if (!parts.length) {
					await this.saveCheckpoint(completed, bytes);
					return bytes;
				}
				// A Windows append-only handle cannot be truncated if a partial batch fails.
				const file = await fs.open(this.data.outputFile, fsp.constants.O_RDWR | fsp.constants.O_CREAT);
				try {
					if ((await file.stat()).size !== committedBytes) {
						safeToRetry = false;
						throw new Error('The media file changed during the transfer.');
					}
					safeToRetry = false;
					try {
						let position = committedBytes;
						for (const part of parts) {
							let offset = 0;
							while (offset < part.length) {
								const { bytesWritten } = await file.write(part, offset, part.length - offset, position);
								if (!bytesWritten) throw new Error('Could not write the media batch.');
								offset += bytesWritten;
								position += bytesWritten;
							}
						}
						await file.sync();
						await this.saveCheckpoint(completed, bytes);
					} catch (error) {
						try {
							await file.truncate(committedBytes);
							await file.sync();
						} catch {
							throw new Error('Unable to restore the media file to its last checkpoint.');
						}
						safeToRetry = true;
						throw error;
					}
				} finally {
					await file.close();
				}
				this.data.bytesDownloaded += bytes - committedBytes;
				return bytes;
			} catch (error) {
				if (!safeToRetry || attempt === 3) throw error;
				console.warn(`Could not write the media batch (attempt ${attempt}/3). Retrying in ${this.data.waitTime / 1000}s.`);
				await new Promise<void>((resolve) => setTimeout(resolve, this.data.waitTime));
			}
		}
	}

	private async downloadNativeBatch(segments: Segment[], start: number, end: number): Promise<Buffer[] | undefined> {
		const keyRequests = new Map<string, ReturnType<hlsDownload['downloadKey']>>();
		for (let index = start; index < end; index++) {
			const key = segments[index]?.key;
			if (key && !keyRequests.has(key.uri) && !this.data.keys[key.uri]) keyRequests.set(key.uri, this.downloadKey(key, index, this.data.offset));
		}
		try {
			await Promise.all(keyRequests.values());
		} catch (error: any) {
			console.error(`Key ${error.p + 1} download error:\n\t${error.message}`);
			return;
		}
		const requests = [];
		for (let index = start; index < end; index++) requests.push(this.downloadNativePart(segments[index], index));
		const results = await Promise.all(requests);
		const parts = results.filter((part): part is Buffer => part !== undefined);
		const errors = results.length - parts.length;
		if (errors) {
			console.error(`${errors} parts not downloaded`);
			return;
		}
		return parts;
	}

	private async downloadNativePart(segment: Segment, index: number): Promise<Buffer | undefined> {
		for (let attempt = 1; attempt <= this.data.retries; attempt++) {
			if (this.data.signal?.aborted) return;
			try {
				return (await this.downloadPart(segment, index, this.data.offset)).dec;
			} catch (error: any) {
				if (this.data.signal?.aborted) return;
				const part = error.p + 1 + this.data.offset;
				console.warn(`Retrying part ${part} (${attempt}/${this.data.retries})`);
				if (attempt < this.data.retries) await new Promise((resolve) => setTimeout(resolve, 1000));
				else console.error(`Part ${part} download failed after ${this.data.retries} retries:\n\t${error.message}`);
			}
		}
	}

	async downloadPart(seg: Segment, segIndex: number, segOffset: number, partKind: MediaRequestObservation['part'] = 'media') {
		const sURI = extFn.getURI(seg.uri, this.data.baseurl);
		const range = seg.byterange ? `bytes=${seg.byterange.offset}-${seg.byterange.offset + seg.byterange.length - 1}` : undefined;
		let decipher, part, dec;
		const p = segIndex;
		try {
			if (seg.key != undefined) {
				decipher = await this.getKey(seg.key, p, segOffset);
			}
			part = await extFn.getData(
				p,
				sURI,
				{
					...(this.data.userAgent ? { 'User-Agent': this.data.userAgent } : {}),
					...(range ? { Range: range } : {})
				},
				segOffset,
				false,
				this.data.mediaHttp1,
				this.data.signal,
				this.request,
				this.mediaObserver ? (response) => this.notifyMediaObserver({ part: partKind, backend: 'native', url: sURI, range, response }) : undefined
			);
			if (!part) throw Error();
			// if (this.data.checkPartLength) {
			//   this.data.checkPartLength = false;
			//   console.warn(`Part ${segIndex + segOffset + 1}: can't check parts size!`);
			// }
			if (decipher == undefined) {
				return { dec: Buffer.from(part), p };
			}
			dec = decipher.update(Buffer.from(part));
			dec = Buffer.concat([dec, decipher.final()]);
		} catch (error: any) {
			error.p = p;
			throw error;
		}
		return { dec, p };
	}
	async downloadKey(key: Key, segIndex: number, segOffset: number) {
		const kURI = extFn.getURI(key.uri, this.data.baseurl);
		if (!this.data.keys[kURI]) {
			try {
				const rkey = await extFn.getData(
					segIndex,
					kURI,
					this.data.userAgent ? { 'User-Agent': this.data.userAgent } : {},
					segOffset,
					true,
					false,
					this.data.signal,
					this.request
				);
				return rkey;
			} catch (error: any) {
				error.p = segIndex;
				throw error;
			}
		}
	}
	async getKey(key: Key, segIndex: number, segOffset: number) {
		const kURI = extFn.getURI(key.uri, this.data.baseurl);
		const p = segIndex;
		if (!this.data.keys[kURI]) {
			try {
				const rkey = await this.downloadKey(key, segIndex, segOffset);
				if (!rkey) throw new Error();
				this.data.keys[kURI] = Buffer.from(rkey);
			} catch (error: any) {
				error.p = p;
				throw error;
			}
		}
		// get ivs
		const iv = Buffer.alloc(16);
		if (key.iv) {
			for (let i = 0; i < key.iv.length; i++) iv.writeUInt32BE(key.iv[i], i * 4);
		} else iv.writeBigUInt64BE(BigInt(this.data.parts.first) + BigInt(segOffset + p), 8);
		return crypto.createDecipheriv('aes-128-cbc', this.data.keys[kURI], iv);
	}
}

const extFn = {
	getURI: (uri: string, baseurl?: string) => {
		const httpURI = /^https{0,1}:/.test(uri);
		if (!baseurl && !httpURI) {
			throw new Error('No base and not http(s) uri');
		} else if (httpURI) {
			return uri;
		}
		return baseurl + uri;
	},
	getDownloadInfo: (dateStart: number, partsDL: number, partsTotal: number, downloadedBytes: number) => {
		const dateElapsed = Date.now() - dateStart;
		const percentFxd = parseInt(((partsDL / partsTotal) * 100).toFixed());
		const percent = percentFxd < 100 ? percentFxd : partsTotal == partsDL ? 100 : 99;
		const revParts = dateElapsed * (partsTotal / partsDL - 1);
		const downloadSpeed = downloadedBytes / (dateElapsed / 1000); //Bytes per second
		return { percent, time: revParts, downloadSpeed };
	},
	getData: async (
		partIndex: number,
		uri: string,
		headers: Record<string, string>,
		segOffset: number,
		isKey: boolean,
		mediaHttp1 = false,
		signal?: AbortSignal,
		request?: reqModule.Req,
		observeResponse?: (response?: Response) => void
	) => {
		// get file if uri is local
		if (uri.startsWith('file://')) {
			const buffer = await fs.readFile(url.fileURLToPath(uri));
			return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
		}

		const partReq = await (request ?? getReq()).getData(uri, {
			method: 'GET',
			mediaHttp1,
			signal,
			headers: headers,
			traceHttp: isKey ? undefined : false
		});
		observeResponse?.(partReq.res ?? partReq.error?.res);

		if (!partReq.res || !partReq.ok) {
			const partType = isKey ? 'Key' : 'Part';
			const partIndx = partIndex + 1 + segOffset;
			console.warn(`%s %s: ${partReq.error?.res?.statusText}`, partType, partIndx);
			return;
		}

		return await partReq.res.arrayBuffer();
	}
};

export default hlsDownload;
