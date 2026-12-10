// Run with: npm run test:npc
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPcVoicer, createVoiceClient, voiceDescription, voiceId, wavToClipBase64 } from './pcvoice.mjs';
import { parseWav } from './wav.mjs';
import { voiceUrlFromEnv } from './env.mjs';

/** A 16-bit mono WAV of a sine tone, with trailing near-silence. */
function wav(rate = 24000, seconds = 0.4, hz = 220) {
  const n = Math.round(rate * seconds);
  const out = new Uint8Array(44 + n * 2);
  const v = new DataView(out.buffer);
  const tag = (at, s) => { for (let i = 0; i < s.length; i++) v.setUint8(at + i, s.charCodeAt(i)); };
  tag(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); tag(8, 'WAVE'); tag(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  tag(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.round(8000 * Math.sin((2 * Math.PI * hz * i) / rate)), true);
  return out;
}

const barkeep = { id: 'barkeep', name: 'Old Brannoc', description: 'gruff old dwarven barkeep', personality: { voice: 'gravelly, slow and dry', attitude: 'weary but kind' } };

test('voice ids match the server pattern, are stable, and are shared by creature copies', () => {
  const re = /^[a-z0-9][a-z0-9._-]{0,79}$/;
  const id = voiceId('Room ABC_1', 'goblin~1');
  assert.match(id, re);
  assert.equal(id, voiceId('Room ABC_1', 'goblin~2'));
  assert.notEqual(id, voiceId('Other room', 'goblin~1'));
  assert.match(voiceId('', ''), re);
  assert.match(voiceId('R'.repeat(300), 'Ünï/cødé!!'.repeat(40)), re);
  assert.ok(voiceId('R'.repeat(300), 'x'.repeat(300)).length <= 80);
  assert.notEqual(voiceId('r', 'Ab'), voiceId('r', 'aB')); // sanitizing alone would collide
});

test('descriptions come from the NPC notes, are short, and do not change between copies', () => {
  const d = voiceDescription(barkeep);
  assert.match(d, /^Old dwarf man/);
  assert.match(d, /gravelly, slow and dry/);
  assert.match(d, /Weary but kind\.$/);
  assert.ok(d.length <= 500);
  assert.equal(voiceDescription({ ...barkeep, id: 'barkeep~3', name: 'Old Brannoc C' }), d);
  assert.notEqual(voiceDescription({ ...barkeep, personality: { voice: 'bright and chirpy' } }), d);
  assert.equal(voiceDescription({ id: 'z', name: 'Z', personality: { voice: 'x'.repeat(2000) } }).length <= 500, true);
  assert.match(voiceDescription({ id: 'lady', name: 'Lady Vesper', description: 'a posh noble lady' }), /^Woman.*British accent/);
});

test('WAV to clip: parses, trims, and makes a base64 MP3', () => {
  const bytes = wav();
  const { samples, rate } = parseWav(bytes);
  assert.equal(rate, 24000);
  assert.equal(samples.length, 9600);
  const mp3 = Buffer.from(wavToClipBase64(bytes), 'base64');
  assert.ok(mp3.length > 200);
  assert.equal(mp3[0], 0xff);                 // MPEG frame sync
  assert.equal(mp3[1] & 0xe0, 0xe0);
  assert.throws(() => parseWav(new Uint8Array(20)), /Not a WAV/);
});

test('NPC_VOICE_URL: default in queue mode, off otherwise, empty turns it off', () => {
  assert.equal(voiceUrlFromEnv({}, true), 'http://127.0.0.1:7798');
  assert.equal(voiceUrlFromEnv({}, false), '');
  assert.equal(voiceUrlFromEnv({ NPC_VOICE_URL: '' }, true), '');
  assert.equal(voiceUrlFromEnv({ NPC_VOICE_URL: 'http://pc:1234/' }, false), 'http://pc:1234');
});

// ── a fake voice server ──

function fakeServer({ loaded = true, speech = 'ok' } = {}) {
  const calls = [];
  const mode = { speech };
  const fetchImpl = async (url, init = {}) => {
    const path = new URL(url).pathname;
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ path, body });
    const json = (status, data, headers = {}) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', ...headers } });
    if (path === '/health') return json(200, { ok: true, loaded, busy: false, paused: null });
    if (path === '/voices/design') return json(200, { id: body.id, created: true, seconds: 6 });
    if (path === '/v1/audio/speech') {
      if (mode.speech === '503') return json(503, { error: 'paused: game mode', retry_after: 30 });
      if (mode.speech === '404') return json(404, { error: 'unknown voice' });
      return new Response(wav(), { status: 200, headers: { 'Content-Type': 'audio/wav' } });
    }
    return json(404, {});
  };
  return { fetchImpl, calls, mode };
}

