const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const { load } = require('./load.cjs');
const validation = load(path.resolve(__dirname, '../src/lib/travel-validation.ts'), {});
const env = { GEMINI_API_KEY: 'synthetic', GEMINI_RATE_MODEL: 'test-model', AI_PUBLIC_MODE: 'true',
  AI_BUDGET_NAMESPACE: 'test', AI_REDIS_REST_URL: 'https://redis.example.test', AI_REDIS_REST_TOKEN: 'synthetic' };
function route(file, reply, freeReply = { rates: { USD: 0.001 } }) {
  class Provider { getGenerativeModel() { return { generateContent: async () => ({ response: { text: () => reply } }) }; } }
  return load(path.resolve(__dirname, `../src/app/api/${file}/route.ts`), env, Provider,
    async (url) => Response.json(url.includes('redis') ? { result: 1 } : freeReply));
}
const request = () => new Request('https://example.test/api', { method: 'POST', body: JSON.stringify({ text: 'receipt' }) });

function freeRoute(transport) {
  class NoPaidProvider { getGenerativeModel() { throw new Error('Paid AI must not run'); } }
  return load(path.resolve(__dirname, '../src/app/api/exchange-rate/route.ts'),
    { PAID_AI_ENABLED: 'false' }, NoPaidProvider, transport);
}

test('default free mode reuses fresh validated cache without another upstream request', async () => {
  let calls = 0;
  const seconds = Math.floor(Date.now() / 1000);
  const r = freeRoute(async () => {
    calls++;
    return Response.json({ rates: { USD: 0.001 }, time_last_update_unix: seconds });
  });
  const first = await (await r.POST(request())).json();
  const second = await (await r.POST(request())).json();
  assert.equal(first.source, 'fallback');
  assert.equal(second.source, 'cache');
  assert.equal(calls, 1);
  assert.equal(second.fetchedAt, seconds * 1000);
});

test('default free mode retains expired data time when provider subsequently fails', async () => {
  const seconds = Math.floor(Date.now() / 1000) - 7200;
  let calls = 0;
  const r = freeRoute(async () => {
    if (++calls > 1) throw new Error('Synthetic upstream outage');
    return Response.json({ rates: { USD: 0.001 }, time_last_update_unix: seconds });
  });
  const first = await (await r.POST(request())).json();
  const response = await r.POST(request());
  assert.equal(response.status, 200);
  const stale = await response.json();
  assert.equal(stale.source, 'stale');
  assert.equal(stale.fetchedAt, seconds * 1000);
  assert.deepEqual(stale.rates, first.rates);
});

test('default free mode without a usable cache keeps provider errors unavailable', async () => {
  for (const transport of [async () => { throw new Error('Synthetic outage'); },
    async () => Response.json({ rates: { USD: 0 } })]) {
    const response = await freeRoute(transport).POST(request());
    assert.equal(response.status, 503);
    assert.equal((await response.json()).rates, undefined);
  }
});

for (const rates of [null, [], {}, { USD: 0 }, { USD: -1 }, { USD: '1300' }, { USD: Infinity }, { usd: 1 }]) {
  test(`invalid rates rejected: ${JSON.stringify(rates)}`, () => assert.equal(validation.isExchangeRates(rates), false));
}
test('AI rates are validated before caching; invalid responses fall back', async () => {
  for (const text of ['{}', '{"USD":-1}', '{"USD":"1300"}', '{"USD":1e400}', '{"USD":0}']) {
    const result = await (await route('exchange-rate', text).POST(request())).json();
    assert.equal(result.source, 'fallback');
    assert.equal(result.rates.USD, 1000);
  }
});
test('free reciprocal overflow and rounding to zero cannot enter the cache', async () => {
  const r = route('exchange-rate', '{}', { rates: { USD: 5e-324, JPY: 1e100 } });
  assert.equal((await r.POST(request())).status, 500);
});
test('free source retains its original data time', async () => {
  const seconds = Math.floor(Date.now() / 1000) - 7200;
  const r = route('exchange-rate', '{}', { rates: { USD: 0.001 }, time_last_update_unix: seconds });
  assert.equal((await (await r.POST(request())).json()).fetchedAt, seconds * 1000);
});
const validReceipt = { summary: '할인 적용', items: [{ place: '쿠폰', amount: -100, currency: 'JPY', category: '할인' }] };
test('receipt accepts negative discounts and zero amounts', async () => {
  for (const amount of [-100, 0, 100.5]) {
    const data = { ...validReceipt, items: [{ ...validReceipt.items[0], amount }] };
    const response = await route('analyze', JSON.stringify(data)).POST(request());
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).data, data);
  }
});
test('receipt rejects missing fields, invalid types and nonfinite JSON numbers', async () => {
  for (const data of [null, [], {}, { summary: 1, items: [] }, { summary: 'ok', items: [null] },
    ...['place', 'amount', 'currency', 'category'].map(key => {
      const item = { ...validReceipt.items[0] }; delete item[key]; return { ...validReceipt, items: [item] };
    }), ...[{ amount: '100' }, { currency: 'yen' }, { category: 1 }, { place: '' }].map(change =>
      ({ ...validReceipt, items: [{ ...validReceipt.items[0], ...change }] }))]) {
    assert.equal((await route('analyze', JSON.stringify(data)).POST(request())).status, 502);
  }
  assert.equal((await route('analyze', JSON.stringify(validReceipt).replace('-100', '1e400')).POST(request())).status, 502);
  for (const amount of [NaN, Infinity, -Infinity]) {
    assert.equal(validation.isReceiptData({ ...validReceipt, items: [{ ...validReceipt.items[0], amount }] }), false);
  }
});
test('currency conversion rejects invalid operands and overflow and keeps discounts', () => {
  const convert = validation.convertAmountToKRW;
  for (const amount of [NaN, Infinity, -Infinity]) assert.equal(convert(amount, 'KRW', null), null);
  assert.equal(convert(1e308, 'USD', { USD: 1000 }), null);
  for (const rate of [0, -1, NaN, Infinity]) assert.equal(convert(10, 'USD', { USD: rate }), null);
  assert.equal(convert(10, 'USD', null), null);
  assert.equal(convert(-10, 'USD', { USD: 1300 }), -13000);
  assert.equal(convert(0, 'KRW', null), 0);
});

