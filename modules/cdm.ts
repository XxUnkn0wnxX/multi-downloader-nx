import fs from 'fs';
import { console } from './log';
import { workingDir } from './module.cfg-loader';
import path from 'path';
import * as reqModule from './module.fetch';
import Playready from 'node-playready';
import { Widevine, KeyContainer, LicenseType } from 'widevine';

let req: reqModule.Req | undefined;
const getReq = (): reqModule.Req => (req ??= new reqModule.Req());

const widevinePairs = [
	['client_id.bin', 'private_key.pem'],
	['device_client_id_blob', 'device_private_key']
];

function loadWidevine(dir: string): Widevine | undefined {
	// Resolve a single device by name before reading any file contents.
	const files = fs.readdirSync(dir).flatMap((name) => {
		const lower = name.toLowerCase();
		if (name.startsWith('.') || (!lower.endsWith('.wvd') && !widevinePairs.some((pair) => pair.includes(lower)))) return [];
		const file = path.join(dir, name);
		const stats = fs.lstatSync(file);
		return stats.isFile() ? [{ name, lower, file, size: stats.size }] : [];
	});
	const devices = files.filter(({ lower }) => lower.endsWith('.wvd'));
	const pairs = widevinePairs.map(([id, key]) => ({
		ids: files.filter(({ lower }) => lower === id),
		keys: files.filter(({ lower }) => lower === key)
	}));
	const complete = pairs.filter(({ ids, keys }) => ids.length && keys.length);
	if (devices.length + complete.length > 1 || complete.some(({ ids, keys }) => ids.length > 1 || keys.length > 1)) {
		console.warn('Multiple Widevine devices found. Skipping Widevine. Keep only one matching key pair or one .wvd file in the widevine folder.');
		return;
	}

	const limit = 8 * 1024;
	if (devices.length) {
		const device = devices[0];
		const name = JSON.stringify(device.name);
		if (device.size >= limit) {
			console.error(`Invalid Widevine device file ${name}: exceeds the supported file size limit.`);
			return;
		}
		const wvd = fs.readFileSync(device.file);
		if (wvd.toString('utf8', 0, 3) !== 'WVD') {
			console.error(`Invalid Widevine device file ${name}: unrecognized WVD format.`);
			return;
		}
		try {
			return Widevine.initWVD(wvd);
		} catch {
			console.error(`Invalid or unsupported Widevine device file ${name}: CDM initialization failed.`);
			return;
		}
	}

	if (!complete.length) {
		if (files.length) console.error('Incomplete Widevine key pair. Supply the client ID and private key with matching filenames.');
		return;
	}
	const id = complete[0].ids[0];
	const key = complete[0].keys[0];
	if (id.size >= limit || key.size >= limit) {
		console.error('Invalid Widevine key pair. A file exceeds the supported size limit.');
		return;
	}
	const blob = fs.readFileSync(id.file);
	const privateKey = fs.readFileSync(key.file);
	const pem = privateKey.toString('utf8');
	const validKey = ['RSA PRIVATE KEY', 'PRIVATE KEY'].some((label) => pem.includes(`-----BEGIN ${label}-----`) && pem.includes(`-----END ${label}-----`));
	const validBlob = blob.includes('widevine_cdm_version') && blob.includes('oem_crypto_security_patch_level') && blob.toString('utf8', 0, 3) !== 'WVD';
	if (!validKey || !validBlob) {
		console.error('Error loading Widevine CDM, malformed client blob or private key.');
		return;
	}
	try {
		return Widevine.init(blob, privateKey);
	} catch {
		console.error('Invalid or unsupported Widevine key pair. CDM initialization failed.');
		return;
	}
}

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
		try {
			widevine = loadWidevine(widevine_dir);
		} catch {
			console.error('Error loading Widevine CDM. Check the device files and folder permissions.');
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
