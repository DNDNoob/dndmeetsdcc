// NPC voices on the DM's PC: speaks NPC lines with the local voice server (see README "Voices on the PC").
// The server makes a voice from a short description of the NPC, then reads lines in it. A line goes to the chat
// as text first (marked voicedBy: 'pc'); the clip follows, in the same npcClips format the browser saves, and
// the line's audioUrl is set. If anything goes wrong the line is marked 'failed' and the DM's browser voices it.
import { has, voiceNotes, voiceTraits } from '../../src/lib/npcSpeech/voices.mjs';
import { PC_VOICE_GRACE_MS, audioFields, planLineSpeech } from '../../src/lib/npcSpeech/linePlan.mjs';
import { trimTrailingNoise } from '../../src/lib/npcSpeech/trim.mjs';
import { CLIP_REF_PREFIX, floatToPcm16, pcmToClipBase64 } from '../../src/lib/npcSpeech/mp3.mjs';
import { baseMobId } from '../../src/lib/npc/speakers.mjs';
import { REAL_LANGUAGES } from '../../src/lib/languageList.mjs';
import { parseWav } from './wav.mjs';

// ── voice ids and descriptions ───────────────────────────────────────────────

const hash8 = (s) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(16).padStart(8, '0');
};
const slug = (s, max) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max).replace(/-+$/, '');

/** The voice server's id for an NPC: [a-z0-9][a-z0-9._-]{0,79}, one per room and base mob (creature copies share it). */
export function voiceId(roomId, mobId) {
  const base = baseMobId(mobId);
  return `npc-${slug(roomId, 20) || 'room'}-${slug(base, 30) || 'npc'}-${hash8(`${roomId}/${base}`)}`;
}

const OLD = ['old', 'ancient', 'elderly', 'aged', 'elder', 'venerable', 'grandfather', 'grandmother', 'granny', 'crone', 'hag'];
const CHILD = ['child', 'kid', 'toddler', 'little girl', 'little boy'];
const YOUNG = ['young', 'teen', 'teenager', 'youth', 'boy', 'girl', 'apprentice'];
const RACES = {
  orc: ['orc', 'orcs', 'orcish'], dwarf: ['dwarf', 'dwarves', 'dwarven'], elf: ['elf', 'elves', 'elven'], gnome: ['gnome', 'gnomes'],
  goblin: ['goblin', 'goblins'], kobold: ['kobold', 'kobolds'], halfling: ['halfling', 'halflings'], troll: ['troll', 'trolls'],
  ogre: ['ogre', 'ogres'], giant: ['giant', 'giants'], dragon: ['dragon', 'dragons'], skeleton: ['skeleton', 'skeletal'], ghost: ['ghost', 'ghostly'], demon: ['demon', 'demonic'],
};

const sentence = (s, max) => String(s ?? '').replace(/\s+/g, ' ').trim().replace(/[.!\s]+$/, '').slice(0, max).trim();
const upFirst = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** Short, concrete description of how an NPC sounds, for the voice server's voice design. Same NPC, same text. */
export function voiceDescription(mob, pick) {
  const base = baseMobId(mob.id);
  // Always worked out for the base mob, so copies (Goblin A, B) share one description and one voice
  const t = voiceTraits(base, { ...mob, id: base }, pick);
  const notes = voiceNotes(mob);
  const age = has(notes, CHILD) ? 'child' : has(notes, OLD) ? 'old' : has(notes, YOUNG) ? 'young' : '';
  const race = Object.keys(RACES).find((r) => has(notes, RACES[r])) ?? '';
  const person = age === 'child' ? (t.gender === 'woman' ? 'girl' : 'boy') : t.gender;
  const who = upFirst([age && age !== 'child' ? age : '', race, person].filter(Boolean).join(' '));
  const pitch = t.deep && !t.quick ? (t.gender === 'woman' ? 'low husky voice' : 'low gravelly voice')
    : t.quick && !t.deep ? 'high bright voice' : age === 'child' ? 'high light voice' : 'warm mid-range voice';
  const pace = t.speed <= 0.95 ? 'slow and measured' : t.speed >= 1.08 ? 'quick and lively' : 'even pace';
  const accent = t.british ? 'British accent' : 'American accent';
  const style = sentence(mob.personality?.voice, 160).toLowerCase();
  // Don't say it twice when the DM's notes already do
  const said = (...words) => words.some((w) => style.includes(w));
  const mood = sentence(mob.personality?.attitude, 80);
  const text = `${[who, said('gravel', 'husky', 'deep', 'low', 'high', 'bright', 'squeak') ? '' : pitch, said('slow', 'quick', 'fast', 'rapid', 'measured') ? '' : pace, accent, style].filter(Boolean).join(', ')}.${mood ? ` ${upFirst(mood)}.` : ''}`;
  return text.length > 500 ? `${text.slice(0, 497)}...` : text;
}

