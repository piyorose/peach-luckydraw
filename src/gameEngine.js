import crypto from 'node:crypto';

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generateCode(existingCodes) {
  for (let attempt = 0; attempt < 200; attempt++) {
    let code = '';
    for (let i = 0; i < 4; i++) {
      code += CODE_CHARS[crypto.randomInt(CODE_CHARS.length)];
    }
    if (!existingCodes.has(code)) {
      return code;
    }
  }
  return crypto.randomBytes(3).toString('hex').toUpperCase();
}

function sanitizeName(raw, maxLen = 28) {
  if (typeof raw !== 'string') return '';
  return raw.trim().replace(/\s+/g, ' ').slice(0, maxLen);
}

function toSlice(player) {
  return {
    id: player.id,
    name: player.name,
    colorIndex: player.colorIndex ?? 0,
  };
}

function buildHistoryEntryFromLobby(lobby, endedAt = Date.now()) {
  const creator = lobby.players.find((p) => p.id === lobby.creatorId);
  return {
    id: crypto.randomUUID(),
    code: lobby.code,
    title: lobby.title,
    creatorId: lobby.creatorId,
    creatorName: creator ? creator.name : 'Host',
    playerCount: lobby.players.length,
    players: lobby.players.map((p) => ({
      id: p.id,
      name: p.name,
      isCreator: p.id === lobby.creatorId,
    })),
    pairs: (lobby.pairs || []).map((pair) => ({ ...pair })),
    createdAt: lobby.createdAt,
    endedAt,
  };
}

export class GameEngine {
  constructor({ spinDurationMs = 11000, store = null, onBroadcastLobby = null, onBroadcastDirectory = null } = {}) {
    this.spinDurationMs = spinDurationMs;
    this.store = store;
    this.onBroadcastLobby = onBroadcastLobby;
    this.onBroadcastDirectory = onBroadcastDirectory;
    this.lobbies = new Map();
    this.history = new Map();
    this.spinTimers = new Map();

    if (this.store) {
      const saved = this.store.load();
      let migrated = false;

      if (saved && Array.isArray(saved.history)) {
        for (const entry of saved.history) {
          if (entry && entry.id) {
            this.history.set(entry.id, entry);
          }
        }
      }

      if (saved && Array.isArray(saved.lobbies)) {
        for (const lobby of saved.lobbies) {
          for (const p of lobby.players) {
            p.connected = false;
          }
          // If server restarted mid-spin, settle the spin cleanly to spin_result
          if (lobby.phase === 'spinning' && lobby.lastSpin) {
            lobby.phase = 'spin_result';
            lobby.wheelRotation = lobby.lastSpin.targetRotation;
          }
          // Backfill any previously ended lobbies into permanent history
          if (
            lobby.phase === 'ended' &&
            Array.isArray(lobby.pairs) &&
            lobby.pairs.length > 0 &&
            !lobby.lastHistoryId
          ) {
            const entry = buildHistoryEntryFromLobby(
              lobby,
              lobby.endedAt || lobby.updatedAt || Date.now()
            );
            this.history.set(entry.id, entry);
            lobby.lastHistoryId = entry.id;
            lobby.endedAt = entry.endedAt;
            migrated = true;
          }
          this.lobbies.set(lobby.code, lobby);
        }
      }

      if (migrated) {
        this.persist();
      }
    }
  }

  persist() {
    if (!this.store) return;
    const now = Date.now();
    const ongoingMaxAgeMs = 7 * 24 * 60 * 60 * 1000;
    const endedShellMaxAgeMs = 24 * 60 * 60 * 1000;
    const list = [];
    for (const [code, lobby] of this.lobbies.entries()) {
      const maxAge = lobby.phase === 'ended' ? endedShellMaxAgeMs : ongoingMaxAgeMs;
      if (now - lobby.updatedAt > maxAge) {
        this.clearSpinTimer(code);
        this.lobbies.delete(code);
        continue;
      }
      list.push(lobby);
    }
    const historyList = Array.from(this.history.values()).sort((a, b) => b.endedAt - a.endedAt);
    this.store.save({ lobbies: list, history: historyList });
  }

