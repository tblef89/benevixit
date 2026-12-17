# bene vixit

*bene vixit, bene qui latuit* — he lives well who conceals himself well.

A Zcash-only store guarded by an AI gatekeeper. The frontend is a paper-white
terminal; the Keeper decides nothing — it converses, a judge model scores the
transcript, and deterministic Worker code mints an HMAC-signed access grant
that WordPress verifies before showing the product. Payment is shielded ZEC
via CipherPay on WooCommerce.

## Layout

```
src/index.js              Worker entry — /gate/* routes, static asset fallback
src/gate/session.js       GateSession Durable Object (transcript, turn caps, TTL purge)
src/gate/judge.js         judge call, evidence attribution and verdict
src/gate/questions.js     short list of authored questions and topic cues
src/gate/grant.js         HMAC grant mint/verify (WebCrypto)
src/gate/passphrase.js    rotating word-of-mouth entry
src/gate/budget.js        GateBudget Durable Object (daily turn budget, spent puzzles)
src/lib/manifest.js       gate manifest loader (KV, with code defaults)
src/lib/turnstile.js      Turnstile siteverify
public/                   terminal frontend (no build step)
manifest.example.json     the gate manifest (keeper voice, thresholds) and its defaults → KV key "manifest"
extras/wordpress/         mu-plugin that verifies grants on the WooCommerce side
```

## Setup

```bash
npm install

# 1. KV namespace for gate config
npx wrangler kv namespace create GATE_KV
#    → paste the id into wrangler.jsonc

# 2. Seed the manifest (edit it first — persona, passphrase, checkoutUrl)
npx wrangler kv key put manifest --binding GATE_KV --path manifest.example.json --remote

# 3. Secrets
npx wrangler secret put GRANT_SECRET      # long random string; also goes in wp-config.php as BV_GRANT_SECRET
npx wrangler secret put TURNSTILE_SECRET  # from the Turnstile widget you create

# 4. Turnstile site key → wrangler.jsonc vars.TURNSTILE_SITE_KEY

# 5. Deploy
npm run deploy
```

Local dev: copy `.dev.vars.example` to `.dev.vars`, then `npm run dev`.
The Turnstile test keys in `.dev.vars.example` always pass.

## Operating the gate

Edit the KV manifest to change the word and conversation settings without a deploy.

```bash
# rotate the passphrase
npx wrangler kv key get manifest --binding GATE_KV --remote > /tmp/m.json
#   edit "passphrase", then:
npx wrangler kv key put manifest --binding GATE_KV --path /tmp/m.json --remote
```

Same file controls the persona, judge rubric, thresholds, turn caps, models,
and checkout URL. Future gate editions (partnerships, seasons) are new
manifests, not new code.

**Spending and privacy browsers.** `dailyTurnBudget` caps the keeper's model
calls per UTC day (each visitor message is one turn; `0` removes the cap).
When it is spent, the keeper greets with `restingLine` until tomorrow, and
`/word` still opens. `powBits` sets the proof-of-work puzzle that replaces
Turnstile for browsers it turns away (Tor, Mullvad, hardened Firefox): each
extra bit doubles the work, 17 is a few seconds, `0` turns the fallback off.

## Security model

- The chat model has no tools, no secrets, and no ability to grant access —
  it is told so in its persona, and it is true in the code.
- The Worker checks evidence attribution and applies the score thresholds.
  Unparseable judge output fails closed.
- Grants are HMAC-SHA256 bearer tokens with expiry; `GRANT_SECRET` exists
  only in Worker secrets and `wp-config.php`.
- Per-IP rate limits use Workers Rate Limiting bindings; per-session turn
  caps live in the Durable Object. KV holds only low-churn config.
- Transcripts are purged when a session passes or its TTL alarm fires.

## Testing

```bash
npm test
```

Boots the real wrangler dev runtime (workerd plus the static-assets layer)
from a loopback derivation of `wrangler.jsonc`, points `SHOP_ORIGIN` at a
stub origin that echoes what it receives, and runs `test/routing.test.mjs`
against it. It proves the routing contract the site depends on:

- static `GET`s are served from `ASSETS`; a miss is proxied to the shop;
- non-`GET` traffic to any path — including `POST /?wc-ajax=…` whose path
  exists as an asset — is never answered by the asset layer (the empty-405
  defect) and reaches the shop with method, query, body, content type,
  cookies, and headers intact;
- `/gate/*` stays in the Worker, and shop redirects are rewritten back to
  the public hostname.

Requires `assets.run_worker_first: true` (see the comment in
`wrangler.jsonc`). Needs no network and no Cloudflare credentials: the
harness strips the remote-only bindings (`ai`, `unsafe`) and `routes`,
which are not on the routing path.

### Shopkeeper launch

The v4 door welcomes a visitor who sets a personal boundary immediately. Ordinary admission requires both scores and a reason or practice in the visitor’s own words. The judge interprets the answer in context. The Worker checks that the cited excerpt comes from a visitor turn and discards it after evaluation. A short dissent can qualify. Difficulty alone carries no weight. There are at most five substantive replies. Routine service answers do not count.

Edit the six lines in [questions.js](src/gate/questions.js) to tune the questions. The Shopkeeper offers at most one from the set when the subject fits and the visitor has yet to offer a reason. Subsequent replies follow the answer in conversation. For example, “the linen cap” followed by “the materials” gets the embroidery question. Either opinion about the design can qualify when the visitor explains it.

The Worker issues the WordPress pass as a secure HTTP-only session cookie. Admission, refusal and successful use of a word after speaking clear the session before acknowledging erasure. Abandoned transcripts expire within an hour of the initial message.

The version check in `src/lib/manifest.js` lets older KV snapshots retain operational settings such as the word, models, budget, shop switch and destination while replacing old copy and scoring defaults. A v3 snapshot keeps its custom copy except for the persona and judge rubric. To customize v4, start with the current example and carry forward the live operational settings privately. Do not seed the example over production. Adding `doorVersion: 4` to a legacy prompt alone would leave it returning the wrong judge schema.

### Time away

The one-off December closure uses `AWAY_FROM` and `AWAY_UNTIL` in wrangler.jsonc. Both are ISO timestamps with explicit UTC offsets. The Worker checks them on requests, independently of cron. Start is inclusive and return is exclusive. Future dates can also be set as `awayFrom` and `awayUntil` in the existing KV manifest without redeploying. Use two empty strings to cancel the configured window. The manual `shopOpen: false` overrides the schedule and stays closed until manually reset. Stock still controls availability after reopening.

The closure notice gives the reopening date in New York. The calendar file includes the exact time. It starts no chat or browser challenge. Product, cart and new checkout requests through the storefront pause even for existing passes. Existing order pages and payment callbacks remain available. The WooCommerce shipping notice is a separate setting for days when sales continue.

### Display price

The USD amount comes from the same WooCommerce Store API response as stock. A Worker cron job samples Kraken’s public ZEC/USD PostTrade endpoint every two minutes, independent of visitor traffic. The estimate is displayed to two decimals and expires five minutes after the trade. A failed refresh clears the estimate. Without a valid estimate the USD amount appears, or just the Zcash requirement if the product price itself is unavailable. Nothing here affects payment calculation.
