// Clips are saved as small mono MP3s, base64-encoded (see clipStore.ts). The encoding is shared by the app and
// the NPC voices script on the DM's PC. Plain JavaScript (no build step). Types: mp3.d.mts
import { Mp3Encoder } from '@breezystack/lamejs';

/** The sample rate the browser saves clips at. The PC's voice server makes 24 kHz and keeps it (any MP3 plays). */
export const CLIP_RATE = 22050;
// Firestore documents top out at 1 MB, so long clips are squeezed harder
export const MAX_BASE64 = 900_000;

/** Samples in -1..1 as 16-bit PCM. */
export function floatToPcm16(samples) {
  const pcm = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return pcm;
}

export function encodeMp3(pcm, kbps, rate = CLIP_RATE) {
  const encoder = new Mp3Encoder(1, rate, kbps);
  const parts = [];
  for (let i = 0; i < pcm.length; i += 1152) parts.push(encoder.encodeBuffer(pcm.subarray(i, i + 1152)));
  parts.push(encoder.flush());
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

export function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Mono 16-bit PCM as a base64 MP3 that fits in a Firestore document (squeezed harder when long). */
export function pcmToClipBase64(pcm, rate = CLIP_RATE) {
  for (const kbps of [40, 24, 16]) {
    const b64 = toBase64(encodeMp3(pcm, kbps, rate));
    if (b64.length <= MAX_BASE64) return b64;
  }
  throw new Error('That line is too long to save as a voice clip');
}

/** A chat line's audioUrl that points at a clip in Firestore (rooms/{roomId}/npcClips/{id}) instead of a web address. */
export const CLIP_REF_PREFIX = 'npc-clip:';