  clearSpinTimer(code) {
    const timer = this.spinTimers.get(code);
    if (timer) {
      clearTimeout(timer);
      this.spinTimers.delete(code);
    }
  }

  listJoinableLobbies() {
    const items = [];
    for (const lobby of this.lobbies.values()) {
      if (lobby.phase === 'ended') continue;
      const creator = lobby.players.find((p) => p.id === lobby.creatorId);
      items.push({
        code: lobby.code,
        title: lobby.title,
        creatorName: creator ? creator.name : 'Host',
        playerCount: lobby.players.length,
        connectedCount: lobby.players.filter((p) => p.connected).length,
        phase: lobby.phase,
        joinable: lobby.phase === 'waiting',
        createdAt: lobby.createdAt,
      });
    }
    items.sort((a, b) => b.createdAt - a.createdAt);
    return items;
  }

  listHistory() {
    const items = [];
    for (const entry of this.history.values()) {
      items.push({
        id: entry.id,
        code: entry.code,
        title: entry.title,
        creatorName: entry.creatorName,
        playerCount: entry.playerCount,
        pairCount: Array.isArray(entry.pairs) ? entry.pairs.length : 0,
        createdAt: entry.createdAt,
        endedAt: entry.endedAt,
      });
    }
    items.sort((a, b) => b.endedAt - a.endedAt);
    return items;
  }

  getHistoryDetail(historyId) {
    const entry = this.history.get(historyId);
    if (!entry) {
      throw new Error('Finished lobby history not found.');
    }
    return entry;
  }

  serializeLobby(lobby) {
    const now = Date.now();
    let spin = null;
    if (lobby.lastSpin) {
      const elapsedMs = Math.max(0, Math.min(lobby.lastSpin.durationMs, now - lobby.lastSpin.startedAt));
      spin = {
        ...lobby.lastSpin,
        elapsedMs,
      };
    }

    const availableGifts = lobby.players.filter((p) => p.giftAvailable).map(toSlice);
    const unplayedPlayers = lobby.players
      .filter((p) => !p.hasPlayed)
      .map((p) => ({ id: p.id, name: p.name, colorIndex: p.colorIndex }));

    return {
      code: lobby.code,
      title: lobby.title,
      creatorId: lobby.creatorId,
      phase: lobby.phase,
      players: lobby.players.map((p) => ({
        id: p.id,
        name: p.name,
        isCreator: p.id === lobby.creatorId,
        connected: p.connected,
        hasPlayed: p.hasPlayed,
        giftAvailable: p.giftAvailable,
        colorIndex: p.colorIndex,
      })),
      currentSpinnerId: lobby.currentSpinnerId,
      selectionReason: lobby.selectionReason,
      alreadyPlayedName: lobby.alreadyPlayedName,
      wheelSlices: lobby.wheelSlices,
      wheelRotation: lobby.wheelRotation,
      availableGifts,
      unplayedPlayers,
      lastSpin: spin,
      undoVote: lobby.undoVote,
      undoDeclinedThisTurn: lobby.undoDeclinedThisTurn,
      pairs: lobby.pairs,
      finalAutoAssignment: lobby.finalAutoAssignment,
      lastHistoryId: lobby.lastHistoryId || null,
      endedAt: lobby.endedAt || null,
    };
  }

