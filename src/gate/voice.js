// Fast path for unambiguous personal boundaries. The judge handles nuance,
// including answers in other languages. Avoid substring matches in quotes.
export function personalBoundary(text) {
  const s = text.toLowerCase().replace(/[’‘]/g, "'").replace(/[.!?]+$/, '').trim();
  return /^(?:frankly,? |sorry,? |no,? )?(?:(?:that'?s |that is |it'?s |it is )?none of your (?:damn |fucking )?business|(?:that'?s |that is |it'?s |it is )(?:private|personal)|mind your own business|no comment|i decline|i(?:'d| would) (?:rather not|prefer not to)(?: (?:say|answer|share|tell you|talk about myself|tell you about myself))?|i (?:don't|do not) (?:want|wish) to (?:tell (?:you|anyone|a machine) about myself|talk about myself|share (?:that|personal (?:details|information))|answer(?: that)?|explain myself))$/.test(s);
}

export const answers = {
  retention: 'Our AI uses this exchange to decide entry. We store it until that decision or for up to an hour from your first reply, whichever comes first. We don’t use it for training.',
  payment: 'We take Zcash only. The ZEC amount is calculated at checkout. You can pay with a Zcash wallet.',
  shipping: 'We ship within the U.S. You can choose delivery or pickup at a FedEx location.',
  identity: 'I’m the AI Shopkeeper. Separate software decides entry based on our conversation.',
  price: 'The price is shown above. Any ZEC estimate is approximate. The amount due is set at checkout.',
  linen: 'Linen keeps a crease. The bronze takes a patina. By the second summer, the cap should know you better than we do.',
};

// Use authored answers for operational promises. Never ask the model to invent
// retention policy, even if a visitor asks about it on their final turn.
export function question(text) {
  // A visitor describing a choice about tracking is answering us.
  if (/^i (?:pay|use|buy|avoid|choose|turn|prefer|disable)\b/i.test(text) && !text.includes('?') && !/\b(?:you|this chat|this conversation|policy)\b/i.test(text)) return null;
  if (/\b(?:delet\w*|eras\w*|retention|retain\w*|tracking|logs?|logged|logging|record(?:ing|ed)?|cookies|transcript|train(?:ing)?|privacy policy|stored|storing)\b|(?:you |you .{1,12} |who )(?:keep|store|save|collect|do with|share|read|see)\b|how long .*keep|what happens to (?:this|my|our)|who .*access/i.test(text)) return 'retention';
  if (!text.includes('?') && !/^(?:how|what|where|who|why|can|do|will|which|are|is|does|could|tell me|please)\b/i.test(text)) return null;
  if (/\b(?:how much|what.*cost|what.*price|how expensive)\b/i.test(text)) return 'price';
  if (/\b(?:where|how|can|do|will|what).*\b(?:ship\w*|deliver\w*|pickup|fedex)\b/i.test(text)) return 'shipping';
  if (/\b(?:how|can|do|what|which|will).*\b(?:pay\w*|accept|credit cards?)\b/i.test(text)) return 'payment';
  if (/^(?:who are you|are you (?:real|human|a bot|an? ai))\b/i.test(text)) return 'identity';
  if (/\bwhy (?:did you (?:choose|use) )?linen\b/i.test(text)) return 'linen';
  return null;
}

export function closing(intent, admitted, manifest) {
  if (intent === 'boundary') return 'Quite right. Welcome in. Wear No. 01 well.';
  if (intent === 'repair') return 'Then you know how long it takes to make a thing yours. Welcome in. Wear No. 01 well.';
  if (intent === 'resale') return 'I’m saving this one for someone who’ll wear it. Thanks for being straight with me.';
  return admitted ? manifest.passLine : manifest.exhaustedLine;
}
