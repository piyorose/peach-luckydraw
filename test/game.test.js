import test from 'node:test';
import assert from 'node:assert/strict';
import { io as createClient } from 'socket.io-client';
import { createAppServer } from '../src/server.js';
import { GameEngine } from '../src/gameEngine.js';

function emitAck(socket, event, payload = {}, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for ack on "${event}"`));
    }, timeoutMs);
    socket.emit(event, payload, (res) => {
      clearTimeout(timer);
      resolve(res);
    });
  });
}

function waitForEvent(socket, event, timeoutMs = 3000) {
  if (event === 'connect' && socket.connected) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for event "${event}"`));
    }, timeoutMs);
    socket.once(event, (data) => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}

test('GameEngine: derangement guard prevents stranding final player with own gift across 100 random games', () => {
  for (let trial = 0; trial < 100; trial++) {
    const engine = new GameEngine({ spinDurationMs: 5 });
    const { lobby, playerId: hostId } = engine.createLobby({
      playerName: 'Alice',
      lobbyTitle: 'Party',
    });
    const code = lobby.code;
    engine.joinLobby({ code, playerName: 'Bob' });
    engine.joinLobby({ code, playerName: 'Charlie' });
    engine.joinLobby({ code, playerName: 'Diana' });
    engine.joinLobby({ code, playerName: 'Eve' });

    engine.startGame({ code, actorId: hostId });

    let guard = 0;
    while (lobby.phase !== 'ready_to_end' && guard++ < 25) {
      if (lobby.phase === 'selecting_spinner') {
        const unplayed = lobby.players.filter((p) => !p.hasPlayed);
        engine.selectSpinner({ code, actorId: hostId, spinnerId: unplayed[0].id });
      }
      if (lobby.phase === 'ready_to_spin') {
        // Ensure current spinner's own name is never on the wheel
        assert.equal(
          lobby.wheelSlices.some((s) => s.id === lobby.currentSpinnerId),
          false,
          'Current spinner must not appear on the wheel'
        );
        engine.spinWheel({ code, actorId: lobby.currentSpinnerId });
        // Fast-forward spin completion
        engine.clearSpinTimer(code);
        lobby.phase = 'spin_result';
        lobby.wheelRotation = lobby.lastSpin.targetRotation;
        engine.nextTurn({ code, actorId: lobby.currentSpinnerId });
      }
    }

    assert.equal(lobby.phase, 'ready_to_end');
    assert.equal(lobby.pairs.length, 5);

    const receivers = new Set();
    const givers = new Set();
    for (const pair of lobby.pairs) {
      assert.notEqual(pair.receiverId, pair.giverId, 'Nobody should ever receive their own gift');
      receivers.add(pair.receiverId);
      givers.add(pair.giverId);
    }
    assert.equal(receivers.size, 5, 'Every participant receives exactly 1 gift');
    assert.equal(givers.size, 5, 'Every participant gives exactly 1 gift');
  }
});

