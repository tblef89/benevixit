// Absolute instants keep the Worker independent of its host and the visitor's clock.
// Manual closure always wins, even after the scheduled return.
export function hours(env, manifest, now = Date.now()) {
  if (manifest.shopOpen === false) return { state: 'away', note: manifest.awayOpening };
  const start = Date.parse(manifest.awayFrom ?? env.AWAY_FROM);
  const end = Date.parse(manifest.awayUntil ?? env.AWAY_UNTIL);
  if (!(start < end) || now >= end) return { state: 'open' };
  if (now < start) return { state: 'open', changeIn: start - now };
  const date = new Intl.DateTimeFormat('en-US', {
    month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit',
    timeZone: 'America/New_York', timeZoneName: 'short',
  }).format(end);
  return {
    state: 'away', changeIn: end - now, reopens: end,
    note: 'I’m taking a little time away. I’ll be back on ' + date + '.',
  };
}

// A pass issued before a trip must not let someone start a new order during it.
// Keep receipts, existing orders, callbacks, admin traffic and shipping tools running.
export function purchaseRoute(url) {
  const ajax = url.searchParams.get('wc-ajax');
  if (url.searchParams.has('wc-api')) return false;
  if (ajax) return ['checkout', 'add_to_cart'].includes(ajax);
  const path = url.searchParams.get('rest_route') || url.pathname;
  return url.searchParams.has('add-to-cart') ||
    /^\/(?:product\/herringbone-cap|cart|checkout)\/?$/i.test(path) ||
    /^\/(?:wp-json\/)?wc\/store\/(?:v\d+\/)?(?:checkout|cart\/add-item)(?:\/|$)/i.test(path);
}
