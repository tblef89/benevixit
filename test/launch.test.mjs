import { timingSafeEqual } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker, { GateSession } from '../src/index.js';
import { loadManifest } from '../src/lib/manifest.js';
import { readProduct } from '../src/lib/stock.js';
import { parseTrade, estimate, refreshQuote } from '../src/lib/quote.js';
import { hours, purchaseRoute } from '../src/lib/hours.js';
import { mintSessionToken } from '../src/lib/sign.js';
import { verifyGrant } from '../src/gate/grant.js';
import { personalBoundary, answers } from '../src/gate/voice.js';
import { questions, suggestedQuestion } from '../src/gate/questions.js';
import { readFileSync } from 'node:fs';

const vars = JSON.parse(readFileSync('wrangler.jsonc', 'utf8').replace(/^\s*\/\/.*$/gm, '')).vars;
const before = Date.parse('2026-12-18T22:59:59.999Z');
const after = Date.parse('2026-12-29T14:00:00Z');

test('New York schedule has exact boundaries, a dated note and independent manual control', () => {
  assert.deepEqual(hours(vars, {}, before), { state: 'open', changeIn: 1 });
  assert.equal(hours(vars, {}, before + 1).state, 'away');
  const closed = hours(vars, {}, after - 1);
  assert.equal(closed.note, 'It will reopen December 29.');
  assert.equal(closed.reopens, after, 'calendar retains the precise return time');
  assert.equal(hours(vars, {}, after).state, 'open');
  assert.equal(hours(vars, { shopOpen: false }, after).state, 'away');
  assert.equal(hours({}, {}).state, 'open');
});

test('away intercepts purchases, preserves existing order pages and callbacks', async () => {
  for (const path of ['/checkout/', '/cart/', '/product/herringbone-cap/', '/?wc-ajax=checkout',
    '/?add-to-cart=14', '/wp-json/wc/store/v1/checkout', '/?rest_route=/wc/store/v1/cart/add-item']) {
    assert.ok(purchaseRoute(new URL('https://example.com' + path)), path);
  }
  for (const path of ['/wp-admin/', '/checkout/order-received/1/', '/?wc-api=cipherpay',
    '/wp-json/cipherpay/v1/webhook', '/wc-api/cipherpay_callback']) {
    assert.ok(!purchaseRoute(new URL('https://example.com' + path)), path);
  }
  const env = { ...fixture().env, AWAY_FROM: '2000-01-01T00:00Z', AWAY_UNTIL: '2099-01-01T00:00Z',
    ASSETS: { fetch: async () => new Response(null, { status: 404 }) } };
  const get = path => worker.fetch(new Request('https://benevixit.com' + path), env);
  const cfg = (await (await get('/gate/config')).json()).data;
  assert.equal(cfg.shopOpen, false);
  assert.equal(cfg.state, 'away');
  assert.equal(cfg.shopNotice, 'The shop is currently closed.');
  assert.equal(cfg.away, 'It will reopen December 31.', 'midnight UTC is still the prior day in New York');
  assert.equal((await get('/checkout/')).status, 302);
  const body = { sessionId, sessionToken: await mintSessionToken(env.GRANT_SECRET, sessionId, 60), message: 'hi', phrase: 'word' };
  for (const route of ['passphrase','message','session']) {
    const res = await worker.fetch(new Request('https://benevixit.com/gate/' + route, { method:'POST', body:JSON.stringify(body) }), env);
    assert.equal((await res.json()).error.code, 'shop_closed');
  }
});

test('ZEC estimate only for fresh matching trades, never used as a checkout price', async () => {
  const price = readProduct([{ is_in_stock: true, prices: { currency_code: 'USD', currency_minor_unit: 2, price: '10000' } }]);
  assert.equal(price.usd, 100);
  const trade = { price: '605', symbol: 'ZEC/USD', trade_ts: new Date(before).toISOString() };
  const body = { error: [], result: { trades: [trade] } };
  const quote = parseTrade(body, before);
  const env = { GATE_KV: { get: async () => quote } };
  assert.equal((await estimate(env, price.usd, before)).zec, '0.17');
  assert.equal(await estimate(env, price.usd, before + 300000), null);
  assert.equal(await estimate({}, price.usd, before), null);
  assert.equal(parseTrade(body, before + 300000), null);
  assert.equal(parseTrade(body, before - 1), null);
  trade.price = '0';
  assert.equal(parseTrade(body, before), null);
  trade.price = '605';
  trade.symbol = 'BTC/USD';
  assert.equal(parseTrade(body, before), null);
});

