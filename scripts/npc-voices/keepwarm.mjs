// Keep-warm hold for the PC job queue: while a game is live the queue holds image/music/tool jobs
// so the chat model stays loaded. See README "Keeping the model warm during a game".

/** Derive the queue's base URL and source name from OLLAMA_URL ('/ollama' or '/ollama-<name>'); null for plain Ollama. */
export function deriveQueue(ollamaUrl) {
  let u;
  try { u = new URL(ollamaUrl); } catch { return null; }
  const m = u.pathname.replace(/\/$/, '').match(/^(.*)\/ollama(?:-([^/]+))?$/);
  if (!m) return null;
  return { base: `${u.origin}${m[1]}`, source: m[2] || 'dnd-live' };
}

export function createKeepWarm({ ollamaUrl, viaQueue, getModel, anyLive, log, warn, fetchImpl = fetch, minutes = 10, refreshMs = 5 * 60_000 }) {
  const queue = viaQueue ? deriveQueue(ollamaUrl) : null;
  let held = null;        // { model, until } while a hold is active
  let timer = null;
  let idled = false;      // engine said idle; wait for the next prepare() before holding again
  let warnedOnce = false;

  async function post(mins, model) {
    try {
      const res = await fetchImpl(`${queue.base}/keepwarm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: queue.source, model, minutes: mins, reason: 'D&D game live' }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return true;
    } catch (err) {
      if (!warnedOnce) { warnedOnce = true; warn(`Queue keep-warm unavailable (${err.message}); continuing without it`); }
      return false;
    }
  }

  async function send() {
    if (!queue) return;
    const model = getModel();
    if (await post(minutes, model)) held = { model, until: Date.now() + minutes * 60_000 };
    else held = null;
  }

  function start() {
    if (!queue || timer || idled || !anyLive()) return;
    send();
    timer = setInterval(() => { if (anyLive() && !idled) send(); }, refreshMs);
    timer.unref?.();
  }

  async function release() {
    if (timer) { clearInterval(timer); timer = null; }
    if (!queue || !held) { held = null; return; }
    const model = held.model;
    held = null;
    await post(0, model);
  }

  return {
    queue,
    /** Rooms went live/stopped. */
    onRoomsChanged() { if (anyLive()) start(); else { idled = false; return release(); } },
    /** The engine saw no activity for the unload window. */
    onIdle() { idled = true; return release(); },
    /** The engine is about to produce a line: resume the hold after an idle. Returns true if it resumed. */
    onActivity() { if (!idled) return false; idled = false; start(); return true; },
    /** The model changed (e.g. warm picked another one): refresh the hold. */
    refresh() { if (timer && held && held.model !== getModel()) return send(); },
    release,
    status: () => (held ? { model: held.model, until: new Date(held.until).toISOString() } : null),
  };
}
