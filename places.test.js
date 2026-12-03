const assert = require('node:assert/strict');
const { test } = require('node:test');
const { PlacesClient } = require('./places');

const POINT = { lat: 28.5383, lng: -81.3792, radius: 1500 };

function jsonResponse(body, { ok = true, status = 200 } = {}) {
  return { ok, status, json: async () => body };
}

async function finish(promise, timers) {
  let settled = false;
  let value;
  let error;
  promise.then(
    (resolved) => {
      settled = true;
      value = resolved;
    },
    (rejected) => {
      settled = true;
      error = rejected;
    },
  );

  for (let step = 0; step < 20 && !settled; step += 1) {
    timers.runAll();
    await Promise.resolve();
  }

  if (!settled) {
    throw new Error('Places request did not settle');
  }
  if (error) {
    throw error;
  }
  return value;
}

function installFetch(t, impl) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let calls = 0;
  t.mock.method(global, 'fetch', async (...args) => {
    calls += 1;
    return impl(calls, ...args);
  });
  return () => calls;
}

test('does not retry a page-token INVALID_REQUEST once maxCalls is spent', async (t) => {
  const calls = installFetch(t, () => jsonResponse({ status: 'INVALID_REQUEST', results: [] }));
  const client = new PlacesClient({ apiKey: 'test-key', maxCalls: 1 });
  const result = await finish(
    client.requestNearby({ ...POINT, pageToken: 'page-2' }),
    t.mock.timers,
  );

  assert.equal(calls(), 1);
  assert.equal(client.apiCallsUsed, 1);
  assert.equal(result.limitReached, true);
  assert.deepEqual(result.results, []);
});

test('does not retry an HTTP failure once maxCalls is spent', async (t) => {
  const calls = installFetch(t, () => jsonResponse({}, { ok: false, status: 503 }));
  const client = new PlacesClient({ apiKey: 'test-key', maxCalls: 1 });
  const result = await finish(client.requestNearby(POINT), t.mock.timers);

  assert.equal(calls(), 1);
  assert.equal(client.apiCallsUsed, 1);
  assert.equal(result.limitReached, true);
});

test('keeps earlier pages when the next page would retry past maxCalls', async (t) => {
  const calls = installFetch(t, (_call, url) => {
    if (!String(url).includes('pagetoken=')) {
      return jsonResponse({
        status: 'OK',
        results: [{ place_id: 'place-1' }],
        next_page_token: 'page-2',
      });
    }
    return jsonResponse({ status: 'INVALID_REQUEST', results: [] });
  });
  const client = new PlacesClient({ apiKey: 'test-key', maxCalls: 2 });
  const result = await finish(client.fetchAllNearbyPages(POINT), t.mock.timers);

  assert.equal(calls(), 2);
  assert.equal(client.apiCallsUsed, 2);
  assert.equal(result.limitReached, true);
  assert.deepEqual(result.results.map((place) => place.place_id), ['place-1']);
});

test('follows next_page_token and retries INVALID_REQUEST while budget remains', async (t) => {
  const calls = installFetch(t, (call, url) => {
    if (!String(url).includes('pagetoken=')) {
      return jsonResponse({
        status: 'OK',
        results: [{ place_id: 'place-1' }],
        next_page_token: 'page-2',
      });
    }
    if (call === 2) {
      return jsonResponse({ status: 'INVALID_REQUEST' });
    }
    return jsonResponse({ status: 'OK', results: [{ place_id: 'place-2' }] });
  });
  const client = new PlacesClient({ apiKey: 'test-key', maxCalls: 5 });
  const result = await finish(client.fetchAllNearbyPages(POINT), t.mock.timers);

  assert.equal(calls(), 3);
  assert.equal(client.apiCallsUsed, 3);
  assert.equal(result.limitReached, false);
  assert.deepEqual(result.results.map((place) => place.place_id), ['place-1', 'place-2']);
});

test('throws after the retry limit when the call budget is not exhausted', async (t) => {
  const calls = installFetch(t, () => jsonResponse({}, { ok: false, status: 500 }));
  const client = new PlacesClient({ apiKey: 'test-key', maxCalls: 10 });

  await assert.rejects(
    () => finish(client.requestNearby(POINT), t.mock.timers),
    /HTTP 500/,
  );
  assert.equal(calls(), 3);
  assert.equal(client.apiCallsUsed, 3);
});

test('throws a terminal Places status after retries when the budget remains', async (t) => {
  const calls = installFetch(t, () => jsonResponse({ status: 'REQUEST_DENIED' }));
  const client = new PlacesClient({ apiKey: 'test-key', maxCalls: 10 });

  await assert.rejects(
    () => finish(client.requestNearby(POINT), t.mock.timers),
    /Google Places API error: REQUEST_DENIED/,
  );
  assert.equal(calls(), 3);
  assert.equal(client.apiCallsUsed, 3);
});

test('does not call fetch when the budget is already spent', async (t) => {
  let calls = 0;
  t.mock.method(global, 'fetch', async () => {
    calls += 1;
    return jsonResponse({ status: 'OK', results: [] });
  });

  const client = new PlacesClient({ apiKey: 'test-key', maxCalls: 0 });
  const result = await client.requestNearby(POINT);
  assert.equal(calls, 0);
  assert.equal(result.limitReached, true);
});