test('GameEngine: when drawn gift belongs to someone who already played, creator selects next spinner', () => {
  const engine = new GameEngine({ spinDurationMs: 5 });
  const { lobby, playerId: aliceId } = engine.createLobby({ playerName: 'Alice' });
  const code = lobby.code;
  const { playerId: bobId } = engine.joinLobby({ code, playerName: 'Bob' });
  const { playerId: charlieId } = engine.joinLobby({ code, playerName: 'Charlie' });
  const { playerId: dianaId } = engine.joinLobby({ code, playerName: 'Diana' });

  engine.startGame({ code, actorId: aliceId });
  engine.selectSpinner({ code, actorId: aliceId, spinnerId: aliceId });

  // Force Round 1: Alice spins Bob
  engine.spinWheel({ code, actorId: aliceId });
  engine.clearSpinTimer(code);
  lobby.lastSpin.winnerId = bobId;
  lobby.lastSpin.winnerName = 'Bob';
  lobby.phase = 'spin_result';
  engine.nextTurn({ code, actorId: aliceId });

  // Verify Bob is now current spinner AND Alice's gift is back on the wheel!
  assert.equal(lobby.currentSpinnerId, bobId);
  assert.equal(lobby.phase, 'ready_to_spin');
  assert.equal(
    lobby.wheelSlices.some((s) => s.id === aliceId),
    true,
    "Alice's gift is not yet given so Alice must exist on Bob's wheel"
  );
  assert.equal(
    lobby.wheelSlices.some((s) => s.id === bobId),
    false,
    "Bob's gift was already given to Alice so Bob is not on the wheel"
  );

  // Force Round 2: Bob spins Alice (who ALREADY played!)
  engine.spinWheel({ code, actorId: bobId });
  engine.clearSpinTimer(code);
  lobby.lastSpin.winnerId = aliceId;
  lobby.lastSpin.winnerName = 'Alice';
  lobby.phase = 'spin_result';
  engine.nextTurn({ code, actorId: bobId });

  // Since Alice already played, phase must return to selecting_spinner for the creator!
  assert.equal(lobby.phase, 'selecting_spinner');
  assert.equal(lobby.selectionReason, 'already_played');
  assert.equal(lobby.alreadyPlayedName, 'Alice');

  // Non-creator cannot select next spinner
  assert.throws(() => {
    engine.selectSpinner({ code, actorId: charlieId, spinnerId: charlieId });
  }, /Only the lobby creator/);

  // Creator selects Charlie -> Charlie spins Diana -> Diana auto-gets remaining Charlie gift!
  engine.selectSpinner({ code, actorId: aliceId, spinnerId: charlieId });
  assert.equal(lobby.currentSpinnerId, charlieId);
  assert.deepEqual(lobby.wheelSlices.map((s) => s.id), [dianaId]);

  engine.spinWheel({ code, actorId: charlieId });
  engine.clearSpinTimer(code);
  lobby.phase = 'spin_result';
  engine.nextTurn({ code, actorId: charlieId });

  // Only 1 gift (Charlie) remained for Diana -> auto-assigned and ready_to_end!
  assert.equal(lobby.phase, 'ready_to_end');
  assert.equal(lobby.pairs.length, 4);
  assert.equal(lobby.finalAutoAssignment.receiverId, dianaId);
  assert.equal(lobby.finalAutoAssignment.giverId, charlieId);
});