// ── WAV to clip ──────────────────────────────────────────────────────────────

/** The voice server's WAV as a base64 MP3 for rooms/{roomId}/npcClips (trailing noise trimmed like the browser does). */
export function wavToClipBase64(wav) {
  const { samples, rate } = parseWav(wav);
  return pcmToClipBase64(floatToPcm16(trimTrailingNoise(samples, rate)), rate);
}

// ── the voice server ─────────────────────────────────────────────────────────

export class VoiceUnavailable extends Error {
  constructor(message, { retryAfter = 0 } = {}) { super(message); this.name = 'VoiceUnavailable'; this.retryAfter = retryAfter; }
}
export class VoiceUnknown extends Error {
  constructor(message) { super(message); this.name = 'VoiceUnknown'; }
}

export function createVoiceClient({ url, fetchImpl = fetch, now = Date.now, healthTtlMs = 30_000 }) {
  const base = (url || '').replace(/\/$/, '');
  let cached = null;       // { at, ok, loaded, busy, paused, error }
  let blockedUntil = 0;    // after a 503 the server is left alone until its retry_after
  let blockReason = '';
  const state = { lastError: null, lastOkAt: 0 };

  async function json(path, body, timeoutMs) {
    const res = await fetchImpl(`${base}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
    return res;
  }

  /** Health, cached for 30 s. Never throws: an unreachable server is { ok: false, error }. */
  async function health({ force = false } = {}) {
    if (!base) return { ok: false, error: 'off' };
    if (cached && !force && now() - cached.at < healthTtlMs) return withBlock(cached);
    try {
      const res = await json('/health', null, 3000);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const h = await res.json();
      cached = { at: now(), ok: h.ok !== false, loaded: !!h.loaded, busy: !!h.busy, paused: h.paused || null };
      state.lastOkAt = now();
    } catch (err) {
      cached = { at: now(), ok: false, error: err.message || String(err) };
      state.lastError = `Voice server: ${cached.error}`;
    }
    return withBlock(cached);
  }
  const withBlock = (h) => (h.ok && now() < blockedUntil ? { ...h, paused: h.paused || blockReason || 'busy' } : h);

  async function failure(res, what) {
    const text = (await res.text().catch(() => '')).slice(0, 200);
    let body = null;
    try { body = JSON.parse(text); } catch { /* not JSON */ }
    if (res.status === 503) {
      const retryAfter = Number(body?.retry_after) || 15;
      blockedUntil = now() + Math.min(retryAfter, 120) * 1000;
      blockReason = body?.error || 'busy';
      cached = null; // look again once the block is over
      throw new VoiceUnavailable(`${what}: ${blockReason}`, { retryAfter });
    }
    if (res.status === 404) throw new VoiceUnknown(`${what}: unknown voice`);
    throw new Error(`${what}: HTTP ${res.status} ${body?.error ?? text}`.trim());
  }

  /** Designs (or re-designs, if the description changed) a voice. Returns { id, created, seconds }. */
  async function design(id, description, { language = 'English', timeoutMs = 45_000 } = {}) {
    const res = await json('/voices/design', { id, description, language }, timeoutMs);
    if (!res.ok) await failure(res, 'Voice design');
    return res.json();
  }

  /** Reads text in a voice. Returns the WAV bytes. */
  async function speak(id, text, { timeoutMs = 45_000 } = {}) {
    const res = await json('/v1/audio/speech', { input: text.slice(0, 1000), voice: id, response_format: 'wav', stream: false }, timeoutMs);
    if (!res.ok) await failure(res, 'Voice speech');
    return new Uint8Array(await res.arrayBuffer());
  }

  return {
    enabled: !!base, url: base, health, design, speak,
    status: () => ({ url: base, ...(cached ?? {}), paused: cached && now() < blockedUntil ? (cached.paused || blockReason || 'busy') : cached?.paused ?? null, lastError: state.lastError }),
    noteError: (msg) => { state.lastError = msg; },
  };
}

// ── voicing lines ────────────────────────────────────────────────────────────

/**
 * @param {object} o
 * @param {ReturnType<typeof createVoiceClient>} o.client
 * @param {(roomId: string, clipId: string, doc: object) => Promise<void>} o.writeClip  rooms/{roomId}/npcClips/{clipId}
 * @param {(roomId: string, messageId: string, fields: object) => Promise<void>} o.updateMessage  merge into the chat line
 * @param {(roomId: string) => Promise<void>} [o.sweep]  delete old clips (called at most every 5 minutes per room)
 */
export function createPcVoicer({ client, writeClip, updateMessage, sweep, log = () => {}, warn = () => {}, now = Date.now, graceMs = PC_VOICE_GRACE_MS }) {
  const designed = new Map();   // voice id → description the server has
  const stats = { voiced: 0, failed: 0, lastVoicedAt: 0, lastError: null };
  const lastSweep = new Map();
  let chain = Promise.resolve();
  const lastWarmAt = new Map();   // voice id → when it was last warmed
  const enqueue = (fn) => { const p = chain.then(fn, fn); chain = p.catch(() => {}); return p; };

  async function ensureVoice(id, description) {
    if (designed.get(id) === description) return 0;
    const res = await client.design(id, description);
    designed.set(id, description);
    return res.seconds ?? 0;
  }

  async function speakText(id, description, text) {
    try {
      return await client.speak(id, text);
    } catch (err) {
      if (!(err instanceof VoiceUnknown)) throw err;
      designed.delete(id); // the server lost it (restart, cleanup): make it again once
      await ensureVoice(id, description);
      return client.speak(id, text);
    }
  }

  /** Designs the voice and reads a word, so the model is loaded for the next line. At most once a minute per voice. */
  function warm(id, description) {
    if (now() - (lastWarmAt.get(id) ?? 0) < 60_000) return;
    lastWarmAt.set(id, now());
    enqueue(async () => { await ensureVoice(id, description); await client.speak(id, 'Hm.'); })
      .catch((err) => warn(`Voice server warm-up failed: ${err.message}`));
  }

  /**
   * Decides whether the PC will voice a line about to be written. Returns null (the browser handles it) or { run }
   * to call after the line is written. The line must carry voicedBy: 'pc' when this returns a job.
   * @param {{ roomId: string, message: object, mob: object, settings: object, crawlers: object[] }} c
   */
  async function claim({ roomId, message, mob, settings, crawlers }) {
    if (!client.enabled || !settings?.speech) return null;          // the DM's "Spoken voices" setting
    const plan = planLineSpeech(message, crawlers ?? []);
    if (!plan || plan.mode === 'droid') return null;                 // droid beeps are made in the browser
    if (message.language && message.language in REAL_LANGUAGES) return null; // the voices are designed in English
    const pick = settings.voices?.[baseMobId(message.authorId)];
    if (pick?.elevenlabs) return null;                               // the DM chose an ElevenLabs voice for this NPC
    const traits = voiceTraits(baseMobId(message.authorId), mob, pick);
    if (traits.sound) return null;                                   // creature sounds need the browser's audio effects
    const h = await client.health();
    if (!h.ok || h.paused) return null;
    const id = voiceId(roomId, message.authorId);
    const description = voiceDescription(mob, pick);
    // Loading the model or designing a new voice takes too long for this line: the browser voices it, the next one is the PC's
    if (!h.loaded || designed.get(id) !== description) { warm(id, description); return null; }

    const deadline = message.createdAt + graceMs - 2000;
    return {
      voiceId: id, description, plan,
      run: () => enqueue(async () => {
        const t0 = now();
        try {
          if (now() > deadline) throw new Error('too late');
          await ensureVoice(id, description);
          const refs = {};
          for (const c of plan.clips) {
            if (now() > deadline) throw new Error('too late');
            const data = wavToClipBase64(await speakText(id, description, c.text));
            const clipId = `${message.id}${c.suffix}`;
            await writeClip(roomId, clipId, { id: clipId, data, createdAt: message.createdAt });
            refs[c.suffix] = CLIP_REF_PREFIX + clipId;
          }
          await updateMessage(roomId, message.id, audioFields(plan, refs));
          stats.voiced++;
          stats.lastVoicedAt = now();
          const chars = plan.clips.reduce((n, c) => n + c.text.length, 0);
          log(`[${roomId}] Voiced ${mob.name} on the PC: ${chars} chars, ${((now() - t0) / 1000).toFixed(1)} s`);
          if (sweep && now() - (lastSweep.get(roomId) ?? 0) > 5 * 60_000) {
            lastSweep.set(roomId, now());
            sweep(roomId).catch(() => {});
          }
        } catch (err) {
          stats.failed++;
          stats.lastError = `${mob.name}: ${err.message}`;
          client.noteError(stats.lastError);
          warn(`[${roomId}] PC voice for ${mob.name} failed (${err.message}); the browser will voice it`);
          await updateMessage(roomId, message.id, { voicedBy: 'failed' }).catch(() => {});
        }
      }),
    };
  }

  // idle: resolves when queued voice work (warm-ups, clips) is done
  return { claim, stats, idle: () => chain };
}
