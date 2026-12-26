import fs from 'fs';
import { console } from './log';
import { workingDir } from './module.cfg-loader';
import path from 'path';
import * as reqModule from './module.fetch';
import Playready from 'node-playready';
import { Widevine, KeyContainer, LicenseType } from 'widevine';

let req: reqModule.Req | undefined;
const getReq = (): reqModule.Req => (req ??= new reqModule.Req());

//read cdm files located in the same directory
let widevine: Widevine | undefined, playready: Playready | undefined;
export let cdm: 'widevine' | 'playready';
export let canDecrypt: boolean;
try {
	const playready_dir = path.join(workingDir, 'playready');

	if (fs.existsSync(playready_dir)) {
		const files_prd = fs.readdirSync(playready_dir);
		const bgroup_file_found = files_prd.find((f) => f.includes('bgroupcert'));
		const zgpriv_file_found = files_prd.find((f) => f.includes('zgpriv'));
		const prd_file_found = files_prd.find((f) => f.endsWith('.prd'));
		try {
			const file_bgroup = path.join(workingDir, 'playready', 'bgroupcert.dat');
			const file_zgpriv = path.join(workingDir, 'playready', 'zgpriv.dat');

			if (bgroup_file_found && zgpriv_file_found) {
				const bgroup_stats = fs.statSync(file_bgroup);
				const zgpriv_stats = fs.statSync(file_zgpriv);

				// Zgpriv is always 32 bytes long
				if (bgroup_stats.isFile() && zgpriv_stats.isFile() && zgpriv_stats.size === 32) {
					const bgroup = fs.readFileSync(file_bgroup);
					const zgpriv = fs.readFileSync(file_zgpriv);

					// Init Playready Client
					playready = Playready.init(bgroup, zgpriv);
				}
			} else if (prd_file_found) {
				const file_prd = path.join(workingDir, 'playready', prd_file_found);
				const prd = fs.readFileSync(file_prd);

				// Init Playready Client with PRD file
				playready = Playready.initPRD(prd);
			}
		} catch (e) {
			console.error('Error loading Playready CDM. For more informations read the readme.');
			console.error(e);
		}
	}

	const widevine_dir = path.join(workingDir, 'widevine');

	if (fs.existsSync(widevine_dir)) {
		const files_wvd = fs.readdirSync(widevine_dir);
		try {
			let identifierBlob: Buffer = Buffer.from([]);
			let privateKey: Buffer = Buffer.from([]);
			let wvd: Buffer = Buffer.from([]);
			let wvdName = '';

			// Searching files for client id blob and private key
			files_wvd.forEach(function (file) {
				const name = JSON.stringify(file);
				const isWvdFile = path.extname(file).toLowerCase() === '.wvd';
				file = path.join(workingDir, 'widevine', file);
				const stats = fs.statSync(file);
				if (stats.size < 1024 * 8 && stats.isFile()) {
					const fileContents = fs.readFileSync(file, { encoding: 'utf8' });
					// Handle client id blob
					if (fileContents.includes('widevine_cdm_version') && fileContents.includes('oem_crypto_security_patch_level') && !fileContents.startsWith('WVD')) {
						identifierBlob = fs.readFileSync(file);
					}
					// Handle private key
					if (
						(fileContents.includes('-----BEGIN RSA PRIVATE KEY-----') && fileContents.includes('-----END RSA PRIVATE KEY-----')) ||
						(fileContents.includes('-----BEGIN PRIVATE KEY-----') && fileContents.includes('-----END PRIVATE KEY-----'))
					) {
						privateKey = fs.readFileSync(file);
					}
					// Handle WVD file
					if (fileContents.startsWith('WVD')) {
						wvd = fs.readFileSync(file);
						wvdName = name;
					} else if (isWvdFile) {
						console.error(`Invalid Widevine device file ${name}: unrecognized WVD format.`);
					}
				} else if (isWvdFile && stats.isFile()) {
					console.error(`Invalid Widevine device file ${name}: exceeds the supported file size limit.`);
				}
			});

			// Error if no client blob but private key
			if (identifierBlob.length === 0 && privateKey.length !== 0 && wvd.length === 0) {
				console.error('Widevine initialization failed, found private key but not the client id blob!');
			}

			// Error if no private key but client blob
			if (identifierBlob.length !== 0 && privateKey.length === 0 && wvd.length === 0) {
				console.error('Widevine initialization failed, found client id blob but not the private key!');
			}

			// Init Widevine Client
			if (identifierBlob.length !== 0 && privateKey.length !== 0) {
				if (wvd.length !== 0) console.warn('Found both a Widevine key pair and a .wvd file. Remove either the key pair or the .wvd file from the widevine folder.');
				widevine = Widevine.init(identifierBlob, privateKey);
			} else if (wvd.length !== 0) {
				try {
					widevine = Widevine.initWVD(wvd);
				} catch {
					console.error(`Invalid or unsupported Widevine device file ${wvdName}: CDM initialization failed.`);
				}
			}
		} catch (e) {
			console.error('Error loading Widevine CDM, malformed client blob or private key.');
		}
	}

	if (widevine) {
		cdm = 'widevine';
		canDecrypt = true;
	} else if (playready) {
		cdm = 'playready';
		canDecrypt = true;
	} else {
		canDecrypt = false;
	}
} catch (e) {
	console.error(e);
	canDecrypt = false;
}

