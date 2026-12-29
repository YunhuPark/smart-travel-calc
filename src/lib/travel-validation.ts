export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function isPositiveFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

export function isExchangeRates(value: unknown): value is Record<string, number> {
  return isRecord(value) && Object.keys(value).length > 0 &&
    Object.entries(value).every(([code, rate]) => /^[A-Z]{3}$/.test(code) && isPositiveFinite(rate));
}

export function isTimestamp(value: unknown, now = Date.now()): value is number {
  return isPositiveFinite(value) && value <= now;
}

export interface RateCache {
  rates: Record<string, number>;
  timestamp: number;
}

export function isRateCache(value: unknown): value is RateCache {
  return isRecord(value) && isExchangeRates(value.rates) && isTimestamp(value.timestamp);
}

export function convertAmountToKRW(amount: number, code: string, rates: Record<string, number> | null): number | null {
  if (!Number.isFinite(amount)) return null;
  const rate = code === 'KRW' ? 1 : rates?.[code];
  if (!isPositiveFinite(rate)) return null;
  const converted = Math.round(amount * rate);
  return Number.isFinite(converted) ? converted : null;
}

export interface ReceiptData {
  summary: string;
  items: { place: string; amount: number; currency: string; category: string }[];
}

export function isReceiptData(value: unknown): value is ReceiptData {
  return isRecord(value) && typeof value.summary === 'string' && Array.isArray(value.items) &&
    value.items.every(item => isRecord(item) &&
      typeof item.place === 'string' && item.place.trim().length > 0 &&
      typeof item.amount === 'number' && Number.isFinite(item.amount) &&
      typeof item.currency === 'string' && /^[A-Z]{3}$/.test(item.currency) &&
      typeof item.category === 'string' && item.category.trim().length > 0);
}
