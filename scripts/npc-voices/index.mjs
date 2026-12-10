#!/usr/bin/env node
/**
 * NPC voices: runs on the DM's computer next to Ollama and makes NPCs talk in Show Time.
 *
 * It signs in to Firebase with its own account, watches the DM's campaigns, and while a
 * game is running it reads the chat and game state, decides when an NPC would speak,
 * asks the local model for one line, and posts it to the game chat. Players see the line
 * in the chat and as a speech bubble over the NPC on the map.
 *
 * Setup (once):   node scripts/npc-voices/index.mjs --setup --dm <your in-game username>
 * Run:            node scripts/npc-voices/index.mjs           (or: npm run npc-voices)
 *
 * Dry run of the PC voices (no Firestore):
 *   node scripts/npc-voices/index.mjs --voice-test '<NPC json or @file.json>' "A line to say" [--out clip.mp3]
 *
 * Reads the app's Firebase config (VITE_FIREBASE_*) from .env and its own settings from
 * .env.npc (written by --setup). See scripts/npc-voices/README.md.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import http from 'http';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { initializeApp } from 'firebase/app';
import { getAuth, signInWithEmailAndPassword, createUserWithEmailAndPassword, connectAuthEmulator } from 'firebase/auth';
import {
  initializeFirestore, collection, onSnapshot, query, where, getDocs, doc, setDoc, updateDoc, deleteDoc, connectFirestoreEmulator,
} from 'firebase/firestore';
import { NpcRoom, DEFAULT_NPC_CONFIG } from '../../src/lib/npc/engine.mjs';
import { createKeepWarm } from './keepwarm.mjs';
import { loadEnvFile, voiceUrlFromEnv } from './env.mjs';
import { createPcVoicer, createVoiceClient } from './pcvoice.mjs';

// Dry run of the PC voices: no Firebase, no campaigns (see voice-test.mjs)
if (process.argv.includes('--voice-test')) {
  const { runVoiceTest } = await import('./voice-test.mjs');
  process.exit(await runVoiceTest(process.argv.slice(2)));
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');

// ── settings ─────────────────────────────────────────────────────────────────

const NPC_ENV_FILE = path.join(ROOT, '.env.npc');
const env = { ...loadEnvFile(path.join(ROOT, '.env')), ...loadEnvFile(NPC_ENV_FILE), ...process.env };
const num = (v, d) => (v !== undefined && v !== '' && !Number.isNaN(Number(v)) ? Number(v) : d);

const OLLAMA_URL = (env.OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/$/, '');
// Queue mode: OLLAMA_URL points at the main PC's job queue (/ollama or /ollama-<name>), which speaks Ollama's API
// and manages GPU turns and memory itself.
const urlPath = (() => { try { return new URL(OLLAMA_URL).pathname; } catch { return ''; } })();

const CONFIG = {
  ollamaUrl: OLLAMA_URL,
  viaQueue: env.NPC_VIA_QUEUE === '1' || /^\/ollama(-[^/]+)?\/?$/.test(urlPath),
  statusPort: num(env.NPC_STATUS_PORT, 7796),
  presenceMs: num(env.NPC_PRESENCE_SECONDS, 120) * 1000,
  // The 4B instruct model was the quickest on the DM laptop (about 0.3 s a line, all on the GPU); qwen3:14b no longer fits in its free memory
  models: { quality: env.NPC_MODEL_QUALITY || 'qwen3:8b', fast: env.NPC_MODEL_FAST || 'qwen3:4b-instruct-2507-q4_K_M' },
  // Free RAM needed before loading each model (GB). Bigger models split across GPU and RAM.
  minFreeGB: { quality: num(env.NPC_QUALITY_MIN_FREE_GB, 4), fast: num(env.NPC_FAST_MIN_FREE_GB, 2.5) },
};

// Timers shared with the online brain (src/lib/npc/engine.mjs); env overrides for testing
const ENGINE_CONFIG = {
  ...DEFAULT_NPC_CONFIG,
  nearDistance: num(env.NPC_NEAR_DISTANCE, DEFAULT_NPC_CONFIG.nearDistance),        // map-% units
  npcCooldownMs: num(env.NPC_COOLDOWN_SECONDS, DEFAULT_NPC_CONFIG.npcCooldownMs / 1000) * 1000,
  globalGapMs: num(env.NPC_GLOBAL_GAP_SECONDS, DEFAULT_NPC_CONFIG.globalGapMs / 1000) * 1000,
  idleSilenceMs: num(env.NPC_IDLE_SECONDS, DEFAULT_NPC_CONFIG.idleSilenceMs / 1000) * 1000,
  unloadAfterMs: num(env.NPC_UNLOAD_MINUTES, 20) * 60_000,
  memoryQuietMs: num(env.NPC_MEMORY_QUIET_SECONDS, DEFAULT_NPC_CONFIG.memoryQuietMs / 1000) * 1000,
};

const log = (...args) => console.log(new Date().toISOString(), ...args);
const warn = (...args) => console.warn(new Date().toISOString(), ...args);

// Local voice server (NPC_VOICE_URL): reads NPC lines aloud on this PC. Off unless set, except in queue / always-on mode.
const VOICE_URL = voiceUrlFromEnv(env, CONFIG.viaQueue);

// ── setup ────────────────────────────────────────────────────────────────────

const firebaseConfig = {
  apiKey: env.VITE_FIREBASE_API_KEY,
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: env.VITE_FIREBASE_APP_ID,
};
if (!firebaseConfig.apiKey || !firebaseConfig.projectId) {
  console.error('Missing Firebase config. Put the VITE_FIREBASE_* values in .env at the repo root.');
  process.exit(1);
}

const app = initializeApp(firebaseConfig);
const db = initializeFirestore(app, { ignoreUndefinedProperties: true });
const auth = getAuth(app);
// Local testing only: NPC_EMULATOR=1 talks to the Firebase emulators instead of the real project
if (env.NPC_EMULATOR === '1') {
  connectFirestoreEmulator(db, '127.0.0.1', 8080);
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
}

const args = process.argv.slice(2);
const argValue = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };

async function runSetup() {
  const dm = argValue('--dm') || env.NPC_DM_USERNAME;
  if (!dm) {
    console.error('Usage: node scripts/npc-voices/index.mjs --setup --dm <your in-game username>');
    process.exit(1);
  }
  let { NPC_EMAIL: email, NPC_PASSWORD: password } = loadEnvFile(NPC_ENV_FILE);
  if (!email || !password) {
    email = `npc-voices-${crypto.randomBytes(5).toString('hex')}@npc-voices.invalid`;
    password = crypto.randomBytes(24).toString('base64url');
    await createUserWithEmailAndPassword(auth, email, password);
    log('Created the NPC voices account.');
  } else {
    await signInWithEmailAndPassword(auth, email, password);
  }
  fs.writeFileSync(NPC_ENV_FILE, [
    '# NPC voices settings (keep this file private; it is git-ignored)',
    `NPC_EMAIL=${email}`,
    `NPC_PASSWORD=${password}`,
    `NPC_DM_USERNAME=${dm}`,
    '',
  ].join('\n'));
  console.log(`Saved ${path.relative(ROOT, NPC_ENV_FILE)}.`);
  console.log(`NPC voices account uid: ${auth.currentUser.uid}`);
  console.log('Firestore rules must allow this uid to write rooms/{room}/chatMessages and rooms/{room}/npcAi.');
  process.exit(0);
}

// ── Ollama ───────────────────────────────────────────────────────────────────

async function ollama(pathname, body) {
  const res = await fetch(`${CONFIG.ollamaUrl}${pathname}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`Ollama ${pathname} ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

async function loadedModels() {
  try { return ((await ollama('/api/ps')).models || []).map((m) => m.name || m.model); } catch { return null; }
}

async function chat(model, system, user, { maxTokens = 80, temperature = 0.8, json = false } = {}) {
  const res = await ollama('/api/chat', {
    model,
    stream: false,
    ...(json ? { format: 'json' } : {}),
    think: false,
    keep_alive: '30m',
    options: { num_ctx: 4096, temperature, num_predict: maxTokens },
    messages: [
      ...(system ? [{ role: 'system', content: system }] : []),
      { role: 'user', content: user },
    ],
  });
  return res.message?.content ?? '';
}

/** Installed models from GET /api/tags: [{ name, sizeGB }], or null when the model server isn't answering. */
async function installedModels() {
  try {
    const tags = await ollama('/api/tags');
    return (tags.models || [])
      .map((m) => ({ name: m.name || m.model, sizeGB: Math.round(((m.size || 0) / 1024 ** 3) * 10) / 10 }))
      .filter((m) => m.name && !/embed|rerank/i.test(m.name))
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch { return null; }
}

async function unloadAll() {
  // Through the queue an unload costs a GPU turn or a cloud call, and the queue frees memory itself
  if (CONFIG.viaQueue) return;
  const names = (await loadedModels()) || [];
  for (const name of names) {
    try { await ollama('/api/generate', { model: name, keep_alive: 0 }); } catch { /* already gone */ }
  }
  if (names.length) log('Unloaded', names.join(', '));
}

const freeGB = () => os.freemem() / 1024 ** 3;

/**
 * Pick the model to use: the DM's pick (localModel) or the Best quality / Fast choice if it fits in memory,
 * else the fast one. Returns { model, note, busy }. In queue mode the queue manages memory, so no RAM checks.
 */
async function chooseModel(choice, localModel) {
  const loaded = (await loadedModels()) ?? null;
  if (loaded === null) return { model: null, busy: true, note: "The PC's model server isn't answering" };
  const fits = (name, tier) => CONFIG.viaQueue || loaded.includes(name) || freeGB() >= CONFIG.minFreeGB[tier];
  const want = choice === 'fast' ? 'fast' : 'quality';
  let wantModel = CONFIG.models[want];
  let note = '';
  if (localModel) {
    const installed = await installedModels();
    if (installed === null) return { model: null, busy: true, note: "The PC's model server isn't answering" };
    if (installed.some((m) => m.name === localModel)) {
      if (fits(localModel, 'quality')) return { model: localModel, note: '' };
      wantModel = null; // too big for the free memory right now: fall back to the fast model
    } else {
      note = `${localModel} isn't installed on the PC; using ${CONFIG.models[want]}`;
    }
  }
  if (wantModel && fits(wantModel, want)) return { model: wantModel, note };
  if (want === 'quality' || !wantModel) {
    const fast = CONFIG.models.fast;
    if (fits(fast, 'fast')) {
      return { model: fast, note: note || 'Using the Fast model: close other apps on the PC for Best quality' };
    }
  }
  return { model: null, busy: true, note: 'Your PC is busy: not enough free memory to run a model' };
}

// Queue hold: keeps the chat model loaded while a game is live (queue mode only)
const keepWarm = createKeepWarm({
  ollamaUrl: CONFIG.ollamaUrl, viaQueue: CONFIG.viaQueue,
  getModel: () => ollamaLlm.chosen || CONFIG.models.fast,
  anyLive: () => [...rooms.values()].some((r) => r.live),
  log, warn,
});

/** The engine's model adapter for Ollama on this computer. */
const ollamaLlm = {
  chosen: null,
  async prepare(tier, opts) {
    const resumed = keepWarm.onActivity();
    const { model, note, busy } = await chooseModel(tier, opts?.model);
    this.chosen = model;
    if (resumed) keepWarm.refresh();
    return { label: model, note, busy };
  },
  async generate({ system, user, maxTokens, temperature, json }) {
    const model = this.chosen || CONFIG.models.fast;
    try {
      return { text: await chat(model, system, user, { maxTokens, temperature, json }), label: model };
    } catch (err) {
      // The bigger model can fail to load when memory is tight: answer with the fast one instead
      if (model === CONFIG.models.fast) throw err;
      warn(`${model} failed (${err.message}); using ${CONFIG.models.fast}`);
      this.chosen = CONFIG.models.fast;
      return { text: await chat(this.chosen, system, user, { maxTokens, temperature, json }), label: this.chosen };
    }
  },
  /** Game opened: load the model now so the first line is fast. Works through the queue and straight to Ollama. */
  async warm(tier, opts) {
    const { model } = await chooseModel(tier, opts?.model);
    if (!model) return;
    this.chosen = model;
    keepWarm.refresh();
    await ollama('/api/generate', { model, keep_alive: '30m' });
    log(`Loaded ${model} for the game`);
  },
  idle() {
    keepWarm.onIdle();
    return unloadAll();
  },
};

/** The PC brain is the local model only: online models run in the DM's browser (and cover when the PC is offline). */
const laptopLlm = () => ollamaLlm;

// ── keep the computer awake while a game runs (Windows) ──────────────────────

let keepAwakeProc = null;
function setKeepAwake(on) {
  if (process.platform !== 'win32') return;
  if (on && !keepAwakeProc) {
    const ps = [
      'Add-Type -Name W -Namespace K -MemberDefinition \'[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f);\';',
      '[K.W]::SetThreadExecutionState(0x80000001) | Out-Null;',
      'while ($true) { Start-Sleep -Seconds 60 }',
    ].join(' ');
    keepAwakeProc = spawn('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', ps], { stdio: 'ignore', windowsHide: true });
    keepAwakeProc.on('exit', () => { keepAwakeProc = null; });
  } else if (!on && keepAwakeProc) {
    keepAwakeProc.kill();
    keepAwakeProc = null;
  }
}

