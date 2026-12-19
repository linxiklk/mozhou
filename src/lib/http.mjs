import { AppError } from './errors.mjs';

export const UA_DESKTOP =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
export const UA_MOBILE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1';
export const UA_ANDROID =
  'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function fetchText(
  url,
  {
    headers = {},
    timeoutMs = 15000,
    retries = 1,
    maxBytes = 8 * 1024 * 1024,
  } = {},
) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        redirect: 'follow',
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
          'accept-language': 'zh-CN,zh;q=0.9,en;q=0.5',
          'user-agent': UA_DESKTOP,
          ...headers,
        },
      });
      if (res.ok) {
        const text = await res.text();
        if (text.length > maxBytes) {
          throw new Error(`response too large (${text.length} chars)`);
        }
        return { text, status: res.status, url: res.url };
      }
      lastError = new Error(`HTTP ${res.status}`);
      // 404 is a definitive answer, no point retrying.
      if (res.status === 404 || res.status === 410) break;
    } catch (err) {
      lastError = err;
    }
    if (attempt < retries) {
      await sleep(350 * (attempt + 1));
    }
  }
  throw new AppError('书源响应异常，请稍后再试。', {
    status: 502,
    code: 'UPSTREAM_UNAVAILABLE',
    extra: { detail: lastError?.message || 'unknown' },
  });
}

export function parseSsHtml(html) {
  const match = html.match(
    /<script id="vite-plugin-ssr_pageContext" type="application\/json">([\s\S]*?)<\/script>/,
  );
  if (!match) return null;
  try {
    const data = JSON.parse(match[1]);
    const pageProps = data?.pageContext?.pageProps || {};
    return pageProps.pageData || pageProps || null;
  } catch {
    return null;
  }
}
