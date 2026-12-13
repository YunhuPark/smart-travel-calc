const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { load } = require('./load.cjs');

const analyzePath = path.resolve(__dirname, '../src/app/api/analyze/route.ts');
const exchangeRatePath = path.resolve(__dirname, '../src/app/api/exchange-rate/route.ts');
const receipt = { response: { text: () => JSON.stringify({ items: [], summary: 'ok' }) } };
const publicEnv = {
  GEMINI_API_KEY: 'synthetic-key', PAID_AI_ENABLED: 'true', AI_PUBLIC_MODE: 'true',
  AI_BUDGET_NAMESPACE: 'traveldutch', AI_DAILY_CALL_LIMIT: '60',
  TRAVELDUTCH_REDIS_KV_REST_API_URL: 'https://redis.example.test',
  TRAVELDUTCH_REDIS_KV_REST_API_TOKEN: 'synthetic-redis',
};

test('public mode analyzes a receipt for a token-less request through the Upstash env names', async () => {
  let providerCalls = 0;
  const commands = [];
  class Provider {
    getGenerativeModel() {
      return { generateContent: async () => { providerCalls++; return receipt; } };
    }
  }
  const route = load(analyzePath, publicEnv, Provider, async (url, options) => {
    commands.push({ url, authorization: options.headers.Authorization });
    return Response.json({ result: 1 });
  });
  const result = await route.POST(new Request('https://example.test/api/analyze', {
    method: 'POST', body: JSON.stringify({ text: 'coffee 100 KRW' }),
  }));
  assert.equal(result.status, 200);
  assert.deepEqual((await result.json()).data, { items: [], summary: 'ok' });
  assert.equal(providerCalls, 1);
  assert.equal(commands[0].url, 'https://redis.example.test');
  assert.equal(commands[0].authorization, 'Bearer synthetic-redis');
});

test('public mode serves free currency rates without an operator code or a paid call', async () => {
  let providerCalls = 0;
  class Provider {
    getGenerativeModel() {
      providerCalls++;
      throw new Error('currency fallback must not call Gemini');
    }
  }
  const route = load(exchangeRatePath, publicEnv, Provider, async (url) => {
    assert.equal(url, 'https://open.er-api.com/v6/latest/KRW');
    return Response.json({ rates: { KRW: 1, USD: 0.001, JPY: 0.1 } });
  });
  const result = await route.POST(new Request('https://example.test/api/exchange-rate', { method: 'POST' }));
  assert.equal(result.status, 200);
  const data = await result.json();
  assert.equal(data.source, 'fallback');
  assert.equal(data.rates.USD, 1000);
  assert.equal(providerCalls, 0);
});

test('without AI_PUBLIC_MODE a token-less request is still rejected with 401', async () => {
  let providerCalls = 0;
  class Provider { getGenerativeModel() { providerCalls++; throw new Error('must not call provider'); } }
  const route = load(analyzePath, {
    ...publicEnv, AI_PUBLIC_MODE: undefined, AI_ACCESS_TOKEN: 'b'.repeat(32),
  }, Provider, async () => Response.json({ result: 1 }));
  const result = await route.POST(new Request('https://example.test/api/analyze', {
    method: 'POST', body: JSON.stringify({ text: 'coffee 100 KRW' }),
  }));
  assert.equal(result.status, 401);
  assert.equal(providerCalls, 0);
});

test('public mode verifies a supplied operator code and still enforces the budget', async () => {
  let providerCalls = 0;
  class Provider {
    getGenerativeModel() {
      return { generateContent: async () => { providerCalls++; return receipt; } };
    }
  }
  const env = { ...publicEnv, AI_ACCESS_TOKEN: 'c'.repeat(32) };
  const wrong = load(analyzePath, env, Provider, async () => Response.json({ result: 1 }));
  const rejected = await wrong.POST(new Request('https://example.test/api/analyze', {
    method: 'POST', headers: { authorization: 'Bearer wrong-code' },
    body: JSON.stringify({ text: 'coffee 100 KRW' }),
  }));
  assert.equal(rejected.status, 401);

  const exhausted = load(analyzePath, env, Provider, async () => Response.json({ result: 0 }));
  const denied = await exhausted.POST(new Request('https://example.test/api/analyze', {
    method: 'POST', body: JSON.stringify({ text: 'coffee 100 KRW' }),
  }));
  assert.equal(denied.status, 429);
  assert.equal(providerCalls, 0);
});