// ── campaigns ────────────────────────────────────────────────────────────────

const rooms = new Map();

// PC voices: clips go in rooms/{roomId}/npcClips (same format the DM's browser saves), then the chat line points at them
const voiceClient = createVoiceClient({ url: VOICE_URL });
const CLIP_LIFETIME_MS = 15 * 60_000;
const pcVoicer = createPcVoicer({
  client: voiceClient, log, warn,
  writeClip: (roomId, clipId, data) => setDoc(doc(db, `rooms/${roomId}/npcClips/${clipId}`), data),
  updateMessage: (roomId, messageId, fields) => updateDoc(doc(db, `rooms/${roomId}/chatMessages/${messageId}`), fields),
  // Clips nobody will play any more (the DM's browser does this too when it is open)
  sweep: async (roomId) => {
    const old = await getDocs(query(collection(db, `rooms/${roomId}/npcClips`), where('createdAt', '<', Date.now() - CLIP_LIFETIME_MS)));
    await Promise.all(old.docs.map((d) => deleteDoc(d.ref).catch(() => {})));
  },
});
function onRoomsChanged() {
  setKeepAwake([...rooms.values()].some((r) => r.live));
  keepWarm.onRoomsChanged();
}

// ── presence (npcAi/pc) and the local status page ───────────────────────────

