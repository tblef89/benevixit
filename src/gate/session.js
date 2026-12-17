import { loadManifest } from '../lib/manifest.js';
import { judgeTranscript, decideVerdict } from './judge.js';
import { bareAnswer, opener, suggestedQuestion } from './questions.js';
import { mintGrant } from './grant.js';
import { sanitizeMessage } from '../lib/sanitize.js';
import { aiText } from '../lib/ai-text.js';
import { gatewayOptions } from '../lib/gateway.js';
import { consultLibrary } from './library.js';
import { spendTurn } from './budget.js';
import { answers, closing, personalBoundary, question } from './voice.js';

const error = (code, message) => Response.json({ ok: false, error: { code, message } }, { status: 503 });
const retry = () => error('retry', 'I missed that. Please try again.');
const reply = data => Response.json({ ok: true, data });

export class GateSession {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }

  async fetch(request) {
    // A second send or word must not race an outstanding inference and
    // resurrect a transcript after a successful deletion.
    if (this.busy) return retry();
    this.busy = true;
    try {
      const path = new URL(request.url).pathname;
      if (path === '/forget') {
        const hadConversation = !!(await this.ctx.storage.get('transcript'));
        await this.ctx.storage.deleteAll();
        return reply({ erased: hadConversation });
      }
      if (path !== '/message' || request.method !== 'POST') return new Response(null, { status: 404 });
      return await this.handleMessage((await request.json()).message);
    } catch {
      console.error('Shopkeeper turn could not complete');
      return retry();
    } finally {
      this.busy = false;
    }
  }

  async finish(manifest, intent, admitted, answer = '') {
    const grant = admitted ? await mintGrant(this.env.GRANT_SECRET, {
      edition: manifest.edition, ttlSeconds: manifest.grantTtlSeconds,
    }) : null;
    await this.ctx.storage.deleteAll();
    return reply({
      passed: admitted, exhausted: !admitted, erased: true,
      reply: [answer, closing(intent, admitted, manifest)].filter(Boolean).join('\n\n'),
      ...(admitted && { grant, checkoutUrl: manifest.checkoutUrl, passphrase: manifest.passphrase }),
    });
  }

  async handleMessage(rawMessage) {
    const manifest = await loadManifest(this.env);
    const message = sanitizeMessage(rawMessage);
    if (!message || rawMessage.length > manifest.maxMessageChars) {
      return error('length', manifest.brevityLine);
    }
    if (personalBoundary(message)) return this.finish(manifest, 'boundary', true);

    const storage = this.ctx.storage;
    const transcript = await storage.get('transcript') || [];
    const turns = await storage.get('substantive') ?? transcript.filter(m => m.role === 'user').length;
    const expires = await storage.getAlarm();
    if (expires == null) await storage.setAlarm(Date.now() + manifest.sessionTtlSeconds * 1000);
    let topic = question(message);
    // Straight service questions get an immediate factual answer. Compound
    // messages still go through the judge, e.g. "I won't say. Why linen?"
    const service = topic && topic !== 'linen' && !/[.!?]\s+\S|\b(?:rather|refuse|decline|my business|won't|don't want)\b/i.test(message);
    transcript.push({ role: 'user', content: message });
    let response;
    let used = turns;
    let asked = await storage.get('asked') ?? false;
    if (turns === 0 && manifest.maxTurns > 1 && /^why linen[?.!]*$/i.test(message)) {
      response = answers.linen + ' What have you worn that long?';
      used++;
    } else if (service) {
      response = answers[topic];
    } else {
      if (!(await spendTurn(this.env, manifest))) return error('resting', manifest.restingLine);
      const context = transcript.slice(-12);
      const suggestion = !asked && !topic && suggestedQuestion(message, turns);
      // With only a bare opening the reply is already written.
      const scripted = !turns && suggestion && bareAnswer(message);
      const [scores, chat] = await Promise.all([
        judgeTranscript(this.env, manifest, context),
        topic || scripted ? null : this.converse(manifest, context).catch(() => ''),
      ]);
      if (!scores) return retry();
      // A topic can describe the whole exchange. Do not read back an FAQ
      // when the visitor is simply answering our previous question.
      if (!topic && message.includes('?') && scores.topic === 'retention') topic = 'retention';
      const answer = answers[topic] || '';
      const verdict = decideVerdict(scores, manifest, turns);
      if (verdict === 'admit' || verdict === 'decline') {
        // Preserve a direct answer without asking another question as the door opens.
        const detail = !answer && verdict === 'admit' && scores.intent === 'conversation' &&
          message.includes('?') && chat ? chat.replace(/[^.!?]*\?[^]*$/, '').trim() : '';
        const previous = transcript.at(-2)?.content;
        const worn = previous?.endsWith('What have you worn that long?') &&
          scores.intent === 'conversation' && verdict === 'admit' && !message.includes('?') &&
          /\b(?:repair\w*|mend\w*|patch\w*|button\w*|sew\w*|restitch\w*|resole\w*)\b/i.test(message);
        return this.finish(manifest, worn ? 'repair' : scores.intent, verdict === 'admit', answer || detail);
      }
      if (verdict !== 'help' && (!answer || topic === 'linen')) used++;
      if (used >= manifest.maxTurns) return this.finish(manifest, scores.intent, false, answer);
      // One authored pivot at most. Don't replace a service answer, an
      // actual question, or a follow-up to a reason already offered.
      const prompt = !answer && (scripted || (verdict === 'continue' && !scores.evidenced)) && suggestion;
      if (prompt && prompt !== opener) asked = true;
      response = topic === 'linen' ? answer + ' What have you worn that long?' : answer || prompt || chat;
      if (!response) return retry();
      if (!response.includes('?') && !answer && !turns) {
        response += ' ' + opener;
      }
    }

    if (expires != null && Date.now() >= expires) return error('bad_session', 'This conversation expired. Please start again.');
    transcript.push({ role: 'assistant', content: response });
    await storage.put({ transcript: transcript.slice(-12), substantive: used, asked });
    return reply({ passed: false, reply: response, turnsLeft: manifest.maxTurns - used });
  }

  async converse(manifest, context) {
    const library = await consultLibrary(this.env, manifest, context);
    const system = [manifest.zcashFacts, library, manifest.persona, answers.retention].join('\n\n');
    const result = await this.env.AI.run(manifest.chatModel, {
      messages: [{ role: 'system', content: system }, ...context],
      max_tokens: manifest.maxReplyTokens,
    }, gatewayOptions(this.env));
    const text = aiText(result).trim();
    // Keep retention promises in one voice even on an unsolicited tangent.
    if (/\b(?:stored|recorded|retained|deleted|logged|forgotten|transcript|we (?:save|log|store|keep|delete)|i (?:save|log|store|keep|delete))\b/i.test(text)) return answers.retention;
    return text;
  }

  async alarm() {
    await this.ctx.storage.deleteAll();
  }
}
