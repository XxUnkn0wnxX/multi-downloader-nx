import { DOMParser } from '@xmldom/xmldom';
import type { PlaylistItem } from './module.transform-mpd';

export function offlineHidiveTier(quality = 0) {
	if (quality === 1) return 'LOW';
	if (quality === 2) return 'MEDIUM';
	return 'HIGH';
}

export function hidiveOfflineUrl(value: unknown, host: string, pathname?: string) {
	const url = typeof value === 'string' ? URL.parse(value) : null;
	return url?.origin === `https://${host}` && !url.username && !url.password && (!pathname || url.pathname === pathname) ? url : undefined;
}

export function hidiveOfflineKeyIds(mpd: string) {
	const doc = new DOMParser().parseFromString(mpd, 'application/xml');
	const children = (name: string) => Array.from(doc.getElementsByTagNameNS('*', name));
	const ids = new Set<string>();
	for (const node of children('ContentProtection')) {
		for (const attribute of Array.from(node.attributes)) {
			if (attribute.localName !== 'default_KID') continue;
			for (const kid of attribute.value.toLowerCase().split(/\s+/)) {
				if (/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/.test(kid)) ids.add(kid);
			}
		}
	}
	for (const node of children('pssh')) {
		const box = Buffer.from(node.textContent?.trim() ?? '', 'base64');
		if (box.length < 36 || box.readUInt32BE(0) !== box.length || box.toString('ascii', 4, 8) !== 'pssh' || box[8] !== 1) continue;
		const count = box.readUInt32BE(28);
		const end = 32 + count * 16;
		if (end + 4 > box.length || end + 4 + box.readUInt32BE(end) !== box.length) continue;
		for (let offset = 32; offset < end; offset += 16) {
			ids.add(box.toString('hex', offset, offset + 16).replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5'));
		}
	}
	return [...ids];
}

/** A matching duration alone cannot establish that two offline dubs use the same edit. */
export function sameHidiveOfflineVideo(a: PlaylistItem, b: PlaylistItem): boolean {
	const asset = (uri: string) => {
		const url = hidiveOfflineUrl(uri, 'dve-streams.akamaized.net');
		return url && `${url.pathname}${url.search}`;
	};
	const sameRange = (left: { length: number; offset: number } | undefined, right: typeof left) => left?.length === right?.length && left?.offset === right?.offset;
	return (
		a.segments.length > 0 &&
		a.segments.length === b.segments.length &&
		a.segments.every((segment, index) => {
			const other = b.segments[index];
			return (
				!!asset(segment.uri) &&
				asset(segment.uri) === asset(other.uri) &&
				!!asset(segment.map?.uri) &&
				asset(segment.map.uri) === asset(other.map?.uri) &&
				segment.duration === other.duration &&
				segment.timeline === other.timeline &&
				segment.presentationTime === other.presentationTime &&
				sameRange(segment.byterange, other.byterange) &&
				sameRange(segment.map.byterange, other.map?.byterange)
			);
		})
	);
}
