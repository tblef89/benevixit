// Informational only. Fetch independently of visits, never from checkout.
const KEY = 'display:zec-usd';
const MAX_AGE = 5 * 60 * 1000;
const FEED = 'https://api.kraken.com/0/public/PostTrade?symbol=ZEC%2FUSD&count=1';

export function parseTrade(body, now = Date.now()) {
  const trade = body?.result?.trades?.[0];
  const at = Date.parse(trade?.trade_ts);
  const usd = Number(trade?.price);
  if (body?.error?.length !== 0 || trade?.symbol !== 'ZEC/USD' ||
      !Number.isFinite(usd) || usd <= 0 || !Number.isFinite(at) ||
      at > now || now - at >= MAX_AGE) return null;
  return { usd, at };
}

export async function refreshQuote(env) {
  let quote = null;
  try {
    const res = await fetch(FEED, { redirect: 'manual', signal: AbortSignal.timeout(3500) });
    if (res.ok) quote = parseTrade(await res.json());
  } catch { /* a failed refresh replaces the old quote with USD fallback */ }
  await env.GATE_KV.put(KEY, JSON.stringify(quote), { expirationTtl: MAX_AGE / 1000 });
}

export async function estimate(env, usd, now = Date.now()) {
  if (!usd) return null;
  try {
    const q = await env.GATE_KV.get(KEY, 'json');
    const remaining = MAX_AGE - (now - q.at);
    const amount = usd / q.usd;
    if (!(remaining > 0 && remaining <= MAX_AGE && amount >= 0.01 && amount < 1e6)) return null;
    return { zec: amount.toFixed(2), remaining };
  } catch { return null; }
}