function setup(opts = {}, voicerOpts = {}) {
  let t = 100_000;
  const server = fakeServer(opts);
  const client = createVoiceClient({ url: 'http://127.0.0.1:7798', fetchImpl: server.fetchImpl, now: () => t });
  const clips = [];
  const updates = [];
  const voicer = createPcVoicer({
    client, now: () => t,
    writeClip: async (roomId, id, data) => { clips.push({ roomId, id, data }); },
    updateMessage: async (roomId, id, fields) => { updates.push({ roomId, id, fields }); },
    ...voicerOpts,
  });
  const claim = (over = {}) => voicer.claim({
    roomId: 'room1', mob: barkeep, settings: { speech: true }, crawlers: [{ id: 'c', languages: ['worldspeech'] }],
    message: { id: 'chat-1', authorType: 'npc', authorId: 'barkeep', authorName: 'Old Brannoc', text: 'Aye, the ale is cold.', language: 'worldspeech', createdAt: t },
    ...over,
  });
  // A new NPC's first line goes to the browser while its voice is designed; prime() does that first line.
  const prime = async (over = {}) => { assert.equal(await claim(over), null); await voicer.idle(); };
  return { server, client, voicer, clips, updates, claim, prime, advance: (ms) => { t += ms; } };
}

test('a line is voiced: voice designed once, clip saved in the npcClips format, chat line gets audioUrl', async () => {
  const s = setup();
  await s.prime();
  const job = await s.claim();
  assert.ok(job);
  await job.run();
  assert.equal(s.server.calls.filter((c) => c.path === '/voices/design').length, 1);
  assert.equal(s.server.calls.find((c) => c.path === '/v1/audio/speech').body.response_format, 'wav');
  assert.equal(s.clips.length, 1);
  assert.deepEqual(Object.keys(s.clips[0].data).sort(), ['createdAt', 'data', 'id']);
  assert.equal(s.clips[0].id, 'chat-1');
  assert.deepEqual(s.updates, [{ roomId: 'room1', id: 'chat-1', fields: { audioUrl: 'npc-clip:chat-1' } }]);
  assert.equal(s.voicer.stats.voiced, 1);
  // second line: the voice is already designed
  await (await s.claim({ message: { id: 'chat-2', authorType: 'npc', authorId: 'barkeep', authorName: 'Old Brannoc', text: 'Another.', language: 'worldspeech', createdAt: 100_000 } })).run();
  assert.equal(s.server.calls.filter((c) => c.path === '/voices/design').length, 1);
});

test('a changed description redesigns the voice', async () => {
  const s = setup();
  await s.prime();
  await (await s.claim()).run();
  s.advance(61_000);   // warm-ups are at most once a minute per voice
  await s.prime({ mob: { ...barkeep, personality: { voice: 'squeaky' } } });
  await (await s.claim({ mob: { ...barkeep, personality: { voice: 'squeaky' } } })).run();
  assert.equal(s.server.calls.filter((c) => c.path === '/voices/design').length, 2);
});

test('players who do not know the language get a second clip', async () => {
  const s = setup();
  await s.prime();
  const job = await s.claim({
    crawlers: [{ id: 'a', languages: ['dervish'] }, { id: 'b', languages: ['worldspeech'] }],
    message: { id: 'chat-9', authorType: 'npc', authorId: 'barkeep', authorName: 'Old Brannoc', text: 'Welcome in.', language: 'dervish', createdAt: 100_000 },
  });
  await job.run();
  assert.deepEqual(s.clips.map((c) => c.id), ['chat-9', 'chat-9-scrambled']);
  assert.deepEqual(s.updates[0].fields, { audioUrl: 'npc-clip:chat-9', audioScrambledUrl: 'npc-clip:chat-9-scrambled' });
});

