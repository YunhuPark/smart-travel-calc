const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { load } = require('./load.cjs');

const analyzePath = path.resolve(__dirname, '../src/app/api/analyze/route.ts');
const exchangeRatePath = path.resolve(__dirname, '../src/app/api/exchange-rate/route.ts');

// 앱(WebView)에서 실제로 오는 출처들
const APP_ORIGINS = ['https://localhost', 'capacitor://localhost'];

class Provider {
  getGenerativeModel() {
    throw new Error('must never call Gemini');
  }
}
const freeRatesTransport = async (url) => {
  assert.equal(url, 'https://open.er-api.com/v6/latest/KRW');
  return Response.json({ rates: { KRW: 1, USD: 0.001 } });
};

test('exchange-rate preflight echoes every allowed origin', async () => {
  const route = load(exchangeRatePath, {}, Provider, freeRatesTransport);
  for (const origin of [...APP_ORIGINS, 'http://localhost', 'http://localhost:3000', 'https://smart-travel-calc.vercel.app']) {
    const response = await route.OPTIONS(new Request('https://example.test/api/exchange-rate', {
      method: 'OPTIONS',
      headers: { origin, 'access-control-request-method': 'POST' },
    }));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('access-control-allow-origin'), origin);
    assert.equal(response.headers.get('access-control-allow-methods'), 'POST, OPTIONS');
    assert.match(response.headers.get('access-control-allow-headers'), /Content-Type/);
    assert.match(response.headers.get('access-control-allow-headers'), /Authorization/);
    assert.equal(response.headers.get('vary'), 'Origin');
  }
});

test('exchange-rate POST from the app carries the CORS header on the free-fallback response', async () => {
  const route = load(exchangeRatePath, {}, Provider, freeRatesTransport);
  const response = await route.POST(new Request('https://example.test/api/exchange-rate', {
    method: 'POST',
    headers: { origin: 'https://localhost' },
  }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('access-control-allow-origin'), 'https://localhost');
  assert.equal((await response.json()).rates.USD, 1000);
});

test('analyze preflight echoes https://localhost and capacitor://localhost', async () => {
  const route = load(analyzePath, {}, Provider);
  for (const origin of APP_ORIGINS) {
    const response = await route.OPTIONS(new Request('https://example.test/api/analyze', {
      method: 'OPTIONS',
      headers: { origin, 'access-control-request-headers': 'content-type, authorization' },
    }));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('access-control-allow-origin'), origin);
    assert.equal(response.headers.get('access-control-allow-methods'), 'POST, OPTIONS');
    assert.equal(response.headers.get('vary'), 'Origin');
  }
});

test('analyze error responses also carry CORS so the app can read the message', async () => {
  // GEMINI_API_KEY가 없는 배포: 500이지만 앱은 응답 본문을 읽을 수 있어야 한다.
  const route = load(analyzePath, {}, Provider);
  const response = await route.POST(new Request('https://example.test/api/analyze', {
    method: 'POST',
    headers: { origin: 'capacitor://localhost', 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'coffee 100 KRW' }),
  }));
  assert.equal(response.status, 500);
  assert.equal(response.headers.get('access-control-allow-origin'), 'capacitor://localhost');
  assert.match((await response.json()).error, /Gemini/);
});

test('other origins are not allowed and same-origin requests stay untouched', async () => {
  const route = load(exchangeRatePath, {}, Provider, freeRatesTransport);
  const blocked = await route.POST(new Request('https://example.test/api/exchange-rate', {
    method: 'POST',
    headers: { origin: 'https://evil.example' },
  }));
  assert.equal(blocked.status, 200);
  assert.equal(blocked.headers.get('access-control-allow-origin'), null);

  const sameOrigin = await route.POST(new Request('https://example.test/api/exchange-rate', {
    method: 'POST',
  }));
  assert.equal(sameOrigin.status, 200);
  assert.equal(sameOrigin.headers.get('access-control-allow-origin'), null);
});