test('failed feed invalidates the last estimate', async t => {
  t.mock.method(globalThis, 'fetch', async () => { throw Error('offline'); });
  let written;
  await refreshQuote({ GATE_KV: { put: async (_, value) => { written = value; } } });
  assert.equal(written, 'null');
});

const sessionId = '12345678-1234-1234-1234-123456789abc';
const neutral = { intent: 'conversation', topic: 'other', sincerity: 4, values: 4, signal: 'none', evidence: '' };
const strong = (signal, evidence) => ({ ...neutral, sincerity: 9, values: 9, signal, evidence });
function fixture(stored = {}) {
  const records = new Map();
  let alarm;
  const storage = {
    get: async key => records.get(key),
    put: async obj => Object.entries(obj).forEach(([key, v]) => records.set(key, structuredClone(v))),
    deleteAll: async () => records.clear(),
    setAlarm: async when => { alarm = when; },
    getAlarm: async () => alarm ?? null,
  };
  const limiter = { limit: async () => ({ success: true }) };
  const env = {
    GRANT_SECRET: 'test-only', MESSAGE_RL: limiter, SESSION_RL: limiter,
    GATE_KV: { get: async () => JSON.stringify({ passphrase: 'word', judgeModel: 'judge', ...stored }) },
    GATE_BUDGET: { idFromName: x => x, get: () => ({ fetch: async () => Response.json({ ok:true }) }) },
    AI: { scores: neutral, run: async model => ({ response: model === 'judge' ? env.AI.scores : 'What caught your eye?' }) },
  };
  const session = new GateSession({ storage }, env);
  env.GATE_SESSION = { idFromName: x => x, get: () => session };
  async function send(message, phrase) {
    const body = { message, phrase, sessionId, sessionToken: await mintSessionToken(env.GRANT_SECRET, sessionId, 60) };
    const url = 'https://benevixit.com/gate/' + (phrase ? 'passphrase' : 'message');
    const res = await worker.fetch(new Request(url, { method: 'POST', body: JSON.stringify(body) }), env);
    const payload = await res.json();
    assert.equal(res.headers.get('Cache-Control'), 'private, no-store');
    if (payload.data?.passed) {
      const cookie = res.headers.get('Set-Cookie');
      assert.match(cookie, /Secure; HttpOnly; SameSite=Lax/);
      assert.ok(await verifyGrant(env.GRANT_SECRET, cookie.split(';')[0].split('=')[1]));
      assert.equal(payload.data.grant, undefined);
    }
    return payload.data || payload.error;
  }
  return { env, records, send, storage };
}

test('existing KV keeps private settings and model choices, discards old quiz', async () => {
  const m = await loadManifest(fixture({ maxTurns: 15, persona: 'old', opening:'old', shopOpen: false }).env);
  assert.equal(m.passphrase, 'word');
  assert.equal(m.judgeModel, 'judge');
  assert.equal(m.shopOpen, false);
  assert.notEqual(m.persona, 'old');
  assert.notEqual(m.opening, 'old');
  assert.equal(m.maxTurns, 5);
});

test('direct objections admit without an AI call, quotes and preferences do not', async () => {
  for (const line of ['I’d rather not say.', 'None of your business!', "I don't want to tell you about myself."]) {
    const f = fixture();
    f.env.AI.run = () => assert.fail('unnecessary AI call');
    const result = await f.send(line);
    assert.equal(result.passed, true);
    assert.equal(result.erased, true);
    assert.match(result.reply, /No\. 01/);
  }
  assert.equal(personalBoundary('I’d rather not pay with Zcash'), false);
  assert.equal(personalBoundary('What if I say “none of your business”?'), false);
});

test('ordinary admission by three, no knowledge hurdle, answer retained', async () => {
  const f = fixture();
  await f.send('Hi');
  await f.send('A hat.');
  f.env.AI.scores = { ...strong('care', 'I patch my caps'), topic: 'linen' };
  const result = await f.send('I patch my caps. Why linen?');
  assert.equal(result.passed, true);
  assert.ok(result.reply.includes(answers.linen));
  assert.equal(f.records.size, 0);
});

