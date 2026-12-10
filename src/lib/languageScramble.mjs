// Scrambled text: what a line looks like to someone who doesn't know its language. Same input, same output.
// Plain JavaScript (no build step) so the app and the NPC voices script share it. Types: languageScramble.d.mts
import { TELEPATHIC_LANGUAGE_ID, REAL_LANGUAGES } from './languageList.mjs';


const hash = (s) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
};

// Small seeded random, so the same line always scrambles the same way
const seeded = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const SYLLABLES = {
  worldspeech: ['ka', 'lo', 'ver', 'nem', 'tas', 'rin', 'do', 'mel', 'sa', 'tor', 'en', 'bal'],
  dervish: ['bik', 'tum', 'gol', 'dra', 'nik', 'wum', 'zib', 'pok', 'rak', 'fen', 'dub', 'skee'],
  vernonacular: ['ae', 'thir', 'vel', 'quor', 'ixa', 'lum', 'ser', 'eth', "y'ra", 'oth', 'zan', 'ilm'],
  mewmew: ['mew', 'mrrp', 'mrow', 'prr', 'nya', 'mreow', 'hss', 'mip'],
  'kra-kow': ['KRA', 'KOW', 'grok', 'ugg', 'zug', 'THRAK', 'gar', 'muk', 'rrah', 'dak'],
  beast: ['grr', 'yip', 'squeak', 'snrf', 'hss', 'huff', 'chrr', 'rrr', 'awoo', 'chuff'],
  plant: ['rustle', 'creak', 'shff', 'krr', 'swsh', 'tikk', 'hsss', 'crrk'],
  dead: ['hhh', 'khh', 'sss', 'rrhh', 'ahh', 'thh', 'kkt', 'uhh'],
};
const WARD_SIGNS = ['◬', '⟁', '⌖', '⊹', '⋔', '⟡', '⌬', '⍟', '⧖', '⟐', '⏃', '⎔'];
const MIND_WAVES = ['∿', '≈', '≋', '~', '◌', '∾'];

const CONSONANTS = 'bcdfghjklmnpqrstvwxz';
const VOWELS = 'aeiouy';

/** A made-up language gets its own sound, picked from its id. */
const customSyllables = (languageId) => {
  const rand = seeded(hash(languageId));
  const pickFrom = (s) => s[Math.floor(rand() * s.length)];
  const out = [];
  for (let i = 0; i < 10; i++) {
    out.push(pickFrom(CONSONANTS) + pickFrom(VOWELS) + (rand() < 0.4 ? pickFrom(CONSONANTS) : ''));
  }
  return out;
};

const toBase64 = (text) => {
  try {
    return btoa(String.fromCharCode(...new TextEncoder().encode(text)));
  } catch {
    return text.replace(/./g, '0');
  }
};

/** What a line looks like to someone who doesn't know its language. Same input, same output. */
export const scrambleText = (text, languageId) => {
  if (!text) return text;
  // Real languages (Spanish) are already foreign words to anyone who doesn't know them
  if (languageId in REAL_LANGUAGES) return text;
  if (languageId === 'base64') return toBase64(text);
  const rand = seeded(hash(`${languageId}:${text}`));
  const pickFrom = (list) => list[Math.floor(rand() * list.length)];
  const words = text.split(/\s+/).filter(Boolean);
  if (languageId === 'ward-sign') {
    return words.map(() => Array.from({ length: 1 + Math.floor(rand() * 2) }, () => pickFrom(WARD_SIGNS)).join('')).join(' ');
  }
  if (languageId === TELEPATHIC_LANGUAGE_ID) {
    return words.map(w => Array.from({ length: Math.max(1, Math.min(4, Math.ceil(w.length / 2))) }, () => pickFrom(MIND_WAVES)).join('')).join(' ');
  }
  const syllables = SYLLABLES[languageId] ?? customSyllables(languageId);
  return words.map((w, i) => {
    const count = Math.max(1, Math.min(3, Math.round(w.replace(/\W/g, '').length / 3)));
    let word = Array.from({ length: count }, () => pickFrom(syllables)).join(languageId === 'kra-kow' ? '-' : '');
    if (i === 0 && languageId !== 'kra-kow') word = word.charAt(0).toUpperCase() + word.slice(1);
    const tail = /[.,!?;:…]+$/.exec(w)?.[0] ?? '';
    return word + tail;
  }).join(' ');
};
