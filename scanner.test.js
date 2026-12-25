const assert = require('node:assert/strict');
const { test } = require('node:test');
const { processScanResults } = require('./scanner');

test('retries inserting a batch after insertBusinesses fails', async () => {
  const seenPlaceIds = new Set();
  const results = [{ place_id: 'place-1' }, { place_id: 'place-2' }];
  const insertCalls = [];

  await assert.rejects(
    () =>
      processScanResults(results, seenPlaceIds, async (batch) => {
        insertCalls.push(batch.map((place) => place.place_id));
        throw new Error('transient PostgreSQL error');
      }),
    /transient PostgreSQL error/,
  );

  assert.equal(seenPlaceIds.size, 0);
  assert.deepEqual(insertCalls, [['place-1', 'place-2']]);

  const retry = await processScanResults(results, seenPlaceIds, async (batch) => {
    insertCalls.push(batch.map((place) => place.place_id));
    return { insertedCount: batch.length };
  });

  assert.equal(retry.insertedCount, 2);
  assert.deepEqual([...seenPlaceIds].sort(), ['place-1', 'place-2']);
  assert.deepEqual(insertCalls, [
    ['place-1', 'place-2'],
    ['place-1', 'place-2'],
  ]);
});

test('skips overlapping place_ids after a successful insert even when insertedCount is 0', async () => {
  const seenPlaceIds = new Set();
  const firstResults = [{ place_id: 'place-1' }, { place_id: 'place-2' }];
  const overlappingResults = [{ place_id: 'place-2' }, { place_id: 'place-3' }];
  const insertCalls = [];

  const first = await processScanResults(firstResults, seenPlaceIds, async (batch) => {
    insertCalls.push(batch.map((place) => place.place_id));
    return { insertedCount: 0 };
  });

  assert.equal(first.insertedCount, 0);
  assert.deepEqual([...seenPlaceIds].sort(), ['place-1', 'place-2']);

  const second = await processScanResults(overlappingResults, seenPlaceIds, async (batch) => {
    insertCalls.push(batch.map((place) => place.place_id));
    return { insertedCount: batch.length };
  });

  assert.equal(second.insertedCount, 1);
  assert.deepEqual(second.newResults.map((place) => place.place_id), ['place-3']);
  assert.deepEqual([...seenPlaceIds].sort(), ['place-1', 'place-2', 'place-3']);
  assert.deepEqual(insertCalls, [['place-1', 'place-2'], ['place-3']]);
});

test('deduplicates place_ids in one scan and ignores entries missing place_id', async () => {
  const seenPlaceIds = new Set();
  const results = [
    { place_id: 'place-1', name: 'Cafe' },
    { place_id: 'place-1', name: 'Cafe duplicate' },
    { name: 'Missing id' },
    { place_id: '', name: 'Empty id' },
    { place_id: 'place-2', name: 'Bakery' },
  ];
  const insertCalls = [];

  const processed = await processScanResults(results, seenPlaceIds, async (batch) => {
    insertCalls.push(batch.map((place) => place.place_id));
    return { insertedCount: batch.length };
  });

  assert.deepEqual(insertCalls, [['place-1', 'place-2']]);
  assert.deepEqual(
    processed.newResults.map((place) => place.place_id),
    ['place-1', 'place-2'],
  );
  assert.deepEqual([...seenPlaceIds].sort(), ['place-1', 'place-2']);
});
