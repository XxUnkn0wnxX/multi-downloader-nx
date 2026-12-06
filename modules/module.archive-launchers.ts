import fs from 'fs';
import path from 'path';

export function copyTerminalLaunchers(sourceRoot: string, destination: string): void {
	for (const name of ['open-powershell-here.bat', 'open-here-linux.sh', 'open-here-macos.command']) {
		const target = path.join(destination, name);
		fs.copyFileSync(path.join(sourceRoot, 'modules', name), target);
		if (process.platform !== 'win32' && name !== 'open-powershell-here.bat') fs.chmodSync(target, 0o755);
	}
}