test('Full multiplayer Socket.IO flow: lobby, permissions, synchronized spin, unanimous undo, next, end game', async () => {
  const { httpServer, io } = createAppServer({ spinDurationMs: 120, dataFile: null });
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const { port } = httpServer.address();
  const url = `http://127.0.0.1:${port}`;

  const cAlice = createClient(url, { transports: ['websocket'] });
  const cBob = createClient(url, { transports: ['websocket'] });
  const cCharlie = createClient(url, { transports: ['websocket'] });

  try {
    await Promise.all([
      waitForEvent(cAlice, 'connect'),
      waitForEvent(cBob, 'connect'),
      waitForEvent(cCharlie, 'connect'),
    ]);

    // 1. Alice creates lobby
    const createRes = await emitAck(cAlice, 'create_lobby', {
      playerName: 'Alice',
      lobbyTitle: 'Xmas Eve',
    });
    assert.equal(createRes.ok, true);
    const code = createRes.lobby.code;
    const aliceId = createRes.playerId;

    // 2. Bob & Charlie see the lobby and join
    const listRes = await emitAck(cBob, 'list_lobbies');
    assert.equal(listRes.lobbies.some((l) => l.code === code), true);

    const bobJoin = await emitAck(cBob, 'join_lobby', { code, playerName: 'Bob' });
    const charlieJoin = await emitAck(cCharlie, 'join_lobby', { code, playerName: 'Charlie' });
    assert.equal(bobJoin.ok, true);
    assert.equal(charlieJoin.ok, true);

    // 3. Bob (non-creator) cannot start game
    const bobStart = await emitAck(cBob, 'start_game');
    assert.equal(bobStart.ok, false);

    // 4. Alice (creator) starts game and picks Alice as first spinner
    const startRes = await emitAck(cAlice, 'start_game');
    assert.equal(startRes.ok, true);
    assert.equal(startRes.lobby.phase, 'selecting_spinner');

    const selectRes = await emitAck(cAlice, 'select_spinner', { spinnerId: aliceId });
    assert.equal(selectRes.ok, true);
    assert.equal(selectRes.lobby.phase, 'ready_to_spin');
    assert.equal(selectRes.lobby.currentSpinnerId, aliceId);
    // Alice's name is NOT on the wheel
    assert.equal(selectRes.lobby.wheelSlices.some((s) => s.id === aliceId), false);

    // 5. Bob cannot spin while Alice is current spinner
    const bobSpin = await emitAck(cBob, 'spin_wheel');
    assert.equal(bobSpin.ok, false);

    // 6. Alice spins -> everyone receives spin_started and then spin_stopped
    const bobStoppedPromise = waitForEvent(cBob, 'spin_stopped', 2000);
    const spinRes = await emitAck(cAlice, 'spin_wheel');
    assert.equal(spinRes.ok, true);
    const stoppedPayload = await bobStoppedPromise;
    assert.ok(stoppedPayload.winnerName);

    // 7. Alice requests undo -> requires BOTH Bob and Charlie to approve!
    const undoReq = await emitAck(cAlice, 'request_undo');
    assert.equal(undoReq.ok, true);
    assert.equal(undoReq.lobby.phase, 'undo_voting');

    // Bob approves (1/2) -> still undo_voting!
    const bobVote = await emitAck(cBob, 'vote_undo', { approve: true });
    assert.equal(bobVote.ok, true);
    assert.equal(bobVote.outcome, 'pending');
    assert.equal(bobVote.lobby.phase, 'undo_voting');

    // Charlie approves (2/2) -> unanimous! Resets to ready_to_spin with Alice still spinner!
    const charlieVote = await emitAck(cCharlie, 'vote_undo', { approve: true });
    assert.equal(charlieVote.ok, true);
    assert.equal(charlieVote.outcome, 'approved');
    assert.equal(charlieVote.lobby.phase, 'ready_to_spin');
    assert.equal(charlieVote.lobby.currentSpinnerId, aliceId);

    // 8. Play through remaining spins to completion
    const socketByPlayerId = new Map([
      [aliceId, cAlice],
      [bobJoin.playerId, cBob],
      [charlieJoin.playerId, cCharlie],
    ]);

    let currentLobby = charlieVote.lobby;
    let safety = 0;
    while (currentLobby.phase !== 'ready_to_end' && safety++ < 10) {
      if (currentLobby.phase === 'selecting_spinner') {
        const nextCandidate = currentLobby.unplayedPlayers[0];
        const sel = await emitAck(cAlice, 'select_spinner', { spinnerId: nextCandidate.id });
        assert.equal(sel.ok, true);
        currentLobby = sel.lobby;
      }
      if (currentLobby.phase === 'ready_to_spin') {
        const spinnerSocket = socketByPlayerId.get(currentLobby.currentSpinnerId);
        const stopWait = waitForEvent(cAlice, 'spin_stopped', 2000);
        const sp = await emitAck(spinnerSocket, 'spin_wheel');
        assert.equal(sp.ok, true);
        await stopWait;

        const nxt = await emitAck(spinnerSocket, 'next_turn');
        assert.equal(nxt.ok, true);
        currentLobby = nxt.lobby;
      }
    }

    assert.equal(currentLobby.phase, 'ready_to_end');
    assert.equal(currentLobby.pairs.length, 3);

    // 9. Non-creator cannot end game; creator ends game and everyone gets final pairs
    const bobEnd = await emitAck(cBob, 'end_game');
    assert.equal(bobEnd.ok, false);

    const endRes = await emitAck(cAlice, 'end_game');
    assert.equal(endRes.ok, true);
    assert.equal(endRes.lobby.phase, 'ended');
    assert.equal(endRes.lobby.pairs.length, 3);
  } finally {
    cAlice.close();
    cBob.close();
    cCharlie.close();
    io.disconnectSockets(true);
    httpServer.closeAllConnections();
    await new Promise((resolve) => io.close(resolve));
  }
});

