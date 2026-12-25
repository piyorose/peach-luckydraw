# Peach Lucky Draw

Interactive real-time multiplayer Christmas party lucky draw web application built with Node.js, Express, Socket.IO, HTML5 Canvas, and Docker.

## Features

- **Real-time Lobbies**: Enter your name to create a new waiting room or join an existing open lobby live.
- **Host-Controlled Start & Spinner Selection**: Only the lobby creator can start the game and choose the starting spinner (as well as the next spinner whenever a drawn gift owner has already played earlier).
- **Remaining Gift Wheel**: Names on the wheel represent remaining unclaimed gifts (excluding the current spinner's own gift during their spin; previous spinners' gifts remain on the wheel until drawn).
- **Synchronized 11-Second Spin**: Deterministic server-authoritative rotation broadcast in real time so every participant sees the exact same 11-second wheel slowdown and landing position.
- **Loud Visual Reveal**: Celebratory full-stage typography and confetti reveal when the wheel stops.
- **Unanimous Undo Voting**: Current spinner can request an undo; every other participant receives a live approval prompt, and the spin resets only when everyone approves.
- **Automatic Final Gift & Results Summary**: When 1 gift remains on the wheel, the final spinner automatically receives it, and the creator can end the game to display personalized and full-party gift pairs.
- **Finished Lobby History**: Completed draws are archived automatically so participants can revisit past lobbies and inspect every gift pair anytime from the home screen.
- **Admin Management**: Built-in admin sign-in (configurable via `ADMIN_USER` / `ADMIN_PASSWORD`, default `admin` / `P@ssw0rd`) to terminate ongoing lobbies in real time or delete saved history records.

## Quick Start with Docker Compose

```bash
docker compose up -d --build
```

The application listens on `http://localhost:3000` (health check at `/api/health`).