type LicenseFailure = (reason: string) => void;

function licenseRequestFailure(status?: number): string {
	return status === undefined ? 'the license request could not be completed' : `the license server returned HTTP ${status}`;
}

export async function getKeysWVD(
	pssh: string | undefined,
	licenseServer: string,
	authData: Record<string, string>,
	onFailure?: LicenseFailure,
	request?: reqModule.Req
): Promise<KeyContainer[]> {
	if (!pssh || !canDecrypt || !widevine) return [];
	// pssh found in the mpd manifest
	const psshBuffer = Buffer.from(pssh, 'base64');

	// Create a new widevine session
	const session = widevine.createSession(psshBuffer, LicenseType.STREAMING);

	// Request License
	const licReq = await (request ?? getReq()).getData(licenseServer, {
		method: 'POST',
		body: session.generateChallenge(),
		traceHttp: true,
		headers: authData
	});

	if (!licReq.ok || !licReq.res) {
		if (onFailure) onFailure(licenseRequestFailure(licReq.res?.status ?? licReq.error?.res?.status));
		else console.error('License fetch Failed!');
		return [];
	}

	const lic = await licReq.res.arrayBuffer();
	const lictext = new TextDecoder().decode(lic);
	try {
		const json = JSON.parse(lictext);
		return session.parseLicense(Buffer.from(json['license'], 'base64')) as KeyContainer[];
	} catch {
		return session.parseLicense(Buffer.from(new Uint8Array(lic))) as KeyContainer[];
	}
}