test('Finished lobby history lookup & Admin login / terminate lobby / delete history', async () => {
  const { httpServer, io } = createAppServer({ spinDurationMs: 40, dataFile: null });
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const { port } = httpServer.address();
  const url = `http://127.0.0.1:${port}`;

  const cHost = createClient(url, { transports: ['websocket'] });
  const cGuest = createClient(url, { transports: ['websocket'] });
  const cAdmin = createClient(url, { transports: ['websocket'] });

  try {
    await Promise.all([
      waitForEvent(cHost, 'connect'),
      waitForEvent(cGuest, 'connect'),
      waitForEvent(cAdmin, 'connect'),
    ]);

    // 1. Complete a 2-player game to generate a finished history record
    const created = await emitAck(cHost, 'create_lobby', {
      playerName: 'Peach',
      lobbyTitle: 'Holiday History Room',
    });
    assert.equal(created.ok, true);
    const code1 = created.lobby.code;

    const joined = await emitAck(cGuest, 'join_lobby', { code: code1, playerName: 'Mint' });
    assert.equal(joined.ok, true);

    await emitAck(cHost, 'start_game');
    await emitAck(cHost, 'select_spinner', { spinnerId: created.playerId });

    const stopWait = waitForEvent(cHost, 'spin_stopped', 2000);
    await emitAck(cHost, 'spin_wheel');
    await stopWait;

    const nextRes = await emitAck(cHost, 'next_turn');
    assert.equal(nextRes.lobby.phase, 'ready_to_end');

    const endRes = await emitAck(cHost, 'end_game');
    assert.equal(endRes.ok, true);
    const historyId = endRes.lobby.lastHistoryId;
    assert.ok(historyId, 'Ended lobby should record a history entry ID');

    // 2. Anyone can list history and retrieve the finished lobby's detailed gift pairs
    const histList = await emitAck(cAdmin, 'list_history');
    assert.equal(histList.ok, true);
    assert.equal(histList.history.length, 1);
    assert.equal(histList.history[0].id, historyId);

    const detail = await emitAck(cAdmin, 'get_history_detail', { historyId });
    assert.equal(detail.ok, true);
    assert.equal(detail.history.title, 'Holiday History Room');
    assert.equal(detail.history.pairs.length, 2);

    // 3. Unauthorized user cannot delete history or terminate ongoing lobbies
    const unauthDel = await emitAck(cGuest, 'admin_delete_history', { historyId });
    assert.equal(unauthDel.ok, false);

    // 4. Wrong admin password fails; default admin / P@ssw0rd succeeds
    const badLogin = await emitAck(cAdmin, 'admin_login', {
      username: 'admin',
      password: 'wrong-password',
    });
    assert.equal(badLogin.ok, false);

    const goodLogin = await emitAck(cAdmin, 'admin_login', {
      username: 'admin',
      password: 'P@ssw0rd',
    });
    assert.equal(goodLogin.ok, true);
    assert.ok(goodLogin.adminToken);

    const verifyRes = await emitAck(cAdmin, 'admin_verify', {
      adminToken: goodLogin.adminToken,
    });
    assert.equal(verifyRes.ok, true);

    // 5. Create an ongoing lobby and verify Admin can terminate it in real time
    const ongoing = await emitAck(cHost, 'create_lobby', {
      playerName: 'Peach',
      lobbyTitle: 'Ongoing Party To Terminate',
    });
    assert.equal(ongoing.ok, true);
    const code2 = ongoing.lobby.code;

    const terminatedEventPromise = waitForEvent(cHost, 'lobby_terminated', 2000);
    const termRes = await emitAck(cAdmin, 'admin_terminate_lobby', {
      code: code2,
      adminToken: goodLogin.adminToken,
    });
    assert.equal(termRes.ok, true);
    const termNotice = await terminatedEventPromise;
    assert.equal(termNotice.code, code2);

    const afterTermList = await emitAck(cAdmin, 'list_lobbies');
    assert.equal(afterTermList.lobbies.some((l) => l.code === code2), false);

    // 6. Verify Admin can delete finished lobby history
    const deletedEventPromise = waitForEvent(cGuest, 'history_deleted', 2000);
    const delRes = await emitAck(cAdmin, 'admin_delete_history', {
      historyId,
      adminToken: goodLogin.adminToken,
    });
    assert.equal(delRes.ok, true);
    const delNotice = await deletedEventPromise;
    assert.equal(delNotice.historyId, historyId);

    const afterDelHist = await emitAck(cAdmin, 'list_history');
    assert.equal(afterDelHist.history.length, 0);
  } finally {
    cHost.close();
    cGuest.close();
    cAdmin.close();
    io.disconnectSockets(true);
    httpServer.closeAllConnections();
    await new Promise((resolve) => io.close(resolve));
  }
});
