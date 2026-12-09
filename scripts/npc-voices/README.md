# NPC voices

Runs on the DM's computer and makes mobs with an **NPC Personality** talk in Show Time. It watches the DM's live campaigns in Firestore, asks a local [Ollama](https://ollama.com) model for one line of dialogue when something happens, and writes the line to the game chat. The app shows it in a speech bubble over the NPC.

This is the **My PC** NPC brain (stored as `laptop`): it answers with the local Ollama model only. The game also has an **Online** brain that runs in the DM's browser with free Groq/Gemini keys and needs no install; the DM picks one in the Game Chat settings. When the online brain runs out of free requests, this script covers if it is running. If no brain is available, the chat still works and NPCs stay quiet.

Both brains share the same engine in `src/lib/npc/` (`engine.mjs` for when and who speaks, `brain.mjs` for prompts, `onlineLlm.mjs` for Groq and Gemini). This script adds the Ollama model, the Windows task and keep-awake.

## One-time setup (Windows)

1. Install [Ollama](https://ollama.com) and pull the models:
   ```
   ollama pull qwen3:8b
   ollama pull qwen3:4b-instruct-2507-q4_K_M
   ```
2. Install Node.js 18 or newer (`winget install OpenJS.NodeJS.LTS`).
3. Clone this repo and put a `.env` at its root with the same `VITE_FIREBASE_*` values the web app uses.
4. From the repo folder run:
   ```
   powershell -ExecutionPolicy Bypass -File scripts\npc-voices\install-windows.ps1 -DmUsername <your in-game username>
   ```
   This installs packages, creates a dedicated NPC account (saved to `.env.npc`, which is git-ignored and stays on this computer), starts NPC voices, and puts **NPC Voices ON** and **NPC Voices OFF** shortcuts on the desktop. OFF also unloads the model to free memory. Add `-StartAtSignIn` if you want it to start by itself whenever you sign in to Windows.
5. The setup step prints the NPC account's uid. The Firestore rules must let that uid write `rooms/{roomId}/chatMessages` and `rooms/{roomId}/npcAi`.

To update after pulling new code, run the installer again (no `-DmUsername` needed). To remove it, run `scripts\npc-voices\uninstall-windows.ps1`.

Logs go to `npc-voices.log` in the repo folder.

## Always-on on the main PC

For a PC that is on all the time ("The_Sandbox"), whose models are reached through the local job queue (it speaks Ollama's API at `http://127.0.0.1:7790/ollama-dnd-live` and manages GPU turns and memory):

1. Clone this repo under the PC's **AI-Hub** folder (the job queue's auto-updater looks there).
2. Copy `.env` and `.env.npc` from the computer that already has them (same NPC account), or run the installer with `-DmUsername` to create them.
3. From the repo folder run:
   ```
   powershell -ExecutionPolicy Bypass -File scripts\npc-voices\install-windows.ps1 -StartAtSignIn -ViaQueue
   ```
   `-StartAtSignIn` starts it when you sign in and restarts it if it fails. `-ViaQueue` sets `OLLAMA_URL=http://127.0.0.1:7790/ollama-dnd-live` in `.env.npc` (other lines are kept).
4. **Auto-update**: `autoupdate.json` at the repo root tells the job queue how to keep it current. It pulls fast-forward; if files changed it stops the process holding port 7796 whose command line contains `npc-voices` and runs `scripts\npc-voices\update-start.cmd` (runs `npm ci` only when `package-lock.json` changed, then starts it hidden).
5. **Status**: open `http://127.0.0.1:7796` on the PC for JSON with the host, model list, watched campaigns and whether each game is live.

What this mode does differently: it skips the free-memory checks and never unloads models (the queue manages both). It writes `rooms/{roomId}/npcAi/pc` for each campaign every `NPC_PRESENCE_SECONDS` (default 120) with a heartbeat and the installed models, which the game lists in **PC model**. If the heartbeat is older than 5 minutes (PC off, asleep or this script stopped) and the brain is **My PC**, the online brain covers automatically; it hands back when the PC is back.

Run only **one** copy at a time. Turn off the laptop's with `scripts\npc-voices\stop-windows.ps1` (and `uninstall-windows.ps1` so it doesn't start at sign-in), otherwise NPCs answer twice. A second copy on the same PC exits with "NPC voices is already running".

## Running by hand (any OS)

```
node scripts/npc-voices/index.mjs --setup --dm <your in-game username>   # first time only
npm run npc-voices
```

## How it behaves

- Only runs model calls while the DM has an episode open in Show Time; otherwise it sleeps. It keeps the computer awake during a game.
- **Best quality** uses `qwen3:8b`, **Fast** uses `qwen3:4b-instruct-2507-q4_K_M`, the quickest on the DM laptop (DM picks in the chat settings). If there isn't enough free memory for Best quality, or it fails to load, it uses Fast and says so in the chat.
- Unloads the model after 20 minutes without activity (direct Ollama; in queue mode the queue frees memory itself).
- Secrets are only added to the prompt after the DM unlocks them.
- Remembers conversations: when a chat with an NPC has been quiet for 2 minutes, the model saves a few memory notes and how the NPC feels about each crawler (`npcAi/memories`), and they go into that NPC's prompt from then on.
- A Persuasion roll (from the crawler's profile) that meets the NPC's Persuasion DC asks the DM to unlock the secret; one try per crawler per NPC each noncombat turn.

## Keeping the model warm during a game

- When a game opens in Show Time and this script is the brain, it loads the model straight away (`/api/generate` with `keep_alive: 30m`, no prompt), so the first NPC line is fast. This works in queue and direct mode.
- In queue mode it also holds the queue: `POST <queue>/keepwarm` with `{"source","model","minutes":10,"reason":"D&D game live"}`, sent on going live and every 5 minutes after. While held, the queue pauses image/music/tool jobs so the chat model stays loaded. `<queue>` is `OLLAMA_URL` without the trailing `/ollama` or `/ollama-<name>`; `source` is `<name>` (default `dnd-live`).
- The hold is released (`minutes: 0`) when no game is live, after `NPC_UNLOAD_MINUTES` (20) with nobody talking, and on shutdown. It starts again with the next NPC line.
- An older queue without `/keepwarm` is logged once and ignored.
- `http://127.0.0.1:7796` shows `keepWarm: { model, until }` (or `null`).

## Settings (optional, in `.env.npc` or the environment)

`.env.npc` is git-ignored. Keep secrets there, never in `.env` or the code.

| Variable | Default | Meaning |
|----------|---------|---------|
| `OLLAMA_URL` | `http://127.0.0.1:11434` | Ollama address |
| `NPC_MODEL_QUALITY` / `NPC_MODEL_FAST` | `qwen3:8b` / `qwen3:4b-instruct-2507-q4_K_M` | Models to use |
| `NPC_VIA_QUEUE` | auto | `1` forces queue mode (also on when the `OLLAMA_URL` path is `/ollama` or `/ollama-<name>`) |
| `NPC_STATUS_PORT` | `7796` | Local status page port (also makes it single-instance) |
| `NPC_PRESENCE_SECONDS` | `120` | How often the PC heartbeat and model list are written |
| `NPC_COOLDOWN_SECONDS` | `20` | Gap between lines from the same NPC |
| `NPC_IDLE_SECONDS` | `60` | Silence before an NPC may mutter |
| `NPC_NEAR_DISTANCE` | `12` | How close (map %) counts as "next to" an NPC |
| `NPC_UNLOAD_MINUTES` | `20` | Idle time before unloading the model (and releasing the queue hold) |
| `NPC_MEMORY_QUIET_SECONDS` | `120` | How long a conversation with an NPC must be quiet before it's saved to the NPC's memory |
| `NPC_QUALITY_MIN_FREE_GB` / `NPC_FAST_MIN_FREE_GB` | `4` / `2.5` | Free memory needed for each model |
