// Capacitor 앱의 WebView는 Android에서 `https://localhost`, iOS에서
// `capacitor://localhost` 출처로 API를 호출한다. 브라우저 CORS는 이 출처를
// 명시적으로 허용하지 않으면 응답을 막으므로 허용 목록을 두고 요청 Origin을
// 그대로 돌려준다. 와일드카드(*) 대신 에코하므로 다른 사이트는 여전히 차단된다.
const ALLOWED_ORIGINS = new Set([
  'https://localhost', // Android WebView (Capacitor, androidScheme https)
  'capacitor://localhost', // iOS WebView
  'http://localhost', // 로컬 개발
  'http://localhost:3000', // 로컬 개발 (next dev)
  'https://smart-travel-calc.vercel.app', // 웹 프로덕션
]);

const ALLOWED_METHODS = 'POST, OPTIONS';
const ALLOWED_HEADERS = 'Content-Type, Authorization';

// 모든 응답(200/400/429/500/503 포함)과 OPTIONS preflight에 같은 헤더를 붙인다.
// Vary: Origin은 Origin별로 응답이 달라진다는 뜻이라 중간 캐시가 섞이지 않게 한다.
export function corsHeaders(request: Request): Record<string, string> {
  const headers: Record<string, string> = {
    Vary: 'Origin',
    'Access-Control-Allow-Methods': ALLOWED_METHODS,
    'Access-Control-Allow-Headers': ALLOWED_HEADERS,
  };
  const origin = request.headers.get('origin');
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  return headers;
}