test('503 (game mode): the line is marked failed so the browser voices it, and the PC steps aside', async () => {
  const s = setup();
  await s.prime();
  s.server.mode.speech = '503';
  const job = await s.claim();
  await job.run();
  assert.equal(s.clips.length, 0);
  assert.deepEqual(s.updates, [{ roomId: 'room1', id: 'chat-1', fields: { voicedBy: 'failed' } }]);
  assert.equal(s.voicer.stats.failed, 1);
  // the server is left alone until retry_after has passed
  assert.equal(await s.claim(), null);
  s.advance(31_000);
  assert.ok(await s.claim());
});

test('an unknown voice (server restarted) is designed again once', async () => {
  let calls = 0;
  const s = setup();
  const original = s.server.fetchImpl;
  const client = createVoiceClient({
    url: 'http://x', now: () => 100_000,
    fetchImpl: async (url, init) => (new URL(url).pathname === '/v1/audio/speech' && calls++ === 0 ? new Response('{}', { status: 404 }) : original(url, init)),
  });
  const updates = [];
  const voicer = createPcVoicer({ client, now: () => 100_000, writeClip: async () => {}, updateMessage: async (r, id, f) => { updates.push(f); } });
  const line = { roomId: 'r', mob: barkeep, settings: { speech: true }, crawlers: [], message: { id: 'm0', authorType: 'npc', authorId: 'barkeep', text: 'Hi', language: 'worldspeech', createdAt: 100_000 } };
  assert.equal(await voicer.claim(line), null);   // first line: designs the voice (and its warm-up uses up the one 404)
  await voicer.idle();
  calls = 0;
  const job = await voicer.claim({ roomId: 'r', mob: barkeep, settings: { speech: true }, crawlers: [], message: { id: 'm', authorType: 'npc', authorId: 'barkeep', text: 'Hi there', language: 'worldspeech', createdAt: 100_000 } });
  await job.run();
  assert.deepEqual(updates, [{ audioUrl: 'npc-clip:m' }]);
});

test('lines the PC leaves to the browser', async () => {
  const base = { id: 'chat-1', authorType: 'npc', authorId: 'barkeep', authorName: 'Old Brannoc', text: 'Aye.', language: 'worldspeech', createdAt: 100_000 };
  assert.equal(await setup().claim({ settings: { speech: false } }), null);                                  // DM's Spoken voices is off
  assert.equal(await setup().claim({ message: { ...base, language: 'base64' } }), null);                      // droid
  assert.equal(await setup().claim({ message: { ...base, language: 'mindspeech' } }), null);                  // silent
  assert.equal(await setup().claim({ message: { ...base, language: 'spanish', text: 'Hola' } }), null);        // real language
  assert.equal(await setup().claim({ settings: { speech: true, voices: { barkeep: { elevenlabs: 'abc' } } } }), null);
  assert.equal(await setup().claim({ mob: { ...barkeep, description: 'a huge troll' } }), null);              // creature sound
  assert.equal(await setup().claim({ settings: { speech: true, voices: { barkeep: { sound: 'dragon' } } } }), null);
  const cold = setup({ loaded: false });                                                                       // model not loaded: warm it, browser covers this line
  assert.equal(await cold.claim(), null);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(cold.server.calls.filter((c) => c.path === '/voices/design').length, 1);                      // the warm-up designs the voice and loads the model
});

test('server down: no claim, no error', async () => {
  const client = createVoiceClient({ url: 'http://127.0.0.1:1', fetchImpl: async () => { throw new Error('fetch failed'); } });
  const voicer = createPcVoicer({ client, writeClip: async () => {}, updateMessage: async () => {} });
  const job = await voicer.claim({ roomId: 'r', mob: barkeep, settings: { speech: true }, crawlers: [], message: { id: 'm', authorType: 'npc', authorId: 'barkeep', text: 'Hi there', createdAt: Date.now() } });
  assert.equal(job, null);
  assert.equal(client.status().ok, false);
  assert.equal(createVoiceClient({ url: '' }).enabled, false);
});

test('a job that waited too long gives up and hands the line to the browser', async () => {
  const s = setup();
  await s.prime();
  const job = await s.claim();
  s.advance(40_000);
  await job.run();
  assert.equal(s.clips.length, 0);
  assert.deepEqual(s.updates[0].fields, { voicedBy: 'failed' });
});
