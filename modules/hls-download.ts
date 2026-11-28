// build-in
import crypto from 'crypto';
import fs from 'fs/promises';
import fsp from 'fs';
import url from 'url';

import { console } from './log';
import { ProgressData } from '../@types/messageHandler';
import Helper from './module.helper';
import * as reqModule from './module.fetch';
import { aria2SafeOptions, downloadAria2Parts, isAria2Url } from './module.aria2';
import { Manifest } from 'm3u8-parser';

let req: reqModule.Req | undefined;
const getReq = (): reqModule.Req => (req ??= new reqModule.Req());

export type HLSCallback = (data: ProgressData) => unknown;

export type M3U8Json = {
	segments: Record<string, unknown>[];
	mediaSequence?: number;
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
	iv: number[];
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
	timeout?: number;
	fsRetryTime?: number;
	override?: 'Y' | 'y' | 'N' | 'n' | 'C' | 'c';
	callback?: HLSCallback;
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
	keys: {
		[uri: string]: Buffer | string;
	};
	timeout: number;
	checkPartLength: boolean;
	isResume: boolean;
	bytesDownloaded: number;
	waitTime: number;
	callback?: HLSCallback;
	override?: string;
	dateStart: number;
};

// hls class
class hlsDownload {
	private data: Data;
	constructor(options: HLSOptions) {
		// check playlist
		if (!options || !options.m3u8json || !options.m3u8json.segments || options.m3u8json.segments.length === 0) {
			throw new Error('Playlist is empty!');
		}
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
			aria2Threads: options.aria2Threads ?? 3,
			retries: options.retries || 10,
			offset: options.offset || 0,
			baseurl: options.baseurl,
			skipInit: options.skipInit,
			keys: {},
			timeout: options.timeout ? options.timeout : 60 * 1000,
			checkPartLength: false,
			isResume: options.offset ? options.offset > 0 : false,
			bytesDownloaded: 0,
			waitTime: options.fsRetryTime ?? 1000 * 5,
			callback: options.callback,
			override: options.override,
			dateStart: 0
		};
	}
	async download() {
		// set output
		const fn = this.data.outputFile;
		let resumeBytes: number | undefined;
		// try load resume file
		if (fsp.existsSync(fn) && fsp.existsSync(`${fn}.resume`) && this.data.offset < 1) {
			try {
				const stats = await fs.stat(`${fn}.resume`);
				const age = Date.now() - stats.mtimeMs;

				// Only resume download if data is not older than 24 hours
				if (age < 24 * 60 * 60 * 1000) {
					console.info('Resume data found! Trying to resume...');
					const resumeData = JSON.parse(await fs.readFile(`${fn}.resume`, 'utf-8'));
					const completed = Number(resumeData.completed);
					const complete = completed === this.data.parts.total && resumeData.bytes !== undefined;
					if (resumeData.total == this.data.parts.total && Number.isSafeInteger(completed) && completed >= 0 && (completed < this.data.parts.total || complete)) {
						const actualBytes = (await fs.stat(fn)).size;
						if (resumeData.bytes !== undefined) {
							if (!Number.isSafeInteger(resumeData.bytes) || resumeData.bytes < 0 || resumeData.bytes > actualBytes) {
								console.error('The download is shorter than its saved checkpoint or the checkpoint is invalid.');
								return { ok: false, parts: this.data.parts };
							}
							if (actualBytes > resumeData.bytes) await fs.truncate(fn, resumeData.bytes);
						}
						if (complete) {
							await fs.unlink(`${fn}.resume`);
							this.data.parts.completed = completed;
							return { ok: true, parts: this.data.parts };
						}
						resumeBytes = resumeData.bytes ?? actualBytes;
						console.info('Resume data is ok!');
						this.data.offset = completed;
						this.data.isResume = true;
					} else {
						console.warn(' Resume data is wrong!');
						console.warn({
							resume: { total: resumeData.total, dled: resumeData.completed },
							current: { total: this.data.m3u8json.segments?.length }
						});
					}
				} else {
					console.warn('Resume data found, but too old! Redownloading everything...');
					try {
						await fs.unlink(fn);
						await fs.unlink(`${fn}.resume`);
					} catch (e) {
						console.error(e);
					}
				}
			} catch (e) {
				console.error('Resume failed, downloading will be not resumed!');
				console.error(e);
			}
		}
		// ask before rewrite file
		if (fsp.existsSync(`${fn}`) && !this.data.isResume) {
			let rwts = this.data.override ?? (await Helper.question(`[Q] File «${fn}» already exists! Rewrite? ([y]es/[N]o/[c]ontinue)`));
			rwts = rwts || 'N';
			if (['Y', 'y'].includes(rwts[0])) {
				console.info(`Deleting «${fn}»...`);
				await fs.unlink(fn);
			} else if (['C', 'c'].includes(rwts[0])) {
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
		let committedBytes = 0;
		if (aria2) {
			try {
				committedBytes = resumeBytes ?? (fsp.existsSync(fn) ? (await fs.stat(fn)).size : 0);
				await this.saveAria2Checkpoint(this.data.offset, committedBytes);
			} catch {
				console.error('Could not prepare the aria2c resume checkpoint.');
				return { ok: false, parts: this.data.parts };
			}
			console.info('Downloader: aria2c');
		}
		// download init part
		if (initSeg && needsInit && !this.data.skipInit) {
			console.info('Download and save init part...');
			try {
				if (aria2) {
					const parts = await downloadAria2Parts([extFn.getURI(initSeg.uri, this.data.baseurl)], aria2);
					committedBytes = await this.commitAria2Parts(parts, 0, committedBytes);
				} else {
					const initDl = await this.downloadPart(segments[0].key ? { ...initSeg, key: segments[0].key } : initSeg, 0, 0);
					await fs.writeFile(fn, initDl.dec, { flag: 'a' });
					await fs.writeFile(`${fn}.resume`, JSON.stringify({ completed: 0, total: this.data.parts.total }));
				}
				console.info('Init part downloaded.');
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
			const end = Math.min(offset + batchSize, segments.length);
			const downloadedSeg = end + this.data.offset;
			const totalSeg = this.data.parts.total;
			if (aria2) {
				try {
					const urls = segments.slice(offset, end).map((segment) => extFn.getURI(segment.uri, this.data.baseurl));
					const parts = await downloadAria2Parts(urls, aria2);
					committedBytes = await this.commitAria2Parts(parts, downloadedSeg, committedBytes);
				} catch (error) {
					console.error(error instanceof Error ? error.message : 'aria2c transfer failed.');
					return { ok: false, parts: this.data.parts };
				}
			} else if (!(await this.downloadNativeBatch(segments, offset, end))) {
				return { ok: false, parts: this.data.parts };
			}
			this.data.parts.completed = downloadedSeg;
			const data = extFn.getDownloadInfo(this.data.dateStart, downloadedSeg, totalSeg, this.data.bytesDownloaded);
			if (!aria2) await fs.writeFile(`${fn}.resume`, JSON.stringify({ completed: downloadedSeg, total: totalSeg }));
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
		// return result
		await fs.unlink(`${fn}.resume`);
		return { ok: true, parts: this.data.parts };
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
		if (getReq().argv.proxyAll) return;
		const safeOptions = await aria2SafeOptions(aria2c);
		if (safeOptions) return { executable: aria2c, safeOptions, concurrency: threads, threads: aria2Threads, retries, timeout };
	}

	private async saveAria2Checkpoint(completed: number, bytes: number): Promise<void> {
		const resume = `${this.data.outputFile}.resume`;
		const temporary = `${resume}.${crypto.randomUUID()}.tmp`;
		try {
			await fs.writeFile(temporary, JSON.stringify({ completed, total: this.data.parts.total, bytes }), { flag: 'wx', mode: 0o600 });
			await fs.rename(temporary, resume);
		} finally {
			await fs.rm(temporary, { force: true }).catch(() => {});
		}
	}

	private async commitAria2Parts(parts: Buffer[], completed: number, committedBytes: number): Promise<number> {
		const file = await fs.open(this.data.outputFile, 'a');
		let bytes = committedBytes;
		try {
			if ((await file.stat()).size !== committedBytes) throw new Error('The media file changed during the aria2c transfer.');
			try {
				for (const part of parts) {
					await file.writeFile(part);
					bytes += part.byteLength;
				}
				await file.sync();
				await this.saveAria2Checkpoint(completed, bytes);
			} catch (error) {
				await file.truncate(committedBytes).catch(() => {});
				throw error;
			}
		} finally {
			await file.close();
		}
		this.data.bytesDownloaded += bytes - committedBytes;
		return bytes;
	}

	private async downloadNativeBatch(segments: Segment[], start: number, end: number): Promise<boolean> {
		const keyRequests = new Map<string, ReturnType<hlsDownload['downloadKey']>>();
		for (let index = start; index < end; index++) {
			const key = segments[index]?.key;
			if (key && !keyRequests.has(key.uri) && !this.data.keys[key.uri]) keyRequests.set(key.uri, this.downloadKey(key, index, this.data.offset));
		}
		try {
			await Promise.all(keyRequests.values());
		} catch (error: any) {
			console.error(`Key ${error.p + 1} download error:\n\t${error.message}`);
			return false;
		}
		const requests = [];
		for (let index = start; index < end; index++) requests.push(this.downloadNativePart(segments[index], index));
		const parts = await Promise.all(requests);
		const errors = parts.filter((part) => part === undefined).length;
		if (errors) {
			console.error(`${errors} parts not downloaded`);
			return false;
		}
		const output = this.data.outputFile;
		for (const part of parts) {
			for (let attempt = 1; attempt <= 3; attempt++) {
				try {
					await fs.writeFile(output, part!, { flag: 'a' });
					break;
				} catch (error) {
					console.error(error);
					console.error(`Unable to write to file '${output}' (Attempt ${attempt}/3)`);
					console.info(`Waiting ${Math.round(this.data.waitTime / 1000)}s before retrying`);
					await new Promise<void>((resolve) => setTimeout(resolve, this.data.waitTime));
					if (attempt === 3) {
						console.error(`Unable to write content to '${output}'.`);
						return false;
					}
				}
			}
		}
		return true;
	}

	private async downloadNativePart(segment: Segment, index: number): Promise<Buffer | undefined> {
		for (let attempt = 1; attempt <= this.data.retries; attempt++) {
			try {
				return (await this.downloadPart(segment, index, this.data.offset)).dec;
			} catch (error: any) {
				const part = error.p + 1 + this.data.offset;
				console.warn(`Retrying part ${part} (${attempt}/${this.data.retries})`);
				if (attempt < this.data.retries) await new Promise((resolve) => setTimeout(resolve, 1000));
				else console.error(`Part ${part} download failed after ${this.data.retries} retries:\n\t${error.message}`);
			}
		}
	}

	async downloadPart(seg: Segment, segIndex: number, segOffset: number) {
		const sURI = extFn.getURI(seg.uri, this.data.baseurl);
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
					...(seg.byterange
						? {
								Range: `bytes=${seg.byterange.offset}-${seg.byterange.offset + seg.byterange.length - 1}`
							}
						: {})
				},
				segOffset,
				false
			);
			if (!part) throw Error();
			// if (this.data.checkPartLength) {
			//   this.data.checkPartLength = false;
			//   console.warn(`Part ${segIndex + segOffset + 1}: can't check parts size!`);
			// }
			if (decipher == undefined) {
				this.data.bytesDownloaded += Buffer.from(part).byteLength;
				return { dec: Buffer.from(part), p };
			}
			dec = decipher.update(Buffer.from(part));
			dec = Buffer.concat([dec, decipher.final()]);
			this.data.bytesDownloaded += dec.byteLength;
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
				const rkey = await extFn.getData(segIndex, kURI, {}, segOffset, true);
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
		const ivs = key.iv ? key.iv : [0, 0, 0, p + 1];
		for (let i = 0; i < ivs.length; i++) {
			iv.writeUInt32BE(ivs[i], i * 4);
		}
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
	getData: async (partIndex: number, uri: string, headers: Record<string, string>, segOffset: number, isKey: boolean) => {
		// get file if uri is local
		if (uri.startsWith('file://')) {
			const buffer = await fs.readFile(url.fileURLToPath(uri));
			return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
		}

		const partReq = await getReq().getData(uri, {
			method: 'GET',
			headers: headers
		});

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
