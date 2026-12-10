// Dry run of the PC voices, no Firestore: designs the NPC's voice on the local voice server, reads one line and
// writes the clip (the same MP3 the players would get) to a file.
//
//   node scripts/npc-voices/index.mjs --voice-test '<npc json | @file.json>' "A line to say" [--out clip.mp3] [--wav raw.wav] [--room test-room]
//
// NPC fixture (a mob as the game stores it; only name matters, the rest shapes the voice):
//   {"id":"barkeep","name":"Old Brannoc","description":"A gruff old dwarven barkeep","personality":{"voice":"gravelly, slow and dry","attitude":"weary but kind"}}
// Optional "pick": the DM's voice picks ({"speed":0.9}), and "language" for the line (default Worldspeech).
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { loadEnvFile, voiceUrlFromEnv } from './env.mjs';
import { createVoiceClient, voiceDescription, voiceId, wavToClipBase64 } from './pcvoice.mjs';
import { planLineSpeech } from '../../src/lib/npcSpeech/linePlan.mjs';
import { voiceTraits } from '../../src/lib/npcSpeech/voices.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export async function runVoiceTest(argv) {
  const at = argv.indexOf('--voice-test');
  const npcArg = argv[at + 1];
  const line = argv[at + 2];
  const flag = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  if (!npcArg || !line || line.startsWith('--')) {
    console.error('Usage: node scripts/npc-voices/index.mjs --voice-test \'<npc json or @file.json>\' "A line to say" [--out clip.mp3] [--wav raw.wav] [--room id]');
    return 1;
  }
  let npc;
  try {
    npc = JSON.parse(npcArg.startsWith('@') ? fs.readFileSync(npcArg.slice(1), 'utf8') : npcArg);
  } catch (err) {
    console.error(`Couldn't read the NPC description: ${err.message}`);
    return 1;
  }
  if (!npc.name) npc.name = npc.id || 'NPC';
  if (!npc.id) npc.id = String(npc.name).toLowerCase().replace(/[^a-z0-9]+/g, '-');

  const env = { ...loadEnvFile(path.join(ROOT, '.env')), ...loadEnvFile(path.join(ROOT, '.env.npc')), ...process.env };
  const viaQueue = env.NPC_VIA_QUEUE === '1' || /\/ollama(-[^/]+)?\/?$/.test(env.OLLAMA_URL || '');
  const url = voiceUrlFromEnv(env, viaQueue) || voiceUrlFromEnv({}, true); // a dry run always has an address to try
  const client = createVoiceClient({ url });

  const plan = planLineSpeech({ authorType: 'npc', text: line, language: npc.language }, []);
  if (!plan || !plan.clips.length) {
    console.error(`Nothing to say: "${line}" has no words to read aloud (or is in a silent / droid language).`);
    return 1;
  }
  const { pick } = npc;
  const traits = voiceTraits(npc.id, npc, pick);
  const id = voiceId(flag('--room') || 'voice-test', npc.id);
  const description = voiceDescription(npc, pick);
  console.log(`Voice id:    ${id}\nDescription: ${description}`);
  if (traits.sound) console.log(`Note: this NPC has a creature sound (${traits.sound}); in the game the PC leaves it to the browser. Testing the plain voice.`);

  const h = await client.health({ force: true });
  if (!h.ok) { console.error(`Voice server isn't answering at ${url} (${h.error}). Start it, or set NPC_VOICE_URL.`); return 2; }
  if (h.paused) { console.error(`Voice server is paused (${h.paused}); try again later.`); return 2; }
  console.log(`Voice server at ${url}: ${h.loaded ? 'model loaded' : 'model not loaded yet (the first request may take about 30 s)'}`);

  try {
    let t = Date.now();
    const d = await client.design(id, description);
    console.log(`Designed: created=${d.created} in ${((Date.now() - t) / 1000).toFixed(1)} s (server says ${d.seconds ?? '?'} s)`);
    t = Date.now();
    const wav = await client.speak(id, plan.clips[0].text);
    console.log(`Spoke ${plan.clips[0].text.length} chars in ${((Date.now() - t) / 1000).toFixed(1)} s (${wav.length} bytes of WAV)`);
    const b64 = wavToClipBase64(wav);
    const out = path.resolve(flag('--out') || 'voice-test.mp3');
    fs.writeFileSync(out, Buffer.from(b64, 'base64'));
    console.log(`Clip: ${out} (${Math.round(b64.length / 1024)} KB as saved in the database)`);
    if (flag('--wav')) fs.writeFileSync(path.resolve(flag('--wav')), wav);
    return 0;
  } catch (err) {
    console.error(`Failed: ${err.message}`);
    return 3;
  }
}
