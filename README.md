# StudyTogether
Learn Together. Share Ideas. Study Smarter. — free, no-login collaborative study rooms.

## Run
    npm install      # installs ws, jspdf, docx and copies the browser bundles into public/vendor
    npm start        # http://localhost:3000
    npm test         # 27 WebSocket integration checks (3 simulated browsers)

Env vars: PORT, EMPTY_ROOM_MINUTES (30), IDLE_ROOM_MINUTES (180), OFFLINE_PARTICIPANT_MINUTES (3),
MAX_UPLOAD_MB (6), MAX_ROOM_MB (80), MAX_PARTICIPANTS (40), TRUST_PROXY=1 (behind a reverse proxy).

## Deploy
Needs a long-running Node process (WebSockets) — not serverless. Put it behind HTTPS (Caddy/nginx/Render/Fly/Railway);
the client automatically uses wss:// on https pages. Run a single instance: room state is in process memory.
Set contactEmail in public/config.js to enable the Contact section.

## Architecture
- server.js — static hosting, REST (create room, info, upload, embed-check), WebSocket sync. All room data is in memory only.
- public/js/board.js — custom canvas whiteboard (objects, selection, resize/rotate, undo/redo, pages, snapshots).
- public/js/room.js — room UI wiring (toolbar, chat, people, polls, timer, owner controls).
- public/js/browser.js — research browser; public/js/notes.js — private notes, scratchpad, PDF/DOCX/PNG export.

Authorization is server-side: owner = holder of the creator token; board lock, clear, kick, lock/close room are rejected for others.
Room contents are temporary and are lost when a room closes/expires or the server restarts.

## Deploy on Fly.io
    # install flyctl, then:
    fly auth login
    fly launch --no-deploy --copy-config --name your-unique-name   # keeps fly.toml, just sets the app name
    fly scale count 1          # IMPORTANT: one machine only (rooms live in memory)
    fly deploy
    fly open
Notes: fly.toml keeps the machine always on (no auto-stop) so rooms are not lost to idle shutdowns. They are still lost on
every deploy/restart. Use `fly logs` to debug. WebSockets work over Fly's HTTPS proxy with no extra config.

## Deploy on Railway
1. Push this folder to a GitHub repo.
2. railway.com → New Project → Deploy from GitHub repo → pick it. Railway detects the Dockerfile (railway.json pins it).
3. Service → Settings → Networking → Generate Domain (https URL; WebSockets work automatically).
4. Service → Settings: keep Replicas at 1 and leave "App Sleeping / Serverless" OFF, otherwise rooms are lost when the service sleeps.
5. Variables (optional): TRUST_PROXY=1 (already set in the Dockerfile). Railway injects PORT automatically.
Rooms are in memory, so every redeploy/restart clears them.


## Deploy on Vercel (no server needed)

Vercel cannot keep a WebSocket server running, so on Vercel the app switches automatically to **peer-to-peer mode**:
the room creator's browser tab *is* the room (it runs the same room logic as `server.js`, enforces owner-only actions and keeps the data),
and everyone else connects to it over WebRTC (PeerJS). Vercel only serves the static pages plus one tiny function (`api/embed-check.js`) for the research browser.

1. Push this folder to GitHub and import it in Vercel (Framework: Other). `vercel.json` already sets the build and output.
   Or run `npx vercel --prod` in this folder.
2. Open your site, create a room, share the link.

What you should know:
- The room exists only while the creator has the room tab open. If they close it, others see "Reconnecting"; when the creator reopens the same link in the same browser the room is restored (board, chat, files).
- Matchmaking uses the free public PeerJS server (0.peerjs.com). For reliability run your own (`npx peerjs --port 9000`) and set `peerServer` in `public/config.js`; also add its address to `connect-src` in `vercel.json`.
- Only STUN servers are configured. A few strict networks (some mobile carriers, corporate Wi-Fi) need a TURN relay: add one to `iceServers` in `public/config.js`.
- Sized for small groups (default 15 people, everything goes through the creator's connection).
- Force a mode with `mode: 'server'` or `'p2p'` in `public/config.js`. Fly / Railway / Docker still use the Node server mode.

Tests: `npm test` (server), `npm run test:core` (room logic used by peer-to-peer mode).
