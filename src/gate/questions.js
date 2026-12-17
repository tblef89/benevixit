// Offer one question that fits what the visitor brought up. Then stay with
// their answer. Either side of each question can make a convincing case.
export const questions = {
  embroidery: 'We went to some trouble to make the embroidery almost invisible. Was that a waste?',
  recognition: 'Would you still want the cap if the only person who could see the key was you?',
  spareKey: 'Suppose I could replace a lost key for you, but only by keeping a copy. Would you want me to?',
  agency: 'What would you gladly let someone else handle, provided you kept the final say?',
  discretion: 'The second time you come in, what should a shop remember about you?',
  care: 'When does something become worth repairing?',
};

const routes = [
  [/\b(?:zcash|zec|crypto|wallets?|keys?|custody|sovereignty|bitcoin)\b/i, 'spareKey'],
  [/\b(?:convenien\w*|dependen\w*|independen\w*|freedom|control|agency|autonomy|permission)\b/i, 'agency'],
  [/\b(?:priva\w*|discre\w*|anonym\w*|data|trust)\b/i, 'discretion'],
  [/\b(?:logos?|branding|embroidery|subtle|understated|quiet)\b/i, 'recognition'],
  [/\b(?:durab\w*|patina|quality|craftsmanship|lasts?|longevity|repair\w*)\b/i, 'care'],
  [/\b(?:linen|caps?|hats?|materials?|fabric|herringbone|bronze|leather|buckle|strap)\b/i, 'embroidery'],
];

// A short list of common standalone answers the judge can overread. Check
// whole replies and whole excerpts, never individual words in a reason.
export function bareAnswer(text) {
  const s = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return !s || /^(?:yes|yeah|yep|no|nope|maybe|sure|it depends|hi|hello|why linen|i m curious|i use (?:zcash|zec))$/.test(s) ||
    /^(?:i (?:just )?(?:like|love|want|value|prefer|appreciate|don t like) )?(?:(?:the|your|a|my|no) )?(?:linen |herringbone )?(?:caps?|hats?|materials?|fabric|linen|embroidery|logos?|branding|quality|craftsmanship|privacy|freedom|agency|self sovereignty|independence|zcash|zec)$/.test(s);
}

export const opener = 'What caught your eye?';

export function suggestedQuestion(message, turns) {
  if (message.includes('?') || /^(?:how|what|where|who|why|can|do|will|which|are|is|does|could|tell me|please)\b/i.test(message)) return null;
  const id = routes.find(([match]) => match.test(message))?.[1];
  if (!id) return null;
  if (id === 'embroidery' && turns === 0) return opener;
  return questions[id];
}
