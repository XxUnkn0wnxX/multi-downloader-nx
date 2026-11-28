import * as yamlCfg from './module.cfg-loader';
import * as yargs from './module.app-args';
import { console } from './log';
import { argvC } from './module.app-args';
import { Agent, buildConnector, Pool, ProxyAgent, fetch, RequestInit } from 'undici';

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

	constructor(readOnly = false) {
		const cfg = yamlCfg.loadCfg(readOnly);
		this.argv = yargs.appArgv(cfg.cli, process.env.isGUI ? true : false);
		this.debug = this.argv.debug ?? false;
	}

	async getData(durl: string, params: Partial<RequestInit & CustomParams> = {}): Promise<GetDataResponse> {
		const options: RequestInit = {
			method: params.method ? params.method : 'GET'
		};
		if (params.signal) options.signal = params.signal;
		if (params.headers) {
			options.headers = params.headers;
		}
		if (params.body) {
			options.body = params.body;
		}
		if (params.requireHttp2) {
			if (!URL.canParse(durl) || new URL(durl).protocol !== 'https:') return { ok: false, error: new AuthHttp2RequiredError() };
			options.redirect = params.redirect === 'error' ? 'error' : 'manual';
		} else if (typeof params.redirect == 'string') {
			options.redirect = params.redirect;
		}

		// Proxy Handler
		const mediaHttp1 = params.mediaHttp1 === true && options.method === 'GET' && !params.requireHttp2;
		let dispatcher: Agent | ProxyAgent = directAgent;
		const validProxy = this.argv.proxy ? this.isValidProxyUrl(this.argv.proxy) : false;
		if ((params.useProxy || this.argv.proxyAll) && this.argv.proxy && validProxy) {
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
		if (this.debug && !params.quietDebug) {
			console.debug('[DEBUG] FETCH OPTIONS:');
			console.debug(options);
		}

		let receivedResponse: Awaited<ReturnType<typeof fetch>> | undefined;
		const logRequestErrors = !params.quietDebug && (!params.quietErrors || this.debug);
		try {
			const res = await fetch(durl, { ...options, dispatcher });
			receivedResponse = res;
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