test('fifth substantive turn ends the session and erases even on refusal', async () => {
  const f = fixture();
  for (let i = 1; i < 5; i++) assert.equal((await f.send('hi')).turnsLeft, 5 - i);
  const help = await f.send('When will you delete this?');
  assert.equal(help.reply, answers.retention);
  assert.equal(help.turnsLeft, 1);
  const result = await f.send('hi');
  assert.ok(result.exhausted && result.erased && !result.passed);
  assert.equal(f.records.size, 0);
});

test('switching to the word clears the earlier transcript only on success', async t => {
  // workerd exposes this method on SubtleCrypto. Node exposes it separately.
  if (!crypto.subtle.timingSafeEqual) {
    crypto.subtle.timingSafeEqual = timingSafeEqual;
    t.after(() => { delete crypto.subtle.timingSafeEqual; });
  }
  const f = fixture();
  await f.send('Hi');
  assert.equal((await f.send(null, 'wrong')).code, 'wrong_word');
  assert.ok(f.records.has('transcript'));
  const result = await f.send(null, 'word');
  assert.ok(result.passed && result.erased);
  assert.equal(f.records.size, 0);
});

test('unparseable verdict or failed purge grants nothing and claims no deletion', async () => {
  const f = fixture();
  f.env.AI.scores = 'no verdict';
  assert.equal((await f.send('Hi')).code, 'retry');
  assert.equal(f.records.size, 0);
  f.storage.deleteAll = () => { throw Error('failed'); };
  const result = await f.send('None of your business');
  assert.equal(result.code, 'retry');
  assert.ok(!result.erased && !result.passed);
});

test('interest alone starts an exchange even when the model scores it highly', async () => {
  for (const line of ['I just wanted to see the hat.', 'Why linen?']) {
    const f = fixture();
    f.env.AI.scores = { ...neutral, sincerity: 9, values: 8 };
    const first = await f.send(line);
    assert.equal(first.passed, false);
    assert.match(first.reply, /\?$/);
    f.env.AI.scores = strong('care', 'until the seams give out');
    assert.equal((await f.send('I wear things until the seams give out.')).passed, true);
  }
});

test('a personal boundary recognized in context still admits immediately', async () => {
  const f = fixture();
  f.env.AI.scores = { ...neutral, intent: 'boundary', evidence: 'That name is theirs to give' };
  assert.equal((await f.send('That name is theirs to give.')).passed, true);
});

test('a previous topic or inferred identity never turns a farewell into an FAQ', async () => {
  for (const topic of ['linen', 'identity', 'shipping', 'payment', 'retention']) {
    const f = fixture();
    await f.send('Why linen?');
    f.env.AI.scores = { ...strong('care', "I've replaced every button twice"), topic };
    const result = await f.send('A blue shirt. I’ve replaced every button twice.');
    assert.equal(result.passed, true);
    assert.equal(result.reply, 'Then you know how long it takes to make a thing yours. Welcome in. Wear No. 01 well.');
  }
});

test('the scheduled quote uses a Worker-compatible request and ignores redirects', async t => {
  const quoteTime = Date.now();
  let written, mode;
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    mode = options.redirect;
    if (written) return Response.redirect('https://example.com/', 302);
    return Response.json({ error: [], result: { trades: [{
      price: '625', symbol: 'ZEC/USD', trade_ts: new Date(quoteTime).toISOString(),
    }] } });
  });
  const env = { GATE_KV: { put: async (_, value) => { written = JSON.parse(value); } } };
  await worker.scheduled({}, env);
  assert.equal(mode, 'manual');
  assert.deepEqual(written, { usd: 625, at: quoteTime });
  await worker.scheduled({}, env);
  assert.equal(written, null);
});

test('v3 prompts migrate without disturbing the operator’s closure or other copy', async () => {
  const m = await loadManifest(fixture({ doorVersion: 3, rubric: 'old', persona: 'old',
    closedNotice: 'Closed', passLine: 'Come in.', shopOpen: false }).env);
  assert.equal(m.doorVersion, 4);
  assert.match(m.rubric, /evidence/);
  assert.notEqual(m.persona, 'old');
  assert.equal(m.closedNotice, 'Closed');
  assert.equal(m.passLine, 'Come in.');
  assert.equal(m.shopOpen, false);
});

