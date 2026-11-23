// Runs every test/unit/*.test.{ts,js} file in its own process (each test is a standalone script).
// *.test.ts run through ts-node; *.test.js load compiled code from dist/ (run `npm run build` first).
// Usage: node scripts/run-unit-tests.mjs [name-filter]

import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const unitDir = join(root, 'test', 'unit');
const filter = process.argv[2] ?? '';

const files = readdirSync(unitDir)
	.filter((f) => /\.test\.(ts|js)$/.test(f) && f.includes(filter))
	.sort();

if (files.length === 0) {
	console.error(`No unit test matches "${filter}"`);
	process.exit(1);
}

const failures = [];
for (const file of files) {
	const args = file.endsWith('.ts') ? ['-r', 'ts-node/register', join(unitDir, file)] : [join(unitDir, file)];
	const started = Date.now();
	const result = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8' });
	const seconds = ((Date.now() - started) / 1000).toFixed(1);
	if (result.status === 0) {
		console.log(`PASS ${file} (${seconds}s)`);
	} else {
		failures.push(file);
		console.log(`FAIL ${file} (${seconds}s, exit ${result.status})`);
		process.stdout.write(result.stdout ?? '');
		process.stderr.write(result.stderr ?? '');
	}
}

console.log(`\n${files.length - failures.length}/${files.length} unit test file(s) passed`);
if (failures.length > 0) {
	console.error(`Failed: ${failures.join(', ')}`);
	process.exit(1);
}
