import { isExchangeRates, isPositiveFinite, isTimestamp } from '../../../lib/travel-validation';
import { acquirePaidAi, PaidAiError } from '../../../lib/paid-ai';
import { corsHeaders } from '../../../lib/cors';
import { NextResponse } from 'next/server';
import { GoogleGenerativeAI, type Tool } from '@google/generative-ai';

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY || '');

// Server-side in-memory cache (30 minutes)
let cache: { rates: Record<string, number>; fetchedAt: number } | null = null;
const CACHE_TTL = 30 * 60 * 1000;

export async function OPTIONS(req: Request) {
  return new NextResponse(null, { status: 200, headers: corsHeaders(req) });
}

export async function POST(req: Request) {
  const cors = corsHeaders(req);

  // 검증된 캐시는 유료 모델 설정 여부와 관계없이 같은 원본 시각으로 재사용한다.
  if (cache && Date.now() - cache.fetchedAt < CACHE_TTL) {
    return NextResponse.json({ rates: cache.rates, source: 'cache', fetchedAt: cache.fetchedAt }, { headers: cors });
  }

  // 공개 모드에서는 예산 보호를 위해 기본 폴백을 쓴다: Gemini 환율 호출은 실패해도
  // 예산 예약을 차감하고, 무료 소스(er-api)가 이미 전 통화를 돌려준다. 운영자가
  // 그라운딩 지원 모델을 GEMINI_RATE_MODEL로 지정했을 때만 Gemini 경로를 탄다.
  const paidModel = process.env.GEMINI_RATE_MODEL;
  if (!paidModel || !process.env.GEMINI_API_KEY || process.env.PAID_AI_ENABLED === 'false') {
    try { return await freeRates(cors); } catch {
      if (cache) {
        return NextResponse.json({ rates: cache.rates, source: 'stale', fetchedAt: cache.fetchedAt }, { headers: cors });
      }
      return NextResponse.json({ error: '환율 정보를 불러올 수 없습니다.' }, { status: 503, headers: cors });
    }
  }

  let release: (() => Promise<void>) | undefined;
  try {
    release = await acquirePaidAi(req);
    const model = genAI.getGenerativeModel({
      model: paidModel,
      // SDK 타입에는 아직 googleSearch 도구가 없다
      tools: [{ googleSearch: {} } as unknown as Tool],
      generationConfig: { maxOutputTokens: 512 },
    });

    const result = await model.generateContent(
      `Google Finance에서 현재 실시간 기준환율(mid-market rate, 인터뱅크 환율)을 검색해. 은행 매수/매도율이 아닌 Google Finance 또는 XE.com 기준 환율을 사용해.
1단위 외화 = KRW 원으로 환산한 값을 아래 JSON 형식으로만 반환해. 다른 텍스트 없이 JSON 객체 하나만.
예시 형식 (실제 값은 검색해서 채워): {"JPY":9.81,"USD":1370,"EUR":1480,"CNY":188,"GBP":1720,"HKD":176,"SGD":1020,"THB":40,"AUD":860,"CAD":1000,"TWD":43}`
    , { timeout: 20000 });

    const text = result.response.text().trim();
    const jsonMatch = text.match(/\{[\s\S]*?\}/);
    if (!jsonMatch) throw new Error('JSON 파싱 실패: ' + text);

    const rates: unknown = JSON.parse(jsonMatch[0]);
    if (!isExchangeRates(rates)) throw new Error('Invalid AI rates');
    cache = { rates, fetchedAt: Date.now() };

    return NextResponse.json({ rates, source: 'live', fetchedAt: cache.fetchedAt }, { headers: cors });
  } catch (e) {
    if (e instanceof PaidAiError) return NextResponse.json({ error: e.message }, { status: e.status, headers: cors });
    if (cache) {
      return NextResponse.json({ rates: cache.rates, source: 'stale', fetchedAt: cache.fetchedAt }, { headers: cors });
    }
    try {
      return await freeRates(cors);
    } catch {
      return NextResponse.json({ error: e instanceof Error ? e.message : '환율 정보를 불러올 수 없습니다.' }, { status: 500, headers: cors });
    }
  } finally { await release?.(); }
}

// Non-AI currency conversion remains available when paid AI is disabled.
async function freeRates(cors: Record<string, string>) {
  const res = await fetch('https://open.er-api.com/v6/latest/KRW', { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error('Rates service unavailable');
  const data = await res.json();
  if (!data || !data.rates || typeof data.rates !== 'object' || Array.isArray(data.rates)) throw new Error('Invalid rates');
  const converted: Record<string, number> = {};
  for (const [currency, value] of Object.entries(data.rates)) {
    if (/^[A-Z]{3}$/.test(currency) && typeof value === 'number' && Number.isFinite(value) && value > 0) {
      const rate = parseFloat((1 / value).toFixed(4));
      if (isPositiveFinite(rate)) converted[currency] = rate;
    }
  }
  if (!Object.keys(converted).length) throw new Error('Empty rates');
  const fetchedAt = data.time_last_update_unix === undefined ? Date.now() : data.time_last_update_unix * 1000;
  if (!isTimestamp(fetchedAt) || (data.time_last_update_unix !== undefined && typeof data.time_last_update_unix !== 'number')) {
    throw new Error('Invalid rates timestamp');
  }
  cache = { rates: converted, fetchedAt };
  return NextResponse.json({ rates: converted, source: 'fallback', fetchedAt: cache.fetchedAt }, { headers: cors });
}
