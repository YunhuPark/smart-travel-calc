const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { load } = require('./load.cjs');

const analyzePath = path.resolve(__dirname, '../src/app/api/analyze/route.ts');
const exchangeRatePath = path.resolve(__dirname, '../src/app/api/exchange-rate/route.ts');
const receipt = { response: { text: () => JSON.stringify({ items: [], summary: 'ok' }) } };
const env = {
  GEMINI_API_KEY: 'synthetic-key', PAID_AI_ENABLED: 'true', AI_PUBLIC_MODE: 'true',
  AI_BUDGET_NAMESPACE: 'traveldutch', AI_DAILY_CALL_LIMIT: '20',
  AI_REDIS_REST_URL: 'https://redis.example.test', AI_REDIS_REST_TOKEN: 'synthetic-redis',
};

function recordingProvider(reply) {
  const models = [];
  class Provider {
    getGenerativeModel(options) {
      models.push(options.model);
      return { generateContent: async () => { if (!reply) throw new Error('must not call provider'); return reply; } };
    }
  }
  return { Provider, models };
}

function transport(commands = []) {
  return async (url, options) => {
    if (options && options.body) commands.push(JSON.parse(options.body));
    return Response.json({ result: 1 });
  };
}

test('receipt analysis defaults to the current lite model and allows GEMINI_MODEL override', async () => {
  const fallback = recordingProvider(receipt);
  const defaultRoute = load(analyzePath, env, fallback.Provider, transport());
  assert.equal((await defaultRoute.POST(new Request('https://example.test/api/analyze', {
    method: 'POST', body: JSON.stringify({ text: 'coffee 100 KRW' }),
  }))).status, 200);
  assert.deepEqual(fallback.models, ['gemini-3.5-flash-lite']);

  const overridden = recordingProvider(receipt);
  const overrideRoute = load(analyzePath, { ...env, GEMINI_MODEL: 'gemini-3.5-flash' }, overridden.Provider, transport());
  assert.equal((await overrideRoute.POST(new Request('https://example.test/api/analyze', {
    method: 'POST', body: JSON.stringify({ text: 'coffee 100 KRW' }),
  }))).status, 200);
  assert.deepEqual(overridden.models, ['gemini-3.5-flash']);
});

test('a single configured model reserves one provider attempt against the daily budget', async () => {
  const provider = recordingProvider(receipt);
  const commands = [];
  const route = load(analyzePath, env, provider.Provider, transport(commands));
  await route.POST(new Request('https://example.test/api/analyze', {
    method: 'POST', body: JSON.stringify({ text: 'coffee 100 KRW' }),
  }));
  assert.equal(commands[0][0], 'EVAL');
  assert.equal(commands[0][8], 1);
  assert.equal(commands[0][9], 20);
});

test('currency rates stay on the free source until GEMINI_RATE_MODEL names a model', async () => {
  const freeProvider = recordingProvider({ response: { text: () => '{"USD":1300}' } });
  const freeCommands = [];
  const freeRoute = load(exchangeRatePath, env, freeProvider.Provider, async (url, options) => {
    if (options && options.body) {
      freeCommands.push(JSON.parse(options.body));
      return Response.json({ result: 1 });
    }
    assert.equal(url, 'https://open.er-api.com/v6/latest/KRW');
    return Response.json({ rates: { KRW: 1, USD: 0.001 } });
  });
  const freeResult = await freeRoute.POST(new Request('https://example.test/api/exchange-rate', { method: 'POST' }));
  assert.equal(freeResult.status, 200);
  const freeData = await freeResult.json();
  assert.equal(freeData.source, 'fallback');
  assert.equal(freeData.rates.USD, 1000);
  assert.deepEqual(freeProvider.models, []);
  assert.deepEqual(freeCommands, [], 'fallback must not reserve any paid budget');

  const paidProvider = recordingProvider({ response: { text: () => '{"USD":1300}' } });
  const paidRoute = load(exchangeRatePath, { ...env, GEMINI_RATE_MODEL: 'gemini-3.5-flash' }, paidProvider.Provider, async (url, options) => {
    if (options && options.body) return Response.json({ result: 1 });
    throw new Error(`free source must only be a fallback here: ${url}`);
  });
  const paidResult = await paidRoute.POST(new Request('https://example.test/api/exchange-rate', { method: 'POST' }));
  assert.equal(paidResult.status, 200);
  const paidData = await paidResult.json();
  assert.equal(paidData.source, 'live');
  assert.equal(paidData.rates.USD, 1300);
  assert.deepEqual(paidProvider.models, ['gemini-3.5-flash']);
});
