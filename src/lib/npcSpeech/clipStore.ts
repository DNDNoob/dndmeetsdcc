// Spoken NPC voice clips live in Firestore as small MP3s (rooms/{roomId}/npcClips/{id}), not in
// Storage: Storage's free daily download allowance is shared with the maps and runs out.
import { collection, deleteDoc, doc, getDoc, getDocs, query, setDoc, where } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { CLIP_RATE, CLIP_REF_PREFIX, floatToPcm16, pcmToClipBase64 } from './mp3.mjs';

export { CLIP_REF_PREFIX };

const clipsPath = (roomId: string) => `rooms/${roomId}/npcClips`;

/** Any clip (WAV or MP3) as a mono 22 kHz MP3, base64-encoded. */
export async function compressClip(clip: Blob): Promise<string> {
  const decoder = new OfflineAudioContext(1, 1, CLIP_RATE);
  const input = await decoder.decodeAudioData(await clip.arrayBuffer());
  const ctx = new OfflineAudioContext(1, Math.max(1, Math.ceil(input.duration * CLIP_RATE)), CLIP_RATE);
  const source = ctx.createBufferSource();
  source.buffer = input;
  source.connect(ctx.destination);
  source.start();
  const samples = (await ctx.startRendering()).getChannelData(0);
  return pcmToClipBase64(floatToPcm16(samples), CLIP_RATE);
}

/** Saves a clip and returns the reference to put on the chat line. */
export async function saveClip(roomId: string, id: string, clip: Blob, createdAt: number): Promise<string> {
  if (!db) throw new Error('No database connection');
  const data = await compressClip(clip);
  await setDoc(doc(db, clipsPath(roomId), id), { id, data, createdAt });
  return CLIP_REF_PREFIX + id;
}

/** Something an <audio> element can play: the clip from Firestore, or an older Storage address as is. */
export async function clipSource(roomId: string | null | undefined, ref: string): Promise<string> {
  if (!ref.startsWith(CLIP_REF_PREFIX)) return ref;
  if (!db || !roomId) throw new Error('No database connection');
  const snap = await getDoc(doc(db, clipsPath(roomId), ref.slice(CLIP_REF_PREFIX.length)));
  const data = snap.data()?.data;
  if (typeof data !== 'string') throw new Error('Voice clip is gone');
  return `data:audio/mpeg;base64,${data}`;
}

/** Deletes clips saved before the cutoff. */
export async function sweepClips(roomId: string, cutoff: number): Promise<void> {
  if (!db) return;
  const old = await getDocs(query(collection(db, clipsPath(roomId)), where('createdAt', '<', cutoff)));
  await Promise.all(old.docs.map(d => deleteDoc(d.ref).catch(() => {})));
}
