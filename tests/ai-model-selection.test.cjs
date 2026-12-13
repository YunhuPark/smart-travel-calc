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

test('live currency rates use the same configurable model name', async () => {
  const byDefault = recordingProvider({ response: { text: () => '{"USD":1300}' } });
  const defaultRoute = load(exchangeRatePath, env, byDefault.Provider, transport());
  assert.equal((await defaultRoute.POST(new Request('https://example.test/api/exchange-rate', { method: 'POST' }))).status, 200);
  assert.deepEqual(byDefault.models, ['gemini-3.5-flash-lite']);

  const overridden = recordingProvider({ response: { text: () => '{"USD":1300}' } });
  const overrideRoute = load(exchangeRatePath, { ...env, GEMINI_MODEL: 'gemini-3.5-flash' }, overridden.Provider, transport());
  assert.equal((await overrideRoute.POST(new Request('https://example.test/api/exchange-rate', { method: 'POST' }))).status, 200);
  assert.deepEqual(overridden.models, ['gemini-3.5-flash']);
});
