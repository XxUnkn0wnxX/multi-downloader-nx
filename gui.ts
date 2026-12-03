process.env.isGUI = 'true';

void (async () => {
	const { ensureDataRoot } = await import('./modules/module.working-dir');
	try {
		ensureDataRoot();
	} catch {
		process.exitCode = 1;
		return;
	}
	await import('./gui/server/index');
})();
