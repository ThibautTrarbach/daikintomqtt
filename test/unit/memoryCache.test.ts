import assert from 'node:assert/strict';
import {createMemoryCache} from '../../src/modules/memoryCache';

(async () => {
	let now = 1_000_000;
	Date.now = () => now;
	const c = createMemoryCache();
	await c.set('a', 1, 1000);
	now += 999;
	assert.equal(await c.get('a'), 1);
	now += 1;
	assert.equal(await c.get('a'), undefined);
	await c.set('b', {x: 1});
	now += 10 * 86_400_000;
	assert.deepEqual(await c.get('b'), {x: 1});
	assert.equal(await c.del('b'), true);
	assert.equal(await c.del('b'), false);
	assert.equal(await c.get('missing'), undefined);
	console.log('memoryCache tests passed');
})().catch((e) => {
	console.error(e);
	process.exit(1);
});
