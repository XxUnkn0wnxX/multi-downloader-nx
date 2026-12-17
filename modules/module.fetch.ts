import { AsyncLocalStorage } from 'node:async_hooks';
import * as yamlCfg from './module.cfg-loader';
import * as yargs from './module.app-args';
import { console } from './log';
import { argvC } from './module.app-args';
import { Agent, buildConnector, Headers, Pool, ProxyAgent, fetch, RequestInit } from 'undici';

const directAgent = new Agent({ connections: 16, connect: { preferH2: true }, allowH2: true });

class AuthHttp2RequiredError extends Error {
	override name = 'AuthHttp2RequiredError';
	constructor() {
		super('Crunchyroll authentication requires an HTTPS connection that negotiates HTTP/2.');
	}
}

function requireHttp2(connect: buildConnector.connector): buildConnector.connector {
	return (options, callback) => {
		if (options.protocol !== 'https:') return callback(new AuthHttp2RequiredError(), null);
		connect(options, (error, socket) => {
			if (error) return callback(error, null);
			if (!('alpnProtocol' in socket) || socket.alpnProtocol !== 'h2') {
				socket.destroy();
				return callback(new AuthHttp2RequiredError(), null);
			}
			callback(null, socket);
		});
	};
}

// ProxyAgent supplies the origin TLS connector after CONNECT. Check that socket, not the proxy hop.
const authPool: NonNullable<Agent.Options['factory']> = (origin, options) => {
	const poolOptions = options as Pool.Options;
	const connect = typeof poolOptions.connect === 'function' ? poolOptions.connect : buildConnector({ allowH2: true, preferH2: true });
	return new Pool(origin, { ...poolOptions, allowH2: true, connect: requireHttp2(connect) });
};

let authAgent: Agent | undefined;
let mediaHttp1Agent: Agent | undefined;
let traceSequence = 0;

// A programmatic download can override the CLI mode. Concurrent calls must not change each other's logs.
export const requestPreview = new AsyncLocalStorage<boolean>();

function traceDestination(address: string): string {
	const url = URL.parse(address);
	if (!url || !['http:', 'https:'].includes(url.protocol)) return '(invalid HTTP URL)';
	const pathname = url.pathname
		.replace(/(\/v1\/token\/[^/]+\/)[^/]+/i, '$1[redacted]')
		.replace(/(\/subscriptions\/)[^/]+(?=\/)/i, '$1[redacted]')
		.replace(/(\/v2\/subscribe\/)[^/]+\/[^/]+/i, '$1[redacted]/[redacted]');
	const resolution = url.searchParams.get('resolution');
	return `${url.origin}${pathname}${resolution && /^\d{1,4}$/.test(resolution) ? `?resolution=${resolution}` : ''}${url.search ? ' [query values omitted]' : ''}`;
}

export function startHttpTrace(method: string, address: string, transport: string, options?: RequestInit, fullUrl = false, dryRun = false): (result: string) => void {
	const tag = `${dryRun ? '[Dry-Run] ' : ''}[HTTP #${++traceSequence}]`;
	const started = performance.now();
	let fields = '';
	if (options?.headers) {
		try {
			const headers = new Headers(options.headers);
			const names = [...headers.keys()].join(', ');
			const range = headers.get('range');
			const userAgent = headers.get('user-agent');
			if (names) fields += `; headers: ${names}`;
			if (userAgent) fields += `; user-agent: ${userAgent}`;
			if (range && /^bytes=[\d,-]+$/.test(range)) fields += `; range: ${range}`;
		} catch {
			fields += '; headers could not be listed';
		}
	}
	const body = options?.body;
	if (typeof body === 'string') fields += `; body: ${Buffer.byteLength(body)} bytes`;
	else if (ArrayBuffer.isView(body) || body instanceof ArrayBuffer) fields += `; body: ${body.byteLength} bytes`;
	else if (body) fields += '; body provided';
	console.debug(`${tag} → ${method.toUpperCase()} ${fullUrl ? address : traceDestination(address)} (${transport}${fields})`);
	return (result) => console.debug(`${tag} ← ${result} (${Math.round(performance.now() - started)} ms)`);
}

export type FetchParams = Partial<RequestInit & CustomParams>;

export type Params = {
	method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
	headers?: Record<string, string>;
	body?: BodyInit | undefined;
	binary?: boolean;
	followRedirect?: 'follow' | 'error' | 'manual';
};

