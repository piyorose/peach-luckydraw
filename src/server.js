import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Server } from 'socket.io';
import { GameEngine } from './gameEngine.js';
import { JsonStore } from './store.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function createAppServer({
  spinDurationMs = Number(process.env.SPIN_DURATION_MS || 10000),
  dataFile = process.env.DATA_FILE || path.join(__dirname, '..', 'data', 'lobbies.json'),
} = {}) {
  const app = express();
  const httpServer = http.createServer(app);
  const io = new Server(httpServer, {
    cors: { origin: '*' },
    pingInterval: 15000,
    pingTimeout: 20000,
  });

  const store = dataFile ? new JsonStore(dataFile) : null;

  let engine;
  const broadcastLobby = (code, extraEvent = null, extraPayload = null) => {
    const lobby = engine.lobbies.get(code);
    if (!lobby) return;
    if (extraEvent) {
      io.to(`lobby:${code}`).emit(extraEvent, extraPayload);
    }
    io.to(`lobby:${code}`).emit('lobby_state', engine.serializeLobby(lobby));
    io.emit('lobbies_updated', engine.listJoinableLobbies());
  };

  engine = new GameEngine({
    spinDurationMs,
    store,
    onBroadcastLobby: broadcastLobby,
  });

  app.use(express.json());
  app.use(express.static(path.join(__dirname, '..', 'public')));

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      activeLobbies: engine.lobbies.size,
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/lobbies', (_req, res) => {
    res.json({ lobbies: engine.listJoinableLobbies() });
  });

  // Fallback for SPA share URLs
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/') || req.path.startsWith('/socket.io/')) {
      return next();
    }
    res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
  });

  io.on('connection', (socket) => {
    socket.data.lobbyCode = null;
    socket.data.playerId = null;

    socket.emit('lobbies_updated', engine.listJoinableLobbies());

    const detachCurrentSocketFromRoom = () => {
      const prevCode = socket.data.lobbyCode;
      const prevPlayerId = socket.data.playerId;
      if (!prevCode || !prevPlayerId) return;

      socket.leave(`lobby:${prevCode}`);
      // Check if another active socket still represents the same player in that lobby
      let stillConnected = false;
      const room = io.sockets.adapter.rooms.get(`lobby:${prevCode}`);
      if (room) {
        for (const sid of room) {
          const other = io.sockets.sockets.get(sid);
          if (other && other.id !== socket.id && other.data.playerId === prevPlayerId) {
            stillConnected = true;
            break;
          }
        }
      }

      if (!stillConnected) {
        const updated = engine.setPlayerConnection({
          code: prevCode,
          playerId: prevPlayerId,
          connected: false,
        });
        if (updated) {
          broadcastLobby(prevCode);
        } else {
          io.emit('lobbies_updated', engine.listJoinableLobbies());
        }
      }

      socket.data.lobbyCode = null;
      socket.data.playerId = null;
    };

    const reply = (ack, payload) => {
      if (typeof ack === 'function') ack(payload);
    };

    socket.on('list_lobbies', (payloadOrAck, maybeAck) => {
      const ack = typeof payloadOrAck === 'function' ? payloadOrAck : maybeAck;
      reply(ack, { ok: true, lobbies: engine.listJoinableLobbies() });
    });

    socket.on('create_lobby', (payload, ack) => {
      try {
        detachCurrentSocketFromRoom();
        const { lobby, playerId } = engine.createLobby({
          playerToken: payload?.playerToken,
          playerName: payload?.playerName,
          lobbyTitle: payload?.lobbyTitle,
        });
        socket.data.lobbyCode = lobby.code;
        socket.data.playerId = playerId;
        socket.join(`lobby:${lobby.code}`);

        const state = engine.serializeLobby(lobby);
        io.emit('lobbies_updated', engine.listJoinableLobbies());
        reply(ack, { ok: true, playerId, lobby: state });
      } catch (err) {
        reply(ack, { ok: false, error: err.message });
      }
    });

    socket.on('join_lobby', (payload, ack) => {
      try {
        detachCurrentSocketFromRoom();
        const { lobby, playerId, reconnected } = engine.joinLobby({
          code: payload?.code,
          playerToken: payload?.playerToken,
          playerName: payload?.playerName,
        });
        socket.data.lobbyCode = lobby.code;
        socket.data.playerId = playerId;
        socket.join(`lobby:${lobby.code}`);

        const state = engine.serializeLobby(lobby);
        broadcastLobby(lobby.code);
        reply(ack, { ok: true, playerId, reconnected, lobby: state });
      } catch (err) {
        reply(ack, { ok: false, error: err.message });
      }
    });

    socket.on('leave_lobby', (_payload, ack) => {
      const code = socket.data.lobbyCode;
      const playerId = socket.data.playerId;
      if (code && playerId) {
        socket.leave(`lobby:${code}`);
        socket.data.lobbyCode = null;
        socket.data.playerId = null;
        const lobby = engine.leaveLobby({ code, playerId });
        if (lobby) {
          broadcastLobby(code);
        } else {
          io.emit('lobbies_updated', engine.listJoinableLobbies());
        }
      }
      reply(ack, { ok: true });
    });

    socket.on('start_game', (_payload, ack) => {
      try {
        const code = socket.data.lobbyCode;
        const actorId = socket.data.playerId;
        const lobby = engine.startGame({ code, actorId });
        broadcastLobby(code, 'game_started', { code });
        reply(ack, { ok: true, lobby: engine.serializeLobby(lobby) });
      } catch (err) {
        reply(ack, { ok: false, error: err.message });
      }
    });

    socket.on('select_spinner', (payload, ack) => {
      try {
        const code = socket.data.lobbyCode;
        const actorId = socket.data.playerId;
        const lobby = engine.selectSpinner({
          code,
          actorId,
          spinnerId: payload?.spinnerId,
        });
        broadcastLobby(code);
        reply(ack, { ok: true, lobby: engine.serializeLobby(lobby) });
      } catch (err) {
        reply(ack, { ok: false, error: err.message });
      }
    });

    socket.on('spin_wheel', (_payload, ack) => {
      try {
        const code = socket.data.lobbyCode;
        const actorId = socket.data.playerId;
        const lobby = engine.spinWheel({ code, actorId });
        const serialized = engine.serializeLobby(lobby);
        io.to(`lobby:${code}`).emit('spin_started', serialized.lastSpin);
        broadcastLobby(code);
        reply(ack, { ok: true, lobby: serialized });
      } catch (err) {
        reply(ack, { ok: false, error: err.message });
      }
    });

    socket.on('request_undo', (_payload, ack) => {
      try {
        const code = socket.data.lobbyCode;
        const actorId = socket.data.playerId;
        const { lobby } = engine.requestUndo({ code, actorId });
        broadcastLobby(code, 'undo_requested', lobby.undoVote);
        reply(ack, { ok: true, lobby: engine.serializeLobby(lobby) });
      } catch (err) {
        reply(ack, { ok: false, error: err.message });
      }
    });

    socket.on('vote_undo', (payload, ack) => {
      try {
        const code = socket.data.lobbyCode;
        const actorId = socket.data.playerId;
        const { lobby, outcome, actorName } = engine.voteUndo({
          code,
          actorId,
          approve: Boolean(payload?.approve),
        });
        if (outcome === 'approved' || outcome === 'declined' || outcome === 'cancelled') {
          broadcastLobby(code, 'undo_resolved', { outcome, actorName });
        } else {
          broadcastLobby(code);
        }
        reply(ack, { ok: true, outcome, lobby: engine.serializeLobby(lobby) });
      } catch (err) {
        reply(ack, { ok: false, error: err.message });
      }
    });

    socket.on('next_turn', (_payload, ack) => {
      try {
        const code = socket.data.lobbyCode;
        const actorId = socket.data.playerId;
        const lobby = engine.nextTurn({ code, actorId });
        broadcastLobby(code);
        reply(ack, { ok: true, lobby: engine.serializeLobby(lobby) });
      } catch (err) {
        reply(ack, { ok: false, error: err.message });
      }
    });

    socket.on('end_game', (_payload, ack) => {
      try {
        const code = socket.data.lobbyCode;
        const actorId = socket.data.playerId;
        const lobby = engine.endGame({ code, actorId });
        broadcastLobby(code, 'game_ended', { pairs: lobby.pairs });
        reply(ack, { ok: true, lobby: engine.serializeLobby(lobby) });
      } catch (err) {
        reply(ack, { ok: false, error: err.message });
      }
    });

    socket.on('reset_lobby', (_payload, ack) => {
      try {
        const code = socket.data.lobbyCode;
        const actorId = socket.data.playerId;
        const lobby = engine.resetToWaiting({ code, actorId });
        broadcastLobby(code);
        reply(ack, { ok: true, lobby: engine.serializeLobby(lobby) });
      } catch (err) {
        reply(ack, { ok: false, error: err.message });
      }
    });

    socket.on('disconnect', () => {
      detachCurrentSocketFromRoom();
    });
  });

  return { app, httpServer, io, engine };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  const port = Number(process.env.PORT || 3000);
  const { httpServer, io, engine } = createAppServer();
  httpServer.listen(port, '0.0.0.0', () => {
    console.log(`[peach-luckydraw] Christmas party server listening on http://0.0.0.0:${port}`);
  });

  const shutdown = () => {
    engine.persist();
    io.disconnectSockets(true);
    httpServer.closeAllConnections();
    io.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}
