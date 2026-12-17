/**
 * Gate manifest — all tunable gate behavior, stored in KV under key "manifest".
 * Editing the manifest (persona, rubric, passphrase, thresholds) requires no
 * deploy. manifest.example.json is the full shape and the defaults: a field
 * missing from KV falls back to it, so the gate keeps working on a partial
 * manifest.
 */
import EXAMPLE from '../../manifest.example.json' with { type: 'json' };

// No default passphrase: the word lives only in KV. Without one there (or
// with KV unreadable or broken), /word is off rather than falling back to a
// word anyone reading this repository could type.
const DEFAULTS = { ...EXAMPLE, passphrase: '' };

/**
 * The stored text as a manifest, or null. Whole-line // comments are allowed
 * (and dropped): people annotate the value in the dashboard, and strict JSON
 * would otherwise throw the whole manifest away for a note.
 */
export function parseManifest(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  const json = text
    .split('\n')
    .filter((line) => !/^\s*\/\//.test(line))
    .join('\n');
  try {
    const m = JSON.parse(json);
    return m && typeof m === 'object' && !Array.isArray(m) ? m : null;
  } catch (e) {
    console.error('manifest in KV is not valid JSON; using defaults:', e.message);
    return null;
  }
}

export async function loadManifest(env) {
  // A broken hand edit must degrade to defaults, not take the gate down.
  let stored = null;
  try {
    stored = parseManifest(await env.GATE_KV.get('manifest', 'text'));
  } catch (e) {
    console.error('manifest could not be read from KV; using defaults', e);
  }
  // Older KV manifests are full snapshots. Keep the operator’s switches,
  // word, credentials, edition, model choices and limits, but retire the
  // old dialogue, quiz and lockout together. Version 4 changes only the conversation prompts.
  if (stored?.doorVersion === 3) {
    delete stored.rubric;
    delete stored.persona;
    delete stored.doorVersion;
  } else if (stored && stored.doorVersion !== DEFAULTS.doorVersion) {
    delete stored.doorVersion;
    for (const field of ['persona', 'rubric', 'opening', 'invitation', 'passThreshold',
      'passLine', 'doorLine', 'exhaustedLine', 'restingLine', 'brevityLine',
      'maxReplyTokens', 'maxTurns', 'minTurnsBeforeJudge', 'cooldownSeconds',
      'awayOpening', 'closedNotice', 'soldOutNotice']) delete stored[field];
  }
  const manifest = { ...DEFAULTS, ...stored };
  manifest.maxTurns = Number.isInteger(manifest.maxTurns) && manifest.maxTurns > 0
    ? Math.min(5, manifest.maxTurns) : 5;
  manifest.sessionTtlSeconds = Math.min(3600, Number(manifest.sessionTtlSeconds) || 3600);
  manifest.library = { ...manifest.library, timeoutMs: Math.min(450, manifest.library?.timeoutMs ?? 450) };
  return manifest;
}

/**
 * The line under the door's letterhead: "shopOpen": true or false in the
 * manifest picks openNotice or closedNotice. Flip it in KV to announce an
 * opening or a closing; no deploy. An empty notice shows nothing.
 *
 * When the product is out of stock (inStock === false, see stock.js) the
 * shop reads as closed by itself: soldOutNotice if set, else closedNotice.
 * When stock cannot be read (null), the switch alone decides.
 */
export function shopNotice(manifest, inStock = null) {
  let text;
  if (manifest.shopOpen === false) text = manifest.closedNotice;
  else if (inStock === false) text = manifest.soldOutNotice || manifest.closedNotice;
  else text = manifest.openNotice;
  return typeof text === 'string' ? text.trim() : '';
}

/**
 * Open unless switched off or sold out. Unknown stock (null) counts as open,
 * so an outage never shuts the door. While closed the keeper does not
 * converse: the door greets with awayOpening and starts no session.
 */
export function shopIsOpen(manifest, inStock = null) {
  return manifest.shopOpen !== false && inStock !== false;
}