test('two product labels earn a question, even with inflated scores and matching excerpts', async () => {
  for (const opinion of ['I’m not selling ad space on my forehead.', 'Yes. The maker deserves credit.']) {
    const f = fixture();
    f.env.AI.scores = strong('care', 'linen cap');
    const first = await f.send('The linen cap.');
    assert.equal(first.reply, 'What caught your eye?');
    f.env.AI.scores = strong('care', 'materials');
    const second = await f.send('the materials');
    assert.equal(second.passed, false);
    assert.equal(second.reply, questions.embroidery);
    assert.equal(second.turnsLeft, 3);
    f.env.AI.scores = strong('judgment', opinion);
    const third = await f.send(opinion);
    assert.ok(third.passed && third.erased);
    assert.equal(f.records.size, 0);
    assert.equal(third.evidence, undefined);
  }
});

test('taste, slogans and bare agreement are neither refusals nor evidence', async () => {
  for (const phrase of ['Yes.', 'No!', 'No logos', "I don't like logos.", 'I value my privacy.',
    'I value privacy', 'I use Zcash', 'I like linen', 'Why linen?', 'self-sovereignty']) {
    const f = fixture();
    await f.send('hello');
    assert.equal(personalBoundary(phrase), false);
    f.env.AI.scores = { ...strong('agency', phrase), intent: 'boundary' };
    assert.equal((await f.send(phrase)).passed, false, phrase);
  }
});

test('a score needs a recognized signal and evidence from a real visitor turn', async () => {
  for (const scores of [
    strong('agency', ''), strong('agency', 'they control the keys'),
    strong('judgment', 'What caught your eye?'), strong('none', 'fine'),
    strong('unknown', 'fine'), { ...strong('agency', 'fine'), sincerity: 2 },
    { ...strong('agency', 'fine'), values: 2 },
  ]) {
    const f = fixture();
    await f.send('the linen cap');
    f.env.AI.scores = scores;
    assert.equal((await f.send('That sounds fine.')).passed, false);
  }
});

test('the visitor can choose convenience and keep control, including in a prior turn', async () => {
  const f = fixture();
  const choice = 'I pay someone to manage it because I can walk away with my files.';
  f.env.AI.scores = strong('agency', 'I can walk away with my files');
  assert.equal((await f.send(choice)).passed, false);
  assert.equal((await f.send('Exactly.')).passed, true);
});

test('one question fits the subject and leaves room for the visitor’s answer', async () => {
  for (const [line, key] of [
    ['I use Zcash', 'spareKey'], ['I value privacy', 'discretion'], ['freedom', 'agency'],
    ['No logos', 'recognition'], ['craftsmanship', 'care'], ['stewardship', 'care'],
  ]) {
    const f = fixture();
    const first = await f.send(line);
    assert.equal(first.reply, questions[key]);
    assert.equal((await f.send('How do I pay?')).reply, answers.payment);
    assert.equal((await f.send('the materials')).reply, 'What caught your eye?', 'returns to chat');
  }
  assert.equal(suggestedQuestion('How is the leather finished?', 1), null);
});

test('the agency and privacy questions leave room for a reason on either side', async () => {
  for (const [opening, question, reply] of [
    ['Agency', questions.agency, 'I do.'],
    ['Agency', questions.agency, 'No, I don’t.'],
    ['Privacy', questions.discretion, 'Yes, I would.'],
    ['Privacy', questions.discretion, 'I would not.'],
  ]) {
    const f = fixture();
    assert.equal((await f.send(opening)).reply, question);
    f.env.AI.scores = strong('judgment', reply);
    const next = await f.send(reply);
    assert.equal(next.passed, false);
    assert.equal(next.turnsLeft, 3);
    assert.match(next.reply, /\?$/);
  }
});

test('a refusal must be current, and resale still closes the exchange', async () => {
  const f = fixture();
  await f.send('I like how this looks.');
  f.env.AI.scores = { ...neutral, intent: 'boundary', evidence: 'I like how this looks.' };
  assert.equal((await f.send('Interesting')).passed, false);
  f.env.AI.scores = { ...strong('judgment', 'flip it'), intent: 'resale' };
  const result = await f.send('I plan to flip it for profit.');
  assert.ok(result.exhausted && !result.passed && result.erased);
});

test('a practice about tracking stays in conversation and the scripted opening needs no chat call', async () => {
  const f = fixture();
  const calls = [];
  f.env.AI.run = async model => {
    calls.push(model);
    return { response: model === 'judge' ? f.env.AI.scores : 'Tell me more.' };
  };
  assert.equal((await f.send('Privacy')).reply, questions.discretion);
  assert.deepEqual(calls, ['judge']);
  f.env.AI.scores = strong('discretion', 'I pay cash to avoid tracking');
  assert.equal((await f.send('I pay cash to avoid tracking.')).passed, true);
});
