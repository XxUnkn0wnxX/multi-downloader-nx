import { console } from './log';

export function logStreamParts(role: 'video' | 'audio', count: number, partSize?: number) {
	const label = `Total parts in ${role} stream:`;
	if (partSize && partSize > 0) console.info(label, count, `(${Math.ceil(count / partSize)}*${partSize})`);
	else console.info(label, count);
}

export function logSubtitleDownload(kind: 'Subtitle' | 'Caption' | 'Signs', locale: string) {
	console.info(`Downloading ${kind.toLowerCase()} (${locale})...`);
}

export function logDownloadSkipped() {
	console.info('[Dry-Run] Download Skipped');
}