  createLobby({ playerToken, playerName, lobbyTitle }) {
    const cleanName = sanitizeName(playerName);
    if (!cleanName) {
      throw new Error('Enter your name before creating a lobby.');
    }
    const token = playerToken || crypto.randomUUID();
    const code = generateCode(new Set(this.lobbies.keys()));
    const cleanTitle = sanitizeName(lobbyTitle, 44) || `${cleanName}'s Christmas Draw`;
    const now = Date.now();

    const creator = {
      id: token,
      name: cleanName,
      connected: true,
      hasPlayed: false,
      giftAvailable: true,
      colorIndex: 0,
      joinedAt: now,
    };

    const lobby = {
      code,
      title: cleanTitle,
      creatorId: token,
      phase: 'waiting',
      players: [creator],
      currentSpinnerId: null,
      selectionReason: 'first_spinner',
      alreadyPlayedName: null,
      wheelSlices: [toSlice(creator)],
      wheelRotation: 0,
      lastSpin: null,
      undoVote: null,
      undoDeclinedThisTurn: false,
      pairs: [],
      finalAutoAssignment: null,
      createdAt: now,
      updatedAt: now,
    };

    this.lobbies.set(code, lobby);
    this.persist();
    return { lobby, playerId: token };
  }

  joinLobby({ code, playerToken, playerName }) {
    const normalizedCode = (code || '').trim().toUpperCase();
    const lobby = this.lobbies.get(normalizedCode);
    if (!lobby) {
      throw new Error('Lobby not found. Check the room code or pick an active lobby.');
    }

    const token = playerToken || crypto.randomUUID();
    const existing = lobby.players.find((p) => p.id === token);
    if (existing) {
      const cleanName = sanitizeName(playerName);
      if (cleanName && lobby.phase === 'waiting') {
        const duplicate = lobby.players.find(
          (p) => p.id !== token && p.name.toLowerCase() === cleanName.toLowerCase()
        );
        if (!duplicate) {
          existing.name = cleanName;
        }
      }
      existing.connected = true;
      lobby.updatedAt = Date.now();
      this.syncWaitingWheel(lobby);
      this.persist();
      return { lobby, playerId: token, reconnected: true };
    }

    const cleanName = sanitizeName(playerName);
    if (!cleanName) {
      throw new Error('Enter your name before joining the lobby.');
    }

    // Allow reconnecting by matching an offline player with the exact same name if game already started
    if (lobby.phase !== 'waiting') {
      const offlineSameName = lobby.players.find(
        (p) => !p.connected && p.name.toLowerCase() === cleanName.toLowerCase()
      );
      if (offlineSameName) {
        offlineSameName.connected = true;
        lobby.updatedAt = Date.now();
        this.persist();
        return { lobby, playerId: offlineSameName.id, reconnected: true };
      }
      throw new Error('This lucky draw has already started. Only existing participants can reconnect.');
    }

    const duplicate = lobby.players.find(
      (p) => p.name.toLowerCase() === cleanName.toLowerCase()
    );
    if (duplicate) {
      throw new Error(`"${cleanName}" is already in this lobby. Add an initial or nickname so names on the wheel stay distinct.`);
    }

    const usedIndices = new Set(lobby.players.map((p) => p.colorIndex));
    let colorIndex = lobby.players.length;
    for (let idx = 0; idx < 64; idx++) {
      if (!usedIndices.has(idx)) {
        colorIndex = idx;
        break;
      }
    }

    const player = {
      id: token,
      name: cleanName,
      connected: true,
      hasPlayed: false,
      giftAvailable: true,
      colorIndex,
      joinedAt: Date.now(),
    };

    lobby.players.push(player);
    lobby.updatedAt = Date.now();
    this.syncWaitingWheel(lobby);
    this.persist();
    return { lobby, playerId: token, reconnected: false };
  }

  leaveLobby({ code, playerId }) {
    const lobby = this.lobbies.get(code);
    if (!lobby) return null;

    if (lobby.phase === 'waiting') {
      lobby.players = lobby.players.filter((p) => p.id !== playerId);
      if (lobby.players.length === 0) {
        this.clearSpinTimer(code);
        this.lobbies.delete(code);
        this.persist();
        return null;
      }
      if (lobby.creatorId === playerId) {
        lobby.creatorId = lobby.players[0].id;
      }
      this.syncWaitingWheel(lobby);
    } else {
      const p = lobby.players.find((x) => x.id === playerId);
      if (p) p.connected = false;
    }

    lobby.updatedAt = Date.now();
    this.persist();
    return lobby;
  }

