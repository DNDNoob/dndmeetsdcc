import type { Mob, NpcSpeechVoice } from '../gameData';

/** Where a line is read aloud, tried in this order: online services first, Kokoro in this browser last. */
export type VoiceEngine = 'gemini' | 'groq' | 'elevenlabs' | 'kokoro';
export const VOICE_ENGINES: { id: VoiceEngine; name: string }[];
export function engineName(id: VoiceEngine): string;

export interface CatalogVoice {
  id: string;
  name: string;
  gender: 'man' | 'woman';
  accent?: string;      // e.g. American, British
  note?: string;        // how it sounds, e.g. "Gravelly"
  deep?: boolean;       // suits gruff, old or big speakers
  bright?: boolean;     // suits quick, young or small speakers
  good?: boolean;       // Kokoro: the clearer voices, used when picking automatically
}

export const KOKORO_VOICES: CatalogVoice[];
export const GEMINI_VOICES: CatalogVoice[];
export const GROQ_VOICES: CatalogVoice[];
export function voiceLabel(v: CatalogVoice): string;

/** Creature sounds: an effect put on any voice so a goblin squeaks and a dragon rumbles. */
export interface CreatureSound { id: string; name: string; words: string[] }
export const CREATURE_SOUNDS: CreatureSound[];
export function creatureSoundName(id?: string): string;

export const NPC_SPEED_MIN: number;
export const NPC_SPEED_MAX: number;

export type VoiceMob = Pick<Mob, 'id' | 'name'> & Partial<Pick<Mob, 'description' | 'personality'>>;

/** What an NPC should sound like, worked out from its notes. Same NPC, same result. */
export interface VoiceTraits {
  gender: 'man' | 'woman';
  british: boolean;
  deep: boolean;
  quick: boolean;
  seed: number;
  speed: number;
  /** How to say it, for services that take directions (Gemini, Groq) */
  manner: string;
  /** Creature sound effect put on the clip, if any */
  sound?: string;
}

/** The notes an NPC's voice is worked out from, lowercased. */
export function voiceNotes(mob: VoiceMob): string;
/** Whether any of the words appears in the (lowercased) text as a whole word. */
export function has(text: string, words: string[]): boolean;
export function voiceTraits(speakerId: string, mob: VoiceMob | undefined, pick?: NpcSpeechVoice): VoiceTraits;
/** The catalog voice that best fits the traits. */
export function fitVoice(catalog: CatalogVoice[], t: VoiceTraits, opts?: { goodOnly?: boolean }): CatalogVoice | undefined;
/** The Kokoro voice for a speaker: the DM's pick, else one that fits its notes. */
export function kokoroVoice(t: VoiceTraits, pick?: NpcSpeechVoice): string;