/** Request the binary Widevine download license for one owned download session. */
export async function getOfflineKeysWVD(
	pssh: string | undefined,
	licenseServer: string,
	authData: Record<string, string>,
	signal?: AbortSignal,
	onFailure?: LicenseFailure,
	backupServer?: string,
	requestClient?: reqModule.Req
): Promise<KeyContainer[]> {
	const fail = (reason: string): KeyContainer[] => {
		onFailure?.(reason);
		return [];
	};
	if (signal?.aborted) return fail('cancelled');
	if (!pssh) return fail('Widevine manifest data is missing');
	if (!canDecrypt || !widevine) return fail('Widevine CDM is unavailable');
	const client = widevine;
	const limit = 2 * 1024 * 1024;
	const chunks: Uint8Array[] = [];
	const timeout = AbortSignal.timeout(15000);
	const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
	let debug = false;
	let license: Buffer | undefined;
	let failure = 'Widevine rejected the license challenge';
	try {
		const request = requestClient ?? getReq();
		debug = !!request.argv?.debug;
		const headers = Object.fromEntries(Object.entries(authData).filter(([name]) => !['accept', 'content-type'].includes(name.toLowerCase())));
		const requestLicense = async (server: string) => {
			failure = 'Widevine rejected the license challenge';
			const session = client.createSession(Buffer.from(pssh, 'base64'), LicenseType.OFFLINE);
			const challenge = session.generateChallenge();
			failure = 'the license request could not be completed';
			if (debug) console.debug(`[DEBUG] Offline license POST ${server}, ${challenge.byteLength} challenge bytes`);
			const response = await request.getData(server, {
				method: 'POST',
				body: challenge,
				headers: { ...headers, Accept: 'application/octet-stream', 'Content-Type': 'application/octet-stream' },
				requireHttp2: true,
				redirect: 'manual',
				quietDebug: true,
				quietErrors: true,
				skipErrorBody: true,
				signal: requestSignal
			});
			return { session, response };
		};
		let { session, response } = await requestLicense(licenseServer);
		const primary = response.res ?? response.error?.res;
		if (
			backupServer &&
			!requestSignal.aborted &&
			!response.ok &&
			primary &&
			[502, 503, 504].includes(primary.status) &&
			!primary.headers.has('retry-after') &&
			!primary.headers.has('cf-mitigated')
		) {
			await primary.body?.cancel().catch(() => {});
			if (requestSignal.aborted) return fail(signal?.aborted ? 'cancelled' : 'the license request timed out');
			console.info(`Offline license gateway returned HTTP ${primary.status}. Trying the backup proxy.`);
			({ session, response } = await requestLicense(backupServer));
		}
		if (debug && response.res) {
			const { status, statusText, headers } = response.res;
			console.debug(
				`[DEBUG] Offline license HTTP ${status} ${statusText}, Content-Type: ${headers.get('content-type') ?? 'absent'}, ` +
					`Content-Length: ${headers.get('content-length') ?? 'absent'}, Retry-After: ${headers.get('retry-after') ?? 'absent'}`
			);
		}
		if (debug && response.error) console.debug(`[DEBUG] Offline license transport: ${response.error.name}: ${response.error.message}`);
		if (requestSignal.aborted) {
			await response.res?.body?.cancel().catch(() => {});
			return fail(signal?.aborted ? 'cancelled' : 'the license request timed out');
		}
		if (!response.ok || !response.res) {
			await response.res?.body?.cancel().catch(() => {});
			return fail(licenseRequestFailure(response.res?.status ?? response.error?.res?.status));
		}
		const type = response.res?.headers.get('content-type') ?? '';
		if (!response.res.body || !/application\/(?:octet-stream|[^;\s]*protobuf)/i.test(type)) {
			await response.res?.body?.cancel().catch(() => {});
			return fail('the license server did not return a binary license');
		}
		failure = 'the binary license response could not be read';
		const reader = response.res.body.getReader();
		let length = 0;
		try {
			for (;;) {
				const part = await reader.read();
				if (part.done) break;
				length += part.value.byteLength;
				if (length > limit) {
					part.value.fill(0);
					return fail('the binary license exceeded the size limit');
				}
				chunks.push(part.value);
			}
		} finally {
			await reader.cancel().catch(() => {});
			reader.releaseLock();
		}
		if (requestSignal.aborted) return fail(signal?.aborted ? 'cancelled' : 'the license request timed out');
		if (!length) return fail('the binary license response was empty');
		if (debug) console.debug(`[DEBUG] Offline license received ${length} bytes for CDM validation`);
		license = Buffer.concat(chunks, length);
		failure = 'Widevine could not validate the binary license';
		const keys = session.parseLicense(license).filter((item): item is KeyContainer => !!item);
		return keys.length ? keys : fail('the license contained no usable keys');
	} catch (error) {
		if (debug) console.debug(`[DEBUG] Offline license: ${failure}. ${String(error)}`);
		return fail(signal?.aborted ? 'cancelled' : timeout.aborted ? 'the license request timed out' : failure);
	} finally {
		license?.fill(0);
		for (const chunk of chunks) chunk.fill(0);
	}
}

export async function getKeysPRD(
	pssh: string | undefined,
	licenseServer: string,
	authData: Record<string, string>,
	onFailure?: LicenseFailure,
	request?: reqModule.Req
): Promise<KeyContainer[]> {
	if (!pssh || !canDecrypt || !playready) return [];

	// Generate Playready challenge
	const session = playready.generateChallenge(pssh);

	// Fetch license
	const licReq = await (request ?? getReq()).getData(licenseServer, {
		method: 'POST',
		body: session,
		traceHttp: true,
		headers: authData
	});

	if (!licReq.ok || !licReq.res) {
		if (onFailure) onFailure(licenseRequestFailure(licReq.res?.status ?? licReq.error?.res?.status));
		else console.error('License fetch Failed!');
		return [];
	}

	// Parse License and return keys
	try {
		const keys = playready.parseLicense(Buffer.from(await licReq.res.text(), 'utf-8'));
		return keys.map((k) => {
			return {
				kid: k.kid,
				key: k.key
			};
		});
	} catch {
		if (onFailure) onFailure('PlayReady could not parse the license response');
		else console.error('License parsing failed');
		return [];
	}
}