  setPlayerConnection({ code, playerId, connected }) {
    const lobby = this.lobbies.get(code);
    if (!lobby) return null;
    const player = lobby.players.find((p) => p.id === playerId);
    if (!player) return null;
    player.connected = connected;
    lobby.updatedAt = Date.now();
    this.persist();
    return lobby;
  }

  syncWaitingWheel(lobby) {
    if (lobby.phase === 'waiting') {
      lobby.wheelSlices = lobby.players.map(toSlice);
    }
  }

  startGame({ code, actorId }) {
    const lobby = this.lobbies.get(code);
    if (!lobby) throw new Error('Lobby not found.');
    if (lobby.creatorId !== actorId) {
      throw new Error('Only the lobby creator can start the lucky draw.');
    }
    if (lobby.phase !== 'waiting') {
      throw new Error('The game has already started.');
    }
    if (lobby.players.length < 2) {
      throw new Error('Wait for at least 2 participants before starting.');
    }

    lobby.players.forEach((p, idx) => {
      p.hasPlayed = false;
      p.giftAvailable = true;
      p.colorIndex = idx;
    });

    lobby.phase = 'selecting_spinner';
    lobby.currentSpinnerId = null;
    lobby.selectionReason = 'first_spinner';
    lobby.alreadyPlayedName = null;
    lobby.wheelSlices = lobby.players.map(toSlice);
    lobby.wheelRotation = 0;
    lobby.lastSpin = null;
    lobby.undoVote = null;
    lobby.undoDeclinedThisTurn = false;
    lobby.pairs = [];
    lobby.finalAutoAssignment = null;
    lobby.updatedAt = Date.now();

    this.persist();
    return lobby;
  }

  selectSpinner({ code, actorId, spinnerId }) {
    const lobby = this.lobbies.get(code);
    if (!lobby) throw new Error('Lobby not found.');
    if (lobby.creatorId !== actorId) {
      throw new Error('Only the lobby creator can choose the spinner.');
    }
    if (lobby.phase !== 'selecting_spinner') {
      throw new Error('Spinner cannot be selected right now.');
    }

    const chosen = lobby.players.find((p) => p.id === spinnerId);
    if (!chosen) {
      throw new Error('Selected participant does not exist.');
    }
    if (chosen.hasPlayed) {
      throw new Error(`${chosen.name} has already received a gift. Choose someone who has not played yet.`);
    }

    lobby.currentSpinnerId = chosen.id;
    lobby.alreadyPlayedName = null;
    lobby.lastSpin = null;
    lobby.undoVote = null;
    lobby.undoDeclinedThisTurn = false;

    const availableGifts = lobby.players.filter((p) => p.giftAvailable);
    if (availableGifts.length === 1) {
      this.assignFinalRemainingGift(lobby, chosen, availableGifts[0]);
    } else {
      lobby.wheelSlices = availableGifts.filter((p) => p.id !== chosen.id).map(toSlice);
      lobby.phase = 'ready_to_spin';
    }

    lobby.updatedAt = Date.now();
    this.persist();
    return lobby;
  }

