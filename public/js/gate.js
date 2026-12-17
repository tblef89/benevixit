/**
 * gate.js — wires the terminal to the Gate Worker.
 * Flow: Turnstile (or, where it fails, a proof-of-work puzzle) →
 * /gate/session → conversation loop with the Shopkeeper.
 * Typing "/word <phrase>" tries the passphrase instead.
 */
(async function () {
  const $ = id => document.getElementById(id);
  const input = $('answer');
  const thread = $('thread');
  const result = $('result');
  const status = $('status');
  let wordMode = false;
  let busy = false;
  let finished = false;
  let config;
  let session;
  let ready;
  let deadline = Infinity;
  let quoteExpiry = Infinity;

  async function api(path, body) {
    // Never throw: an error mid-conversation must not kill the chat loop.
    try {
      const res = await fetch(`/gate/${path}`, {
        method: body ? 'POST' : 'GET',
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      return await res.json();
    } catch (e) {
      return { ok: false, error: { code: 'network', message: 'The line went quiet. Say that again.' } };
    }
  }

  // Turnstile's token, or null if it errors, cannot load (blocked, or a
  // browser it will not serve) or has not passed within waitMs. Null is not
  // the end: the caller falls back to proof of work.
  function getTurnstileToken(siteKey, waitMs) {
    return new Promise((resolve) => {
      const slot = document.getElementById('turnstile-slot');
      let widgetId = null;
      let done = false;
      let wait = null;
      let giveUp = null;
      // The token is single-use; once we have it the widget has no further
      // purpose. Let its success state show for a beat, then remove it.
      const finish = (token) => {
        if (done) return;
        done = true;
        clearInterval(wait);
        clearTimeout(giveUp);
        setTimeout(() => {
          try { if (widgetId !== null) turnstile.remove(widgetId); } catch (e) {}
          if (slot) slot.style.display = 'none';
        }, token ? 800 : 0);
        resolve(token || null);
      };
      const render = () => {
        if (widgetId !== null || done) return;
        try {
          widgetId = turnstile.render('#turnstile-slot', {
            sitekey: siteKey,
            // Nothing to look at unless Turnstile wants a tap; when it
            // does, bring the box into view, clear of the footer.
            appearance: 'interaction-only',
            'before-interactive-callback': () => {
              try { slot.scrollIntoView({ block: 'center' }); } catch (e) {}
            },
            callback: finish,
            'error-callback': () => finish(null),
            'unsupported-callback': () => finish(null),
          });
        } catch (e) {
          finish(null);
        }
      };
      wait = setInterval(() => {
        if (window.bvTurnstileFailed) finish(null);
        else if (window.turnstile) { clearInterval(wait); render(); }
      }, 100);
      giveUp = setTimeout(() => finish(null), waitMs);
    });
  }

  // Proof of work: find a nonce whose SHA-256 over `${challenge}:${nonce}`
  // starts with `bits` zero bits. Hashed in batches so the browser's crypto
  // does the work, not the promise plumbing. A few seconds, on any machine.
  async function solvePow(challenge, bits) {
    const enc = new TextEncoder();
    const zeroBits = (d) => {
      let n = 0;
      for (const b of d) {
        if (b === 0) { n += 8; continue; }
        return n + Math.clz32(b) - 24;
      }
      return n;
    };
    const BATCH = 64;
    for (let n = 0; ; n += BATCH) {
      const batch = [];
      for (let i = 0; i < BATCH; i++) {
        batch.push(crypto.subtle.digest('SHA-256', enc.encode(`${challenge}:${n + i}`)));
      }
      const digests = await Promise.all(batch);
      for (let i = 0; i < BATCH; i++) {
        if (zeroBits(new Uint8Array(digests[i])) >= bits) return String(n + i);
      }
    }
  }

  // The human check: Turnstile first; for browsers it turns away, a puzzle.
  async function proveHuman(siteKey) {
    const token = await getTurnstileToken(siteKey, 20000);
    if (token) return { turnstileToken: token };
    const pow = await api('pow');
    if (!pow.ok) return null;
    status.textContent = 'Your browser is finishing a quick check.';
    const nonce = await solvePow(pow.data.challenge, pow.data.bits);
    return { pow: { challenge: pow.data.challenge, nonce } };
  }

  function add(parent, tag, text, cls = '') {
    const el = document.createElement(tag);
    el.className = cls;
    el.textContent = text;
    parent.append(el);
    return el;
  }

  function resize() {
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 164) + 'px';
  }

  function toggleWord(on) {
    wordMode = on;
    input.value = '';
    input.placeholder = on ? 'The word…' : 'Write a reply…';
    input.setAttribute('aria-label', on ? 'The word' : 'Your reply');
    $('word').textContent = on ? 'Return to the conversation' : 'I have the word';
    $('guide').textContent = on ? 'A word from a friend opens the door.' : config.invitation;
    resize();
  }

  function write(text, visitor = false) {
    return add(thread, 'p', text, visitor ? 'line visitor' : 'line');
  }

  function showPrice(quote) {
    const price = $('price');
    const dollars = config.usd ? '$' + config.usd + ' in ZEC' : 'Zcash only';
    price.textContent = quote ? '≈ ' + quote.zec + ' ZEC' : dollars;
    price.title = quote ? dollars + ' · Estimate only. Final amount at checkout.' : 'Payment in Zcash only';
    if (quote) {
      quoteExpiry = Date.now() + quote.remaining;
      setTimeout(() => showPrice(null), quote.remaining);
    }
  }

  function clearLetter() {
    finished = true;
    input.value = '';
    thread.replaceChildren();
    $('letter').hidden = true;
    $('turnstile-slot').hidden = true;
    status.textContent = '';
    result.replaceChildren();
    result.hidden = false;
  }

  function notice(title, message, retry = false) {
    clearLetter();
    add(result, 'h2', title, 'caps');
    if (message && message !== title) add(result, 'p', message);
    if (retry) add(result, 'button', 'Try again').onclick = () => location.reload();
    else if (config.state === 'sold') add(result, 'p', '— The Shopkeeper', 'signature');
  }

  async function finish(data) {
    if (!data.erased && !data.passed) return notice('Please try again', 'The line went quiet.', true);
    if (data.erased && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      thread.classList.add('fading');
      await new Promise(resolve => setTimeout(resolve, 740));
    }
    clearLetter();
    add(result, 'p', data.reply);
    if (data.erased) add(result, 'p', 'This exchange has been erased.', 'signature');
    if (data.passed) {
      const link = add(result, 'a', 'Enter the shop', 'enter');
      link.href = data.checkoutUrl;
      if (data.passphrase) {
        const details = add(result, 'details', '');
        add(details, 'summary', 'Keep the word');
        add(details, 'p', data.passphrase);
        add(details, 'p', 'Use it next time. The word changes occasionally.', 'signature');
      }
    }
    result.focus({ preventScroll: true });
    result.scrollIntoView({ block: 'nearest' });
  }

  // A local calendar file. No signup, address collection or reminder service.
  function returnDate(when) {
    const stamp = ms => new Date(ms).toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Private Key//Shop//EN',
      'BEGIN:VEVENT', 'UID:open-' + when + '@benevixit.com', 'DTSTAMP:' + stamp(Date.now()),
      'DTSTART:' + stamp(when), 'DURATION:PT15M', 'SUMMARY:Private Key reopens',
      'URL:https://benevixit.com/', 'END:VEVENT', 'END:VCALENDAR', ''];
    const link = add(result, 'a', 'Add to calendar', 'enter');
    link.download = 'Private-Key.ics';
    link.href = URL.createObjectURL(new Blob([lines.join('\r\n')], { type: 'text/calendar' }));
  }

  async function start() {
    const cfg = await api('config');
    if (!cfg.ok) return notice('Private Key', 'The shop isn’t responding.', true);
    config = cfg.data;
    if (config.changeIn != null) {
      deadline = Date.now() + config.changeIn;
      // Do not overflow the 32-bit timeout for a distant reopening.
      const check = () => {
        const left = deadline - Date.now();
        if (left <= 0) location.reload();
        else setTimeout(check, Math.min(left, 86400000));
      };
      check();
    }
    if (!config.shopOpen) {
      notice(config.state === 'sold' ? 'Sold out' : config.shopNotice, config.away);
      if (config.reopens) returnDate(config.reopens);
      return;
    }

    $('product').hidden = false;
    showPrice(config.quote);
    $('letter').hidden = false;
    $('note').textContent = config.privacy;
    input.maxLength = config.maxChars;
    write(config.opening);
    toggleWord(false);
    if (matchMedia('(pointer: fine)').matches) input.focus({ preventScroll: true });

    // The visitor can already write. Closed days never load the challenge.
    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.onerror = () => { window.bvTurnstileFailed = true; };
    document.head.append(script);
    const human = await proveHuman(config.turnstileSiteKey);
    if (!human) return notice('Please try again', 'The browser check didn’t finish.', true);
    const started = await api('session', human);
    status.textContent = '';
    if (!started.ok) {
      if (started.error.code === 'shop_closed') return location.reload();
      return notice('Please try again', started.error.message, true);
    }
    session = started.data;
    if (session.resting) rest(session.opening);
  }

  function rest(message) {
    thread.replaceChildren();
    write(message);
    toggleWord(true);
    $('word').hidden = true;
  }

  async function submit(event) {
    event.preventDefault();
    const text = input.value.trim();
    if (!text || busy || finished) return;
    const useWord = wordMode || /^\/word(?:\s|$)/i.test(text);
    const body = useWord ? { phrase: text.replace(/^\/word\s*/i, '') } : { message: text };
    busy = true;
    const sent = useWord ? null : write(text, true);
    input.value = '';
    $('composer').hidden = true;
    $('thinking').hidden = false;
    status.textContent = '';
    $('thinking').scrollIntoView({ block: 'nearest' });
    await ready;
    if (finished) return;
    const { sessionId, sessionToken } = session;
    if (session.resting && !useWord) {
      status.textContent = session.opening;
    } else {
      const res = await api(useWord ? 'passphrase' : 'message', { sessionId, sessionToken, ...body });
      if (finished) return;
      if (res.ok && (res.data.passed || res.data.exhausted)) {
        $('thinking').hidden = true;
        return finish(res.data);
      }
      if (res.ok) {
        write(res.data.reply);
      } else {
        sent?.remove();
        const { code, message } = res.error;
        if (code === 'shop_closed') return location.reload();
        if (code === 'bad_session') return notice('This conversation expired', 'Please start again.', true);
        if (code === 'resting') rest(message);
        else {
          status.textContent = message;
          if (!useWord) input.value = text;
        }
      }
    }
    busy = false;
    $('thinking').hidden = true;
    $('composer').hidden = false;
    resize();
    input.focus({ preventScroll: true });
    $('composer').scrollIntoView({ block: 'nearest' });
  }

  $('privacy').onclick = () => {
    $('note').hidden = !$('note').hidden;
    $('privacy').setAttribute('aria-expanded', String(!$('note').hidden));
    if (!$('note').hidden) $('note').scrollIntoView({ block: 'nearest' });
  };
  $('word').onclick = () => { toggleWord(!wordMode); input.focus(); };
  input.oninput = resize;
  input.onkeydown = e => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) submit(e);
  };
  $('reply').onsubmit = submit;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    if (Date.now() >= deadline) location.reload();
    if (Date.now() >= quoteExpiry) showPrice(null);
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted && (Date.now() >= deadline || !finished)) location.reload();
  });
  ready = start().catch(() => notice('Please try again', 'The shop couldn’t open a connection.', true));
})();