async function runHook(cached, response, storageThrows = false) {
  const states = []; let effect; let pending; let stored;
  const source = ts.transpileModule(fs.readFileSync(path.resolve(__dirname, '../src/hooks/useExchangeRates.ts'), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(source, { module, exports: module.exports, console, process: { env: {} },
    require(id) {
      if (id === 'react') return { useState(initial) { const i = states.length; states.push(initial); return [initial, value => { states[i] = value; }]; }, useEffect(fn) { effect = fn; } };
      if (id.includes('ai-session')) return { aiHeaders: () => ({}) };
      if (id.includes('travel-validation')) return validation;
      throw new Error(id);
    },
    localStorage: { getItem() { if (storageThrows) throw new Error('blocked'); return cached; }, setItem(key, value) { if (storageThrows) throw new Error('blocked'); stored = JSON.parse(value); } },
    window: { addEventListener() {}, removeEventListener() {} },
    fetch() { pending = Promise.resolve(response); return pending; },
  });
  module.exports.useExchangeRates(); effect();
  if (pending) { await pending; await new Promise(resolve => setImmediate(resolve)); }
  return { states, stored };
}
test('hook rejects malformed local caches and preserves stale server timestamps', async () => {
  const oldTime = Date.now() - 7200000;
  for (const cached of ['null', '[]', '{}', '{bad', JSON.stringify({ rates: { USD: -1 }, timestamp: Date.now() }),
    JSON.stringify({ rates: { USD: 1000 }, timestamp: Date.now() + 60000 })]) {
    const { states, stored } = await runHook(cached, Response.json({ rates: { USD: 1300 }, fetchedAt: oldTime, source: 'stale' }));
    assert.equal(states[0].USD, 1300); assert.equal(states[1], false); assert.equal(states[3], true);
    assert.equal(stored.timestamp, oldTime);
  }
});
test('hook uses valid fresh cache and retains valid stale cache on invalid API data', async () => {
  const fresh = await runHook(JSON.stringify({ rates: { USD: 1000 }, timestamp: Date.now() }), null);
  assert.equal(fresh.states[0].USD, 1000); assert.equal(fresh.states[1], false);
  const stale = await runHook(JSON.stringify({ rates: { USD: 1000 }, timestamp: Date.now() - 7200000 }), Response.json({ rates: { USD: 0 }, fetchedAt: Date.now() }));
  assert.equal(stale.states[0].USD, 1000); assert.equal(stale.states[3], true); assert.equal(stale.stored, undefined);
});
test('blocked localStorage does not prevent successful network rates', async () => {
  const { states } = await runHook(null, Response.json({ rates: { USD: 1300 }, fetchedAt: Date.now(), source: 'live' }), true);
  assert.equal(states[0].USD, 1300); assert.equal(states[2], null); assert.equal(states[3], false);
});

test('an expired server cache keeps its timestamp after another provider failure', async () => {
  const oldTime = Math.floor(Date.now() / 1000) - 7200;
  const r = route('exchange-rate', '{}', { rates: { USD: 0.001 }, time_last_update_unix: oldTime });
  const first = await (await r.POST(request())).json();
  const second = await (await r.POST(request())).json();
  assert.equal(first.source, 'fallback');
  assert.equal(second.source, 'stale');
  assert.equal(second.fetchedAt, first.fetchedAt);
  assert.deepEqual(second.rates, first.rates);
});