  spinWheel({ code, actorId }) {
    const lobby = this.lobbies.get(code);
    if (!lobby) throw new Error('Lobby not found.');
    if (lobby.phase !== 'ready_to_spin') {
      throw new Error('The wheel is not ready to spin right now.');
    }
    if (lobby.currentSpinnerId !== actorId) {
      throw new Error('Only the current spinner can spin the wheel.');
    }
    if (!lobby.wheelSlices || lobby.wheelSlices.length === 0) {
      throw new Error('No gifts remain on the wheel.');
    }

    // Derangement guard: when exactly 2 unplayed players remain [currentSpinner, otherUnplayed]
    // and otherUnplayed's own gift is still available, ensure we never leave otherUnplayed alone with their own gift.
    const unplayed = lobby.players.filter((p) => !p.hasPlayed);
    const availableGifts = lobby.players.filter((p) => p.giftAvailable);
    let candidates = [...lobby.wheelSlices];

    if (unplayed.length === 2) {
      const otherUnplayed = unplayed.find((p) => p.id !== lobby.currentSpinnerId);
      if (otherUnplayed) {
        const safeCandidates = candidates.filter((slice) => {
          const remainingGiftAfter = availableGifts.find((g) => g.id !== slice.id);
          return !remainingGiftAfter || remainingGiftAfter.id !== otherUnplayed.id;
        });
        if (safeCandidates.length > 0) {
          candidates = safeCandidates;
        }
      }
    }

    const winner = candidates[crypto.randomInt(candidates.length)];
    const winnerSliceIndex = lobby.wheelSlices.findIndex((s) => s.id === winner.id);

    const sliceCount = lobby.wheelSlices.length;
    const sliceAngle = 360 / sliceCount;
    const jitterRatio = sliceCount === 1 ? 0 : crypto.randomInt(-300, 301) / 1000;
    const desiredWheelAngle = winnerSliceIndex * sliceAngle + sliceAngle / 2 + jitterRatio * sliceAngle;
    const desiredFinalMod = (360 - (desiredWheelAngle % 360) + 360) % 360;

    const startRotation = lobby.wheelRotation || 0;
    const currentMod = ((startRotation % 360) + 360) % 360;
    const deltaMod = (desiredFinalMod - currentMod + 360) % 360;
    const extraSpins = 9 * 360;
    const targetRotation = startRotation + extraSpins + deltaMod;

    const now = Date.now();
    const spinner = lobby.players.find((p) => p.id === lobby.currentSpinnerId);

    lobby.lastSpin = {
      spinnerId: lobby.currentSpinnerId,
      spinnerName: spinner ? spinner.name : 'Spinner',
      winnerId: winner.id,
      winnerName: winner.name,
      winnerSliceIndex,
      startRotation,
      targetRotation,
      startedAt: now,
      durationMs: this.spinDurationMs,
    };
    lobby.phase = 'spinning';
    lobby.updatedAt = now;
    this.persist();

    this.clearSpinTimer(code);
    const timer = setTimeout(() => {
      this.spinTimers.delete(code);
      const current = this.lobbies.get(code);
      if (!current || current.phase !== 'spinning' || !current.lastSpin) return;
      current.phase = 'spin_result';
      current.wheelRotation = current.lastSpin.targetRotation;
      current.updatedAt = Date.now();
      this.persist();
      if (this.onBroadcastLobby) {
        this.onBroadcastLobby(code, 'spin_stopped', {
          winnerId: current.lastSpin.winnerId,
          winnerName: current.lastSpin.winnerName,
          spinnerId: current.lastSpin.spinnerId,
          spinnerName: current.lastSpin.spinnerName,
        });
      }
    }, this.spinDurationMs);

    this.spinTimers.set(code, timer);
    return lobby;
  }

  requestUndo({ code, actorId }) {
    const lobby = this.lobbies.get(code);
    if (!lobby) throw new Error('Lobby not found.');
    if (lobby.phase !== 'spin_result' || !lobby.lastSpin) {
      throw new Error('Undo is only available right after the wheel stops.');
    }
    if (lobby.currentSpinnerId !== actorId) {
      throw new Error('Only the current spinner can request an undo.');
    }
    if (lobby.undoDeclinedThisTurn) {
      throw new Error('An undo request for this spin was already declined.');
    }

    const otherPlayers = lobby.players.filter((p) => p.id !== actorId);
    if (otherPlayers.length === 0) {
      // Single-player fallback (not reachable in >=2 player games)
      lobby.lastSpin = null;
      lobby.phase = 'ready_to_spin';
      lobby.updatedAt = Date.now();
      this.persist();
      return { lobby, immediateUndo: true };
    }

    const spinner = lobby.players.find((p) => p.id === actorId);
    lobby.undoVote = {
      requesterId: actorId,
      requesterName: spinner ? spinner.name : 'Spinner',
      targetGiftName: lobby.lastSpin.winnerName,
      eligibleVoterIds: otherPlayers.map((p) => p.id),
      approvals: {},
      requestedAt: Date.now(),
    };
    lobby.phase = 'undo_voting';
    lobby.updatedAt = Date.now();
    this.persist();
    return { lobby, immediateUndo: false };
  }