type CustomParams = {
	useProxy: boolean;
	requireHttp2?: boolean;
	mediaHttp1?: boolean;
	quietErrors?: boolean;
	onResponse?: (response: Response) => void;
	skipErrorBody?: boolean;
	deferErrorBody?: boolean;
	quietDebug?: boolean;
	// Allow the options dump without changing quietDebug's suppression of provider errors.
	debugMethodAndHeaders?: boolean;
	traceHttp?: boolean;
};

type GetDataResponse = {
	ok: boolean;
	res?: Response;
	headers?: Record<string, string>;
	error?: {
		name: string;
	} & TypeError & {
			res?: Response;
		};
};

// function hasDisplay(): boolean {
// 	if (process.platform === 'linux') {
// 		return !!process.env.DISPLAY || !!process.env.WAYLAND_DISPLAY;
// 	}
// 	// Win and Mac true by default
// 	return true;
// }

// req
export class Req {
	private debug: boolean;
	public argv: typeof argvC;

	constructor(readOnly = false, service?: 'crunchy' | 'hidive' | 'adn') {
		const cfg = yamlCfg.loadCfg(readOnly);
		this.argv = yargs.appArgv(cfg.cli, process.env.isGUI === 'true', service);
		this.debug = this.argv.debug ?? false;
	}
	get experimentalHttpTrace(): boolean {
		return this.debug && this.argv.service === 'crunchy' && this.argv.offlineLic === true;
	}