const startedAt = Date.now();
let lastModels;          // last model list written (null = fetch failed, undefined = none yet)
let presenceTimer = null;
let statusServer = null;

async function writePresence(extra = {}) {
  const models = await installedModels();
  lastModels = models;
  const data = {
    heartbeatAt: Date.now(), host: os.hostname(), viaQueue: CONFIG.viaQueue,
    ...(models ? { models } : {}), ...extra,
  };
  await Promise.all([...rooms.keys()].map((id) =>
    setDoc(doc(db, `rooms/${id}/npcAi/pc`), data, { merge: true }).catch((e) => warn(`presence for ${id}:`, e.message))));
}

/** healthy / paused / unreachable, from the last health check (up to 30 s old) */
function voiceState() {
  const s = voiceClient.status();
  if (s.ok === undefined) return 'unknown';
  if (!s.ok) return 'unreachable';
  return s.paused ? `paused (${s.paused})` : 'healthy';
}

function startStatusServer() {
  statusServer = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({
      ok: true, host: os.hostname(), viaQueue: CONFIG.viaQueue, ollamaUrl: CONFIG.ollamaUrl,
      models: lastModels ?? [],
      keepWarm: keepWarm.status(),
      voice: voiceClient.enabled
        ? { ...voiceClient.status(), state: voiceState(), voiced: pcVoicer.stats.voiced, failed: pcVoicer.stats.failed, lastVoicedAt: pcVoicer.stats.lastVoicedAt ? new Date(pcVoicer.stats.lastVoicedAt).toISOString() : null, lastError: pcVoicer.stats.lastError ?? voiceClient.status().lastError }
        : { enabled: false },
      rooms: [...rooms.entries()].map(([id, r]) => ({ id, name: r.name, live: !!r.live })),
      startedAt: new Date(startedAt).toISOString(),
    }));
  });
  statusServer.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      log('NPC voices is already running');
      process.exit(0);
    }
    warn('Status server:', err.message);
  });
  return new Promise((resolve) => statusServer.listen(CONFIG.statusPort, '127.0.0.1', resolve));
}