  voteUndo({ code, actorId, approve }) {
    const lobby = this.lobbies.get(code);
    if (!lobby) throw new Error('Lobby not found.');
    if (lobby.phase !== 'undo_voting' || !lobby.undoVote) {
      throw new Error('There is no active undo request to vote on.');
    }

    const vote = lobby.undoVote;
    const voter = lobby.players.find((p) => p.id === actorId);
    if (!voter) throw new Error('Participant not found in this lobby.');

    // Allow requester to cancel their own undo request
    if (actorId === vote.requesterId && !approve) {
      lobby.undoVote = null;
      lobby.phase = 'spin_result';
      lobby.updatedAt = Date.now();
      this.persist();
      return { lobby, outcome: 'cancelled', actorName: voter.name };
    }

    if (!vote.eligibleVoterIds.includes(actorId)) {
      throw new Error('Only the other participants vote on this undo request.');
    }

    if (!approve) {
      lobby.undoVote = null;
      lobby.undoDeclinedThisTurn = true;
      lobby.phase = 'spin_result';
      lobby.updatedAt = Date.now();
      this.persist();
      return { lobby, outcome: 'declined', actorName: voter.name };
    }

    vote.approvals[actorId] = true;
    const allApproved = vote.eligibleVoterIds.every((id) => vote.approvals[id] === true);

    if (allApproved) {
      lobby.undoVote = null;
      lobby.lastSpin = null;
      lobby.undoDeclinedThisTurn = false;
      lobby.phase = 'ready_to_spin';
      lobby.updatedAt = Date.now();
      this.persist();
      return { lobby, outcome: 'approved', actorName: voter.name };
    }

    lobby.updatedAt = Date.now();
    this.persist();
    return { lobby, outcome: 'pending', actorName: voter.name };
  }

  nextTurn({ code, actorId }) {
    const lobby = this.lobbies.get(code);
    if (!lobby) throw new Error('Lobby not found.');
    if (lobby.phase !== 'spin_result' || !lobby.lastSpin) {
      throw new Error('Wait for the spin to finish before moving to the next spinner.');
    }
    if (lobby.currentSpinnerId !== actorId) {
      throw new Error('Only the current spinner can confirm and pass to the next spinner.');
    }

    const spinner = lobby.players.find((p) => p.id === lobby.currentSpinnerId);
    const giver = lobby.players.find((p) => p.id === lobby.lastSpin.winnerId);
    if (!spinner || !giver) {
      throw new Error('Invalid spin state.');
    }

    // Record pair: spinner receives gift from drawn giver
    spinner.hasPlayed = true;
    giver.giftAvailable = false;
    lobby.pairs.push({
      round: lobby.pairs.length + 1,
      receiverId: spinner.id,
      receiverName: spinner.name,
      giverId: giver.id,
      giverName: giver.name,
      autoAssigned: false,
    });

    lobby.lastSpin = null;
    lobby.undoVote = null;
    lobby.undoDeclinedThisTurn = false;

    const availableGifts = lobby.players.filter((p) => p.giftAvailable);
    const unplayed = lobby.players.filter((p) => !p.hasPlayed);

    if (availableGifts.length === 0 || unplayed.length === 0) {
      lobby.currentSpinnerId = null;
      lobby.wheelSlices = [];
      lobby.phase = 'ready_to_end';
    } else if (availableGifts.length === 1 && unplayed.length === 1) {
      this.assignFinalRemainingGift(lobby, unplayed[0], availableGifts[0]);
    } else if (!giver.hasPlayed) {
      // Drawn person hasn't played yet -> becomes next spinner automatically
      lobby.currentSpinnerId = giver.id;
      lobby.wheelSlices = availableGifts.filter((p) => p.id !== giver.id).map(toSlice);
      lobby.selectionReason = null;
      lobby.alreadyPlayedName = null;
      lobby.phase = 'ready_to_spin';
    } else {
      // Drawn person already played -> lobby creator selects the next spinner
      lobby.currentSpinnerId = null;
      lobby.wheelSlices = availableGifts.map(toSlice);
      lobby.selectionReason = 'already_played';
      lobby.alreadyPlayedName = giver.name;
      lobby.phase = 'selecting_spinner';
    }

    lobby.updatedAt = Date.now();
    this.persist();
    return lobby;
  }