	async getData(durl: string, params: Partial<RequestInit & CustomParams> = {}): Promise<GetDataResponse> {
		const method = params.method || 'GET';
		const dryRun = requestPreview.getStore() ?? this.argv.dryRun;
		// Explicit false keeps routine bulk-transfer requests on the regular debug path.
		const traceHttp = (this.experimentalHttpTrace && params.traceHttp !== false) || (this.debug && params.traceHttp === true);
		const options: RequestInit = { method };
		if (params.signal) options.signal = params.signal;
		if (params.headers) {
			options.headers = params.headers;
		}
		if (params.body) {
			options.body = params.body;
		}
		if (params.requireHttp2) {
			if (!URL.canParse(durl) || new URL(durl).protocol !== 'https:') {
				if (traceHttp && dryRun) console.debug('[Dry-Run] Request blocked before dispatch: HTTPS required');
				else if (traceHttp) startHttpTrace(method, durl, 'HTTP/2 required', options, params.traceHttp)('blocked before dispatch: HTTPS required');
				return { ok: false, error: new AuthHttp2RequiredError() };
			}
			options.redirect = params.redirect === 'error' ? 'error' : 'manual';
		} else if (typeof params.redirect == 'string') {
			options.redirect = params.redirect;
		}

		// Proxy Handler
		const mediaHttp1 = params.mediaHttp1 === true && options.method === 'GET' && !params.requireHttp2;
		let dispatcher: Agent | ProxyAgent = directAgent;
		const validProxy = this.argv.proxy ? this.isValidProxyUrl(this.argv.proxy) : false;
		const useProxy = Boolean((params.useProxy || this.argv.proxyAll) && this.argv.proxy && validProxy);
		if (useProxy) {
			dispatcher = new ProxyAgent({
				uri: this.argv.proxy,
				connections: 16,
				allowH2: !mediaHttp1,
				...(params.requireHttp2 ? { factory: authPool } : {}),
				requestTls: { allowH2: !mediaHttp1, preferH2: !mediaHttp1 }
			});
		} else {
			if ((params.useProxy || this.argv.proxyAll) && this.argv.proxy && !validProxy) console.warn('[Fetch] Provided invalid Proxy URL, not proxying traffic.');
			if (params.requireHttp2) dispatcher = authAgent ??= new Agent({ connections: 16, allowH2: true, factory: authPool });
			else if (mediaHttp1) dispatcher = mediaHttp1Agent ??= new Agent({ connections: 16, allowH2: false, connect: { allowH2: false } });
		}

		// Debug
		const trace = traceHttp
			? startHttpTrace(
					method,
					durl,
					`${params.requireHttp2 ? 'HTTP/2 required' : mediaHttp1 ? 'HTTP/1.1 media' : 'HTTP/2 preferred'}, ${useProxy ? 'proxy' : 'direct'}`,
					options,
					params.traceHttp,
					dryRun
				)
			: undefined;
		if (this.debug && (!params.quietDebug || params.debugMethodAndHeaders)) {
			console.debug(dryRun ? '[Dry-Run] FETCH OPTIONS:' : '[DEBUG] FETCH OPTIONS:');
			console.debug(params.debugMethodAndHeaders ? { method, headers: options.headers } : options);
		}

		let receivedResponse: Awaited<ReturnType<typeof fetch>> | undefined;
		const logRequestErrors = !params.quietDebug && (!params.quietErrors || this.debug);
		try {
			const res = await fetch(durl, { ...options, dispatcher });
			receivedResponse = res;
			if (trace) {
				const fields = ['content-type', 'content-length', 'content-range', 'retry-after', 'cf-mitigated'].flatMap((name) => {
					const value = res.headers.get(name);
					return value ? [`${name}: ${value}`] : [];
				});
				trace(`HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''}${res.redirected ? ' (redirected)' : ''}${fields.length ? `; ${fields.join('; ')}` : ''}`);
			}
			params.onResponse?.(res as any);
			if (res.status === 429 && params.deferErrorBody) return { ok: false, res: res as any, headers: params.headers as Record<string, string> };
			if (!res.ok && params.skipErrorBody) {
				try {
					await res.body?.cancel();
				} catch {
					/* Keep the HTTP status on disposal failure. */
				}
				return { ok: false, res: res as any, headers: params.headers as Record<string, string> };
			}
			if (!res.ok) {
				if (logRequestErrors) console.error(`${res.status}: ${res.statusText}`);
				const body = await res.clone().text();
				const docTitle = body.match(/<title>(.*)<\/title>/);
				if (body && docTitle) {
					// if (docTitle[1] === 'Just a moment...' && durl.includes('crunchyroll') && hasDisplay()) {
					// 	console.warn('Cloudflare triggered, trying to get cookies...');

					// 	const { page } = await connect({
					// 		headless: false,
					// 		turnstile: true
					// 	});

					// 	await page.goto('https://www.crunchyroll.com/', {
					// 		waitUntil: 'networkidle2'
					// 	});

					// 	await page.waitForRequest('https://www.crunchyroll.com/auth/v1/token');

					// 	const cookies = await page.cookies();

					// 	await page.close();

					// 	params.headers = {
					// 		...params.headers,
					// 		Cookie: cookies.map((c) => `${c.name}=${c.value}`).join('; '),
					// 		'Set-Cookie': cookies.map((c) => `${c.name}=${c.value}`).join('; ')
					// 	};

					// 	(params as any).headers['User-Agent'] = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36';

					// 	return await this.getData(durl, params);
					// } else {
					// 	console.error(docTitle[1]);
					// }

					if (logRequestErrors) console.error(docTitle[1]);
				} else {
					if (logRequestErrors) console.error(body);
				}
			}
			return {
				ok: res.ok,
				res: res as any,
				headers: params.headers as Record<string, string>
			};
		} catch (_error) {
			const cause = (_error as { cause?: unknown })?.cause;
			if (trace) {
				const error = _error as { name?: string; code?: unknown };
				const code = (cause as { code?: unknown } | undefined)?.code ?? error?.code;
				const detail = typeof code === 'string' && /^[A-Z0-9_]{1,64}$/.test(code) ? ` (${code})` : '';
				const stage = receivedResponse ? 'response handling' : 'request';
				trace(`${stage} failed: ${cause instanceof AuthHttp2RequiredError ? cause.message : (error?.name ?? 'unknown error')}${detail}`);
			}
			if (params.requireHttp2 && cause instanceof AuthHttp2RequiredError) {
				if (logRequestErrors) console.error(cause.message);
				return { ok: false, error: cause };
			}
			const error = _error as {
				name: string;
			} & TypeError & {
					res: Response;
				};
			if (logRequestErrors) {
				if (error.res && error.res.status && error.res.statusText) {
					console.error(`${error.name} ${error.res.status}: ${error.res.statusText}`);
				} else {
					console.error(`${error.name}: ${error.res?.statusText || error.message}`);
				}
			}
			if (error.res && !receivedResponse) {
				try {
					const body = await error.res.clone().text();
					const docTitle = body.match(/<title>(.*)<\/title>/);
					if (body && docTitle && logRequestErrors) console.error(docTitle[1]);
				} catch {
					// Preserve the response even if its error body cannot be read.
				}
			}
			return {
				ok: false,
				res: (receivedResponse ?? error.res) as any,
				headers: params.headers as Record<string, string>,
				error
			};
		}
	}

	private isValidProxyUrl(proxyUrl: string): boolean {
		try {
			if (!proxyUrl.match(/^(https?|socks4|socks5):\/\//)) {
				return false;
			}

			const url = new URL(proxyUrl);

			if (!url.hostname) return false;

			if (!['http:', 'https:'].includes(url.protocol)) {
				return false;
			}

			if (url.port && (!/^\d+$/.test(url.port) || Number(url.port) < 1 || Number(url.port) > 65535)) {
				return false;
			}

			return true;
		} catch {
			return false;
		}
	}
}