async function main() {
  if (args.includes('--setup')) return runSetup();

  const { NPC_EMAIL: email, NPC_PASSWORD: password } = env;
  const dmUsername = env.NPC_DM_USERNAME;
  if (!email || !password || !dmUsername) {
    console.error('Not set up yet. Run: node scripts/npc-voices/index.mjs --setup --dm <your in-game username>');
    process.exit(1);
  }
  await startStatusServer(); // single instance: exits if another copy already holds the port
  await signInWithEmailAndPassword(auth, email, password);
  log(`Signed in as NPC voices (${auth.currentUser.uid})`);

  const profiles = await getDocs(query(collection(db, 'userProfiles'), where('username', '==', dmUsername)));
  if (profiles.empty) {
    console.error(`No user with the username "${dmUsername}". Check NPC_DM_USERNAME in .env.npc.`);
    process.exit(1);
  }
  const dmUid = profiles.docs[0].id;
  log(`Serving campaigns run by ${dmUsername}`);

  if (voiceClient.enabled) {
    const h = await voiceClient.health({ force: true });
    log(h.ok ? `Voice server is running at ${VOICE_URL}${h.paused ? ` (paused: ${h.paused})` : ''}` : `Voice server isn't answering at ${VOICE_URL}; the browser voices lines until it is`);
  }

  const ollamaUp = await loadedModels();
  log(ollamaUp === null ? `Warning: Ollama isn't answering at ${CONFIG.ollamaUrl}` : `Ollama is running at ${CONFIG.ollamaUrl}`);
  if (CONFIG.viaQueue) log('Queue mode: the job queue manages memory; models are never unloaded from here');

  onSnapshot(query(collection(db, 'campaigns'), where('ownerId', '==', dmUid)), (snap) => {
    const ids = new Set(snap.docs.map((d) => d.id));
    for (const d of snap.docs) {
      if (!rooms.has(d.id)) {
        rooms.set(d.id, new NpcRoom({
          db, roomId: d.id, name: d.data().name || d.id, role: 'laptop', llm: laptopLlm(),
          config: ENGINE_CONFIG, log, warn, onLiveChange: onRoomsChanged, voice: voiceClient.enabled ? pcVoicer : undefined,
        }));
        log(`Watching campaign "${d.data().name || d.id}"`);
      }
    }
    for (const [id, room] of rooms) {
      if (!ids.has(id)) { room.dispose(); rooms.delete(id); }
    }
    onRoomsChanged();
    writePresence().catch(() => {}); // new campaigns get their pc doc straight away
  }, (e) => warn('campaigns listener', e.message));

  // Presence: on the interval only, to stay within Firestore's free tier. The model list is part of each write.
  presenceTimer = setInterval(() => writePresence().catch(() => {}), CONFIG.presenceMs);

  const shutdown = async () => {
    log('Shutting down');
    clearInterval(presenceTimer);
    for (const room of rooms.values()) room.dispose();
    setKeepAwake(false);
    await Promise.all([...rooms.keys()].map((id) =>
      setDoc(doc(db, `rooms/${id}/npcAi/pc`), { heartbeatAt: 0 }, { merge: true }).catch(() => {}))); // offline: online models cover
    statusServer?.close();
    await keepWarm.release().catch(() => {});
    await unloadAll().catch(() => {});
    setTimeout(() => process.exit(0), 1500);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

process.on('unhandledRejection', (err) => warn('Unhandled error:', err?.message ?? err));

main().catch((err) => {
  console.error('NPC voices failed to start:', err.message);
  process.exit(1);
});