  assignFinalRemainingGift(lobby, finalSpinner, finalGift) {
    lobby.currentSpinnerId = finalSpinner.id;
    lobby.wheelSlices = [toSlice(finalGift)];
    finalSpinner.hasPlayed = true;
    finalGift.giftAvailable = false;

    const finalPair = {
      round: lobby.pairs.length + 1,
      receiverId: finalSpinner.id,
      receiverName: finalSpinner.name,
      giverId: finalGift.id,
      giverName: finalGift.name,
      autoAssigned: true,
    };
    lobby.pairs.push(finalPair);
    lobby.finalAutoAssignment = finalPair;
    lobby.phase = 'ready_to_end';
  }

  endGame({ code, actorId }) {
    const lobby = this.lobbies.get(code);
    if (!lobby) throw new Error('Lobby not found.');
    if (lobby.creatorId !== actorId) {
      throw new Error('Only the lobby creator can end the game.');
    }
    if (lobby.phase !== 'ready_to_end') {
      throw new Error('Finish matching all gifts before ending the game.');
    }

    const now = Date.now();
    lobby.phase = 'ended';
    lobby.endedAt = now;
    lobby.updatedAt = now;

    const historyEntry = buildHistoryEntryFromLobby(lobby, now);
    this.history.set(historyEntry.id, historyEntry);
    lobby.lastHistoryId = historyEntry.id;

    this.persist();
    return lobby;
  }

  resetToWaiting({ code, actorId }) {
    const lobby = this.lobbies.get(code);
    if (!lobby) throw new Error('Lobby not found.');
    if (lobby.creatorId !== actorId) {
      throw new Error('Only the lobby creator can reset the lobby for a new round.');
    }
    if (lobby.phase !== 'ended') {
      throw new Error('Can only start a new round after the current game has ended.');
    }

    this.clearSpinTimer(code);
    lobby.players.forEach((p, idx) => {
      p.hasPlayed = false;
      p.giftAvailable = true;
      p.colorIndex = idx;
    });
    lobby.phase = 'waiting';
    lobby.currentSpinnerId = null;
    lobby.selectionReason = 'first_spinner';
    lobby.alreadyPlayedName = null;
    lobby.wheelSlices = lobby.players.map(toSlice);
    lobby.wheelRotation = 0;
    lobby.lastSpin = null;
    lobby.undoVote = null;
    lobby.undoDeclinedThisTurn = false;
    lobby.pairs = [];
    lobby.finalAutoAssignment = null;
    lobby.lastHistoryId = null;
    lobby.endedAt = null;
    lobby.updatedAt = Date.now();

    this.persist();
    return lobby;
  }

  terminateLobby({ code }) {
    const normalizedCode = (code || '').trim().toUpperCase();
    const lobby = this.lobbies.get(normalizedCode);
    if (!lobby || lobby.phase === 'ended') {
      throw new Error('Ongoing lobby not found.');
    }
    this.clearSpinTimer(normalizedCode);
    this.lobbies.delete(normalizedCode);
    this.persist();
    return lobby;
  }

  deleteHistory({ historyId }) {
    const entry = this.history.get(historyId);
    if (!entry) {
      throw new Error('History record not found.');
    }
    this.history.delete(historyId);

    // Also remove any ended lobby shell pointing to this deleted history record
    for (const [code, lobby] of this.lobbies.entries()) {
      if (lobby.phase === 'ended' && lobby.lastHistoryId === historyId) {
        this.clearSpinTimer(code);
        this.lobbies.delete(code);
      }
    }

    this.persist();
    return entry;
  }
}
