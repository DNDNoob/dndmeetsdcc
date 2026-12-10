// Which NPC lines get read aloud, and as what. Shared by the DM's browser (useNpcSpeechMaker) and the NPC
// voices script on the DM's PC, so both agree. Plain JavaScript (no build step). Types: linePlan.d.mts
import { GESTURE_LANGUAGE_IDS, TELEPATHIC_LANGUAGE_ID, crawlerUnderstands } from '../languageList.mjs';
import { scrambleText } from '../languageScramble.mjs';

// Lines are only read aloud while they're fresh; the clips are deleted soon after
export const FRESH_MS = 60_000;
// Spoken to the mind or in signs: nothing to hear
export const SILENT_LANGUAGES = [TELEPATHIC_LANGUAGE_ID, 'ward-sign'];
// Machines: beeps and whistles made in the browser, for everyone
export const DROID_LANGUAGES = ['base64'];

/**
 * When the NPC voices script on the DM's PC says it will voice a line (voicedBy: 'pc'), the DM's browser leaves
 * the line alone for this long after it was written. If no clip has arrived by then (or the PC marked the line
 * 'failed'), the browser voices it itself, so a PC that stalls never leaves a line silent.
 */
export const PC_VOICE_GRACE_MS = 30_000;

/** What gets read aloud: no *actions*, emoji or stray symbols. */
export const speakableText = (text) =>
  text
    .replace(/\*[^*]*\*/g, ' ')
    .replace(/[\p{Extended_Pictographic}\u{FE0F}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();

export const hasWords = (text) => /\p{L}/u.test(text);

/** A line still worth reading aloud (and, in the browser, written after the voice maker started). */
export const isFreshLine = (m, now, activeSince = 0) => {
  const at = m.createdAt ?? 0;
  return !(at < now - FRESH_MS || at < activeSince - 15_000);
};

/** The PC has said it is voicing this line and has until the grace period ends to deliver. */
export const pcVoicing = (m, now) => m.voicedBy === 'pc' && !m.audioUrl && now < pcGraceEnd(m);

/** When the browser takes over a line the PC claimed. */
export const pcGraceEnd = (m) => (m.createdAt ?? 0) + PC_VOICE_GRACE_MS;

/**
 * How an NPC line is voiced, or null when it isn't (not an NPC line, silent language, no words).
 * mode: 'droid' (beeps, made in the browser) | 'same' (one clip, same for everyone) | 'scrambled' (nobody in the
 * party knows the language: everyone hears the scrambled words) | 'real' (the words only) | 'both' (the words
 * and a scrambled clip for players who don't know the language).
 * clips: what to read aloud, each saved as the clip `${lineId}${suffix}`.
 */
export function planLineSpeech(m, crawlers) {
  if (m.authorType !== 'npc' || m.translationOf) return null;
  const lang = m.language;
  if (lang && SILENT_LANGUAGES.includes(lang)) return null;
  const words = speakableText(m.text ?? '');
  if (!hasWords(words)) return null;
  if (lang && DROID_LANGUAGES.includes(lang)) return { mode: 'droid', words, scrambled: '', clips: [] };

  // Beast, Plant and Dead: players who don't know the language see what the speaker does, and hear nothing
  let scrambled = lang && !GESTURE_LANGUAGE_IDS.includes(lang) && crawlers.some((c) => !crawlerUnderstands(c, lang))
    ? speakableText(scrambleText(words, lang)) : '';
  // Real languages (Spanish) sound the same to everyone: one clip
  const sameForAll = scrambled === words;
  if (sameForAll) scrambled = '';
  // Nobody in the party knows it: everyone, the DM too, hears the scrambled words (one clip, not two)
  const nobodyKnows = !!scrambled && !crawlers.some((c) => crawlerUnderstands(c, lang));

  if (sameForAll) return { mode: 'same', words, scrambled, clips: [{ suffix: '', text: words }] };
  if (nobodyKnows && hasWords(scrambled)) return { mode: 'scrambled', words, scrambled, clips: [{ suffix: '-scrambled', text: scrambled }] };
  if (hasWords(scrambled)) {
    return { mode: 'both', words, scrambled, clips: [{ suffix: '', text: words }, { suffix: '-scrambled', text: scrambled }] };
  }
  return { mode: 'real', words, scrambled, clips: [{ suffix: '', text: words }] };
}

/** The chat line's audioUrl and audioScrambledUrl, given the clip references made for the plan (by suffix). */
export function audioFields(plan, refs) {
  switch (plan.mode) {
    case 'same': return { audioUrl: refs[''], audioScrambledUrl: refs[''] };
    case 'scrambled': return { audioUrl: refs['-scrambled'], audioScrambledUrl: refs['-scrambled'] };
    case 'both': return { audioUrl: refs[''], audioScrambledUrl: refs['-scrambled'] };
    case 'real': return { audioUrl: refs[''] };
    default: return {};
  }
}
