import type { ChatMessage, Crawler } from '../gameData';

export const FRESH_MS: number;
export const SILENT_LANGUAGES: string[];
export const DROID_LANGUAGES: string[];
export const PC_VOICE_GRACE_MS: number;
export function speakableText(text: string): string;
export function hasWords(text: string): boolean;
export function isFreshLine(m: Pick<ChatMessage, 'createdAt'>, now: number, activeSince?: number): boolean;
export function pcVoicing(m: Pick<ChatMessage, 'createdAt' | 'audioUrl'> & { voicedBy?: string }, now: number): boolean;
export function pcGraceEnd(m: Pick<ChatMessage, 'createdAt'>): number;

export type SpeechMode = 'droid' | 'same' | 'scrambled' | 'real' | 'both';
export interface LineSpeechPlan {
  mode: SpeechMode;
  words: string;
  scrambled: string;
  clips: { suffix: string; text: string }[];
}
export function planLineSpeech(
  m: Pick<ChatMessage, 'authorType' | 'text' | 'language' | 'translationOf'>,
  crawlers: Pick<Crawler, 'languages' | 'languageEffects' | 'itemLanguages' | 'telepathic'>[],
): LineSpeechPlan | null;
export function audioFields(plan: LineSpeechPlan, refs: Record<string, string>): Pick<ChatMessage, 'audioUrl' | 'audioScrambledUrl'>;
