import fs from 'fs';

/** KEY=value lines of an env file (comments and blanks skipped, surrounding quotes dropped). {} if the file is missing. */
export function loadEnvFile(file) {
  if (!fs.existsSync(file)) return {};
  const env = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const eq = t.indexOf('=');
    if (eq === -1) continue;
    env[t.slice(0, eq).trim()] = t.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
  }
  return env;
}

export const DEFAULT_VOICE_URL = 'http://127.0.0.1:7798';

/**
 * The local voice server's address: NPC_VOICE_URL if set (an empty value turns PC voices off),
 * else the default in queue / always-on mode, else off.
 */
export function voiceUrlFromEnv(env, viaQueue) {
  if (env.NPC_VOICE_URL !== undefined) return env.NPC_VOICE_URL.trim().replace(/\/$/, '');
  return viaQueue ? DEFAULT_VOICE_URL : '';
}
