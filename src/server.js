import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Server } from 'socket.io';
import { GameEngine } from './gameEngine.js';
import { JsonStore } from './store.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function safeCompare(a, b) {
  const hashA = crypto.createHash('sha256').update(String(a ?? '')).digest();
  const hashB = crypto.createHash('sha256').update(String(b ?? '')).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

export function createAppServer({
  spinDurationMs = Number(process.env.SPIN_DURATION_MS || 11000),
  dataFile = process.env.DATA_FILE === undefined
    ? path.join(__dirname, '..', 'data', 'lobbies.json')
    : process.env.DATA_FILE,
  adminUser = process.env.ADMIN_USER || 'admin',
  adminPassword = process.env.ADMIN_PASSWORD || 'P@ssw0rd',
} = {}) {
  const app = express();
  const httpServer = http.createServer(app);
  const io = new Server(httpServer, {
    cors: { origin: '*' },
    pingInterval: 15000,
    pingTimeout: 20000,
  });

  const adminSecret =
    process.env.ADMIN_SECRET ||
    crypto.createHash('sha256').update(`peach-luckydraw-admin:${adminUser}:${adminPassword}`).digest('hex');

  function issueAdminToken(username) {
    const body = Buffer.from(
      JSON.stringify({
        sub: username,
        role: 'admin',
        exp: Date.now() + 24 * 60 * 60 * 1000,
      })
    ).toString('base64url');
    const sig = crypto.createHmac('sha256', adminSecret).update(body).digest('base64url');
    return `${body}.${sig}`;
  }

  function verifyAdminToken(token) {
    if (typeof token !== 'string' || !token.includes('.')) return null;
    const [body, sig] = token.split('.');
    if (!body || !sig) return null;
    const expectedSig = crypto.createHmac('sha256', adminSecret).update(body).digest('base64url');
    if (!safeCompare(sig, expectedSig)) return null;
    try {
      const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
      if (parsed?.role !== 'admin' || typeof parsed.exp !== 'number' || parsed.exp <= Date.now()) {
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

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

  const noCacheHeaders = (res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
  };

  app.use(express.json());
  app.use(
    express.static(path.join(__dirname, '..', 'public'), {
      etag: false,
      lastModified: false,
      setHeaders: (res) => {
        noCacheHeaders(res);
      },
    })
  );

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      activeLobbies: engine.listJoinableLobbies().length,
      historyCount: engine.history.size,
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/lobbies', (_req, res) => {
    res.json({
      lobbies: engine.listJoinableLobbies(),
      history: engine.listHistory(),
    });
  });

  // Fallback for SPA share URLs
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/') || req.path.startsWith('/socket.io/')) {
      return next();
    }
    noCacheHeaders(res);
    res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
  });

  io.on('connection', (socket) => {
    socket.data.lobbyCode = null;
    socket.data.playerId = null;
    socket.data.isAdmin = false;

    socket.emit('lobbies_updated', engine.listJoinableLobbies());
    socket.emit('history_updated', engine.listHistory());

    const detachCurrentSocketFromRoom = () => {
      const prevCode = socket.data.lobbyCode;
      const prevPlayerId = socket.data.playerId;
      if (!prevCode || !prevPlayerId) return;

      socket.leave(`lobby:${prevCode}`);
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

    const isSocketAdmin = (payload) => {
      if (socket.data.isAdmin) return true;
      const verified = verifyAdminToken(payload?.adminToken);
      if (verified) {
        socket.data.isAdmin = true;
        return true;
      }
      return false;
    };

    socket.on('list_lobbies', (payloadOrAck, maybeAck) => {
      const ack = typeof payloadOrAck === 'function' ? payloadOrAck : maybeAck;
      reply(ack, {
        ok: true,
        lobbies: engine.listJoinableLobbies(),
        history: engine.listHistory(),
      });
    });

    socket.on('list_history', (payloadOrAck, maybeAck) => {
      const ack = typeof payloadOrAck === 'function' ? payloadOrAck : maybeAck;
      reply(ack, { ok: true, history: engine.listHistory() });
    });

    socket.on('get_history_detail', (payload, ack) => {
      try {
        const entry = engine.getHistoryDetail(payload?.historyId);
        reply(ack, { ok: true, history: entry });
      } catch (err) {
        reply(ack, { ok: false, error: err.message });
      }
    });

    socket.on('admin_login', (payload, ack) => {
      const userOk = safeCompare(payload?.username, adminUser);
      const passOk = safeCompare(payload?.password, adminPassword);
      if (!userOk || !passOk) {
        reply(ack, { ok: false, error: 'Invalid admin username or password.' });
        return;
      }
      socket.data.isAdmin = true;
      const adminToken = issueAdminToken(adminUser);
      reply(ack, { ok: true, username: adminUser, adminToken });
    });

    socket.on('admin_verify', (payload, ack) => {
      const verified = verifyAdminToken(payload?.adminToken);
      if (!verified) {
        socket.data.isAdmin = false;
        reply(ack, { ok: false });
        return;
      }
      socket.data.isAdmin = true;
      reply(ack, { ok: true, username: verified.sub });
    });

    socket.on('admin_logout', (_payload, ack) => {
      socket.data.isAdmin = false;
      reply(ack, { ok: true });
    });

    socket.on('admin_terminate_lobby', (payload, ack) => {
      try {
        if (!isSocketAdmin(payload)) {
          reply(ack, { ok: false, error: 'Admin authentication required.' });
          return;
        }
        const terminated = engine.terminateLobby({ code: payload?.code });
        const roomName = `lobby:${terminated.code}`;

        io.to(roomName).emit('lobby_terminated', {
          code: terminated.code,
          title: terminated.title,
        });

        const room = io.sockets.adapter.rooms.get(roomName);
        if (room) {
          for (const sid of [...room]) {
            const member = io.sockets.sockets.get(sid);
            if (member) {
              member.leave(roomName);
              member.data.lobbyCode = null;
              member.data.playerId = null;
            }
          }
        }

        io.emit('lobbies_updated', engine.listJoinableLobbies());
        reply(ack, { ok: true, code: terminated.code, title: terminated.title });
      } catch (err) {
        reply(ack, { ok: false, error: err.message });
      }
    });

    socket.on('admin_delete_history', (payload, ack) => {
      try {
        if (!isSocketAdmin(payload)) {
          reply(ack, { ok: false, error: 'Admin authentication required.' });
          return;
        }
        const deleted = engine.deleteHistory({ historyId: payload?.historyId });

        // If an ended lobby shell for that history was just removed, detach any lingering room sockets
        if (!engine.lobbies.has(deleted.code)) {
          const roomName = `lobby:${deleted.code}`;
          const room = io.sockets.adapter.rooms.get(roomName);
          if (room) {
            for (const sid of [...room]) {
              const member = io.sockets.sockets.get(sid);
              if (member) {
                member.leave(roomName);
                member.data.lobbyCode = null;
                member.data.playerId = null;
              }
            }
          }
        }

        io.emit('history_deleted', { historyId: deleted.id, title: deleted.title });
        io.emit('history_updated', engine.listHistory());
        reply(ack, { ok: true, historyId: deleted.id });
      } catch (err) {
        reply(ack, { ok: false, error: err.message });
      }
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
        io.emit('history_updated', engine.listHistory());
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
