// Run with: npm run test:npc
import test from 'node:test';
import assert from 'node:assert/strict';
import { PC_VOICE_GRACE_MS, audioFields, isFreshLine, pcGraceEnd, pcVoicing, planLineSpeech, speakableText } from './linePlan.mjs';

const line = (over = {}) => ({ id: 'm1', authorType: 'npc', authorId: 'g~1', authorName: 'Goblin A', text: 'Hello there', language: 'worldspeech', createdAt: 1000, ...over });
const knows = (...languages) => ({ id: 'c', languages });

test('speakableText drops *actions*, emoji and extra spaces', () => {
  assert.equal(speakableText('*grins*  Well met \u{1F600}!'), 'Well met !');
});

test('silent languages, translations, non-NPC lines and wordless lines are not voiced', () => {
  assert.equal(planLineSpeech(line({ language: 'mindspeech' }), []), null);
  assert.equal(planLineSpeech(line({ language: 'ward-sign' }), []), null);
  assert.equal(planLineSpeech(line({ translationOf: 'x' }), []), null);
  assert.equal(planLineSpeech(line({ authorType: 'crawler' }), []), null);
  assert.equal(planLineSpeech(line({ text: '*nods*' }), []), null);
});

test('Base64 lines are droid chatter made in the browser', () => {
  const plan = planLineSpeech(line({ language: 'base64' }), []);
  assert.equal(plan.mode, 'droid');
  assert.deepEqual(plan.clips, []);
});

test('everyone understands: one clip of the words', () => {
  const plan = planLineSpeech(line(), [knows('worldspeech')]);
  assert.equal(plan.mode, 'real');
  assert.deepEqual(plan.clips, [{ suffix: '', text: 'Hello there' }]);
  assert.deepEqual(audioFields(plan, { '': 'npc-clip:m1' }), { audioUrl: 'npc-clip:m1' });
});

test('some players do not know the language: a second, scrambled clip', () => {
  const plan = planLineSpeech(line({ language: 'dervish' }), [knows('dervish'), knows('worldspeech')]);
  assert.equal(plan.mode, 'both');
  assert.deepEqual(plan.clips.map((c) => c.suffix), ['', '-scrambled']);
  assert.notEqual(plan.clips[1].text, 'Hello there');
  assert.deepEqual(audioFields(plan, { '': 'a', '-scrambled': 'b' }), { audioUrl: 'a', audioScrambledUrl: 'b' });
});

test('nobody knows the language: everyone hears the scrambled words once', () => {
  const plan = planLineSpeech(line({ language: 'dervish' }), [knows('worldspeech')]);
  assert.equal(plan.mode, 'scrambled');
  assert.equal(plan.clips.length, 1);
  assert.deepEqual(audioFields(plan, { '-scrambled': 'b' }), { audioUrl: 'b', audioScrambledUrl: 'b' });
});

test('real languages and gesture languages: one clip, no scrambling', () => {
  const spanish = planLineSpeech(line({ language: 'spanish', text: 'Hola amigo' }), [knows('worldspeech')]);
  assert.equal(spanish.mode, 'same');
  assert.deepEqual(audioFields(spanish, { '': 'a' }), { audioUrl: 'a', audioScrambledUrl: 'a' });
  const beast = planLineSpeech(line({ language: 'beast', text: 'Grr' }), [knows('worldspeech')]);
  assert.equal(beast.mode, 'real');
});

test('freshness', () => {
  assert.ok(isFreshLine({ createdAt: 100_000 }, 130_000));
  assert.ok(!isFreshLine({ createdAt: 100_000 }, 170_000));
  assert.ok(!isFreshLine({ createdAt: 100_000 }, 110_000, 200_000));
});

test('the browser waits for a PC-voiced line only until the grace period ends or the clip arrives', () => {
  const m = { createdAt: 10_000, voicedBy: 'pc' };
  assert.equal(pcGraceEnd(m), 10_000 + PC_VOICE_GRACE_MS);
  assert.ok(pcVoicing(m, 10_000 + 1000));
  assert.ok(!pcVoicing(m, 10_000 + PC_VOICE_GRACE_MS));                       // PC stalled: browser takes over
  assert.ok(!pcVoicing({ ...m, audioUrl: 'npc-clip:x' }, 11_000));           // clip arrived
  assert.ok(!pcVoicing({ ...m, voicedBy: 'failed' }, 11_000));               // PC gave up: browser now
  assert.ok(!pcVoicing({ createdAt: 10_000 }, 11_000));                      // never claimed
});
