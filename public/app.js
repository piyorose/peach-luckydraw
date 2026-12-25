import { GiftWheelRenderer, ConfettiBurst } from './wheel.js';

const STORAGE_TOKEN_KEY = 'peach_luckydraw_player_token';
const STORAGE_NAME_KEY = 'peach_luckydraw_player_name';
const STORAGE_LOBBY_KEY = 'peach_luckydraw_lobby_code';

function getOrCreatePlayerToken() {
  let token = sessionStorage.getItem(STORAGE_TOKEN_KEY);
  if (!token) {
    token = (crypto.randomUUID && crypto.randomUUID()) || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    sessionStorage.setItem(STORAGE_TOKEN_KEY, token);
  }
  return token;
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str ?? '';
  return div.innerHTML;
}

const state = {
  playerToken: getOrCreatePlayerToken(),
  playerId: null,
  playerName: sessionStorage.getItem(STORAGE_NAME_KEY) || localStorage.getItem(STORAGE_NAME_KEY) || '',
  lobby: null,
  directory: [],
  announcedSpinKey: null,
  loudTimer: null,
};

// DOM References
const els = {
  connPill: document.getElementById('connection-pill'),
  connLabel: document.getElementById('connection-label'),
  topbarPlayerBadge: document.getElementById('topbar-player-badge'),
  topbarPlayerName: document.getElementById('topbar-player-name'),
  leaveRoomBtn: document.getElementById('leave-room-btn'),
  brandHome: document.getElementById('brand-home'),
  toastContainer: document.getElementById('toast-container'),

  viewHome: document.getElementById('view-home'),
  viewWaiting: document.getElementById('view-waiting'),
  viewGame: document.getElementById('view-game'),
  viewResults: document.getElementById('view-results'),

  createForm: document.getElementById('home-create-form'),
  playerNameInput: document.getElementById('player-name-input'),
  lobbyTitleInput: document.getElementById('lobby-title-input'),
  joinCodeForm: document.getElementById('join-code-form'),
  joinCodeInput: document.getElementById('join-code-input'),
  lobbyList: document.getElementById('lobby-list'),

  waitingTitle: document.getElementById('waiting-title'),
  waitingCode: document.getElementById('waiting-code'),
  copyInviteBtn: document.getElementById('copy-invite-btn'),
  waitingCount: document.getElementById('waiting-count'),
  waitingPlayers: document.getElementById('waiting-players'),
  waitingHostControls: document.getElementById('waiting-host-controls'),
  waitingHostHint: document.getElementById('waiting-host-hint'),
  startGameBtn: document.getElementById('start-game-btn'),
  waitingGuestNotice: document.getElementById('waiting-guest-notice'),
  waitingHostName: document.getElementById('waiting-host-name'),

  gameRoomTitle: document.getElementById('game-room-title'),
  gameRoomCode: document.getElementById('game-room-code'),
  remainingGiftsCount: document.getElementById('remaining-gifts-count'),
  matchedPairsCount: document.getElementById('matched-pairs-count'),
  currentSpinnerName: document.getElementById('current-spinner-name'),
  currentSpinnerSub: document.getElementById('current-spinner-sub'),
  wheelCanvas: document.getElementById('wheel-canvas'),
  phaseActionCard: document.getElementById('phase-action-card'),
  livePairsList: document.getElementById('live-pairs-list'),
  gamePlayersList: document.getElementById('game-players-list'),

  resultsSubtitle: document.getElementById('results-subtitle'),
  playAgainBtn: document.getElementById('play-again-btn'),
  backHomeBtn: document.getElementById('back-home-btn'),
  myGiftSummary: document.getElementById('my-gift-summary'),
  myGiverName: document.getElementById('my-giver-name'),
  myReceiverName: document.getElementById('my-receiver-name'),
  finalPairsList: document.getElementById('final-pairs-list'),

  loudOverlay: document.getElementById('loud-announcement'),
  loudKicker: document.getElementById('loud-kicker'),
  loudWinnerName: document.getElementById('loud-winner-name'),
  loudDetail: document.getElementById('loud-detail'),
  loudDismissBtn: document.getElementById('loud-dismiss-btn'),

  undoModal: document.getElementById('undo-modal'),
  undoModalDesc: document.getElementById('undo-modal-desc'),
  undoVotersList: document.getElementById('undo-voters-list'),
  undoVoterActions: document.getElementById('undo-voter-actions'),
  approveUndoBtn: document.getElementById('approve-undo-btn'),
  declineUndoBtn: document.getElementById('decline-undo-btn'),
  undoRequesterActions: document.getElementById('undo-requester-actions'),
  cancelUndoBtn: document.getElementById('cancel-undo-btn'),

  confettiCanvas: document.getElementById('confetti-canvas'),
};

if (state.playerName) {
  els.playerNameInput.value = state.playerName;
}

// Prefill room code if URL has ?lobby=XXXX
const urlParams = new URLSearchParams(window.location.search);
const urlLobbyCode = (urlParams.get('lobby') || '').trim().toUpperCase();
if (urlLobbyCode) {
  els.joinCodeInput.value = urlLobbyCode;
}

const confetti = new ConfettiBurst(els.confettiCanvas);
const wheel = new GiftWheelRenderer(els.wheelCanvas);

function showToast(message, { error = false } = {}) {
  const item = document.createElement('div');
  item.className = `toast${error ? ' is-error' : ''}`;
  item.textContent = message;
  els.toastContainer.appendChild(item);
  setTimeout(() => {
    item.remove();
  }, 4200);
}

function savePlayerName(name) {
  const clean = name.trim();
  if (!clean) return;
  state.playerName = clean;
  sessionStorage.setItem(STORAGE_NAME_KEY, clean);
  localStorage.setItem(STORAGE_NAME_KEY, clean);
}

function updateUrlCode(code) {
  const url = new URL(window.location.href);
  if (code) {
    url.searchParams.set('lobby', code);
    sessionStorage.setItem(STORAGE_LOBBY_KEY, code);
  } else {
    url.searchParams.delete('lobby');
    sessionStorage.removeItem(STORAGE_LOBBY_KEY);
  }
  window.history.replaceState({}, '', url.toString());
}

// Socket.IO connection
const socket = window.io({
  transports: ['websocket', 'polling'],
});

socket.on('connect', () => {
  els.connPill.classList.remove('is-offline');
  els.connPill.classList.add('is-online');
  els.connLabel.textContent = 'Live';

  // Auto-rejoin previous room in this tab if disconnected briefly or refreshed
  const savedCode = sessionStorage.getItem(STORAGE_LOBBY_KEY) || urlLobbyCode;
  const savedName = sessionStorage.getItem(STORAGE_NAME_KEY);
  if (savedCode && savedName) {
    socket.emit(
      'join_lobby',
      {
        code: savedCode,
        playerToken: state.playerToken,
        playerName: savedName,
      },
      (res) => {
        if (res?.ok) {
          state.playerId = res.playerId;
          applyLobbyState(res.lobby);
        } else if (!state.lobby) {
          sessionStorage.removeItem(STORAGE_LOBBY_KEY);
        }
      }
    );
  }
});

socket.on('disconnect', () => {
  els.connPill.classList.remove('is-online');
  els.connPill.classList.add('is-offline');
  els.connLabel.textContent = 'Reconnecting...';
});

socket.on('lobbies_updated', (lobbies) => {
  state.directory = Array.isArray(lobbies) ? lobbies : [];
  renderLobbyDirectory();
});

socket.on('lobby_state', (lobby) => {
  applyLobbyState(lobby);
});

socket.on('spin_started', (spin) => {
  if (!spin) return;
  wheel.startSynchronizedSpin({
    startRotation: spin.startRotation,
    targetRotation: spin.targetRotation,
    durationMs: spin.durationMs,
    elapsedMs: spin.elapsedMs || 0,
  });
});

socket.on('spin_stopped', (payload) => {
  if (!payload) return;
  triggerLoudAnnouncement({
    kicker: 'The wheel stopped on',
    winnerName: `${payload.winnerName}!`,
    detail: `${payload.spinnerName} receives ${payload.winnerName}'s Christmas gift!`,
    spinKey: `${payload.spinnerId}:${payload.winnerId}:${Date.now()}`,
  });
});

socket.on('undo_resolved', (payload) => {
  if (!payload) return;
  if (payload.outcome === 'approved') {
    showToast('Everyone approved! The last spin was undone — spin again.');
  } else if (payload.outcome === 'declined') {
    showToast(`Undo was declined by ${payload.actorName}. Confirm & move to next spinner.`);
  } else if (payload.outcome === 'cancelled') {
    showToast('Undo request cancelled.');
  }
});

function triggerLoudAnnouncement({ kicker, winnerName, detail }) {
  if (state.loudTimer) {
    clearTimeout(state.loudTimer);
    state.loudTimer = null;
  }
  els.loudKicker.textContent = kicker;
  els.loudWinnerName.textContent = winnerName;
  els.loudDetail.textContent = detail;
  els.loudOverlay.classList.remove('hidden');
  confetti.fire();

  state.loudTimer = setTimeout(() => {
    dismissLoudAnnouncement();
  }, 4200);
}

function dismissLoudAnnouncement() {
  if (state.loudTimer) {
    clearTimeout(state.loudTimer);
    state.loudTimer = null;
  }
  els.loudOverlay.classList.add('hidden');
}

els.loudDismissBtn.addEventListener('click', dismissLoudAnnouncement);
els.loudOverlay.addEventListener('click', (e) => {
  if (e.target === els.loudOverlay) dismissLoudAnnouncement();
});

function switchView(activeView) {
  for (const v of [els.viewHome, els.viewWaiting, els.viewGame, els.viewResults]) {
    v.classList.toggle('hidden', v !== activeView);
  }
  const inLobby = activeView !== els.viewHome;
  els.leaveRoomBtn.classList.toggle('hidden', !inLobby);
  updateTopbarIdentity(inLobby);
  if (activeView === els.viewGame) {
    requestAnimationFrame(() => wheel.handleResize());
  }
}

function updateTopbarIdentity(inLobby) {
  if (!inLobby || !state.lobby) {
    els.topbarPlayerBadge.classList.add('hidden');
    els.topbarPlayerName.textContent = '';
    return;
  }
  const me = state.lobby.players.find((p) => p.id === state.playerId);
  const displayName = me ? me.name : state.playerName;
  if (displayName) {
    els.topbarPlayerName.textContent = me?.isCreator ? `${displayName} ★` : displayName;
    els.topbarPlayerBadge.classList.remove('hidden');
  } else {
    els.topbarPlayerBadge.classList.add('hidden');
  }
}

function renderLobbyDirectory() {
  if (!state.directory.length) {
    els.lobbyList.innerHTML = `
      <div class="empty-box">
        <p class="empty-title">No active lobbies right now</p>
        <p class="empty-copy">Enter your name on the left and create the first Christmas room.</p>
      </div>
    `;
    return;
  }

  els.lobbyList.innerHTML = state.directory
    .map((item) => {
      const statusText = item.joinable ? 'Waiting room open' : 'Draw in progress';
      const btnLabel = item.joinable ? 'Enter lobby' : 'Reconnect';
      return `
        <div class="lobby-card">
          <div>
            <p class="lobby-card-title">${escapeHtml(item.title)}</p>
            <div class="lobby-card-meta">
              Host: <strong>${escapeHtml(item.creatorName)}</strong> &bull;
              ${item.playerCount} ${item.playerCount === 1 ? 'person' : 'people'} &bull;
              Code: <strong>${escapeHtml(item.code)}</strong> &bull;
              ${statusText}
            </div>
          </div>
          <button class="btn ${item.joinable ? 'btn-secondary' : 'btn-ghost'} btn-sm" data-join-code="${escapeHtml(item.code)}" type="button">
            ${btnLabel}
          </button>
        </div>
      `;
    })
    .join('');
}

els.lobbyList.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-join-code]');
  if (!btn) return;
  const code = btn.getAttribute('data-join-code');
  attemptJoinLobby(code);
});

function getTypedPlayerName() {
  const name = els.playerNameInput.value.trim();
  if (!name) {
    els.playerNameInput.focus();
    showToast('Enter your name first so everyone sees you in the lobby.', { error: true });
    return null;
  }
  savePlayerName(name);
  return name;
}

els.createForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const playerName = getTypedPlayerName();
  if (!playerName) return;

  const lobbyTitle = els.lobbyTitleInput.value.trim();
  socket.emit(
    'create_lobby',
    {
      playerToken: state.playerToken,
      playerName,
      lobbyTitle,
    },
    (res) => {
      if (!res?.ok) {
        showToast(res?.error || 'Could not create lobby.', { error: true });
        return;
      }
      state.playerId = res.playerId;
      updateUrlCode(res.lobby.code);
      applyLobbyState(res.lobby);
    }
  );
});

els.joinCodeForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const code = els.joinCodeInput.value.trim().toUpperCase();
  if (!code) {
    els.joinCodeInput.focus();
    showToast('Enter a 4-character room code or select an open lobby below.', { error: true });
    return;
  }
  attemptJoinLobby(code);
});

function attemptJoinLobby(code) {
  const playerName = getTypedPlayerName();
  if (!playerName) return;

  socket.emit(
    'join_lobby',
    {
      code,
      playerToken: state.playerToken,
      playerName,
    },
    (res) => {
      if (!res?.ok) {
        showToast(res?.error || 'Could not join lobby.', { error: true });
        return;
      }
      state.playerId = res.playerId;
      updateUrlCode(res.lobby.code);
      applyLobbyState(res.lobby);
    }
  );
}

function leaveCurrentLobby() {
  socket.emit('leave_lobby', {}, () => {
    state.lobby = null;
    wheel.stopAnimation(0);
    els.undoModal.classList.add('hidden');
    dismissLoudAnnouncement();
    updateUrlCode(null);
    switchView(els.viewHome);
  });
}

els.leaveRoomBtn.addEventListener('click', leaveCurrentLobby);
els.backHomeBtn.addEventListener('click', leaveCurrentLobby);

els.copyInviteBtn.addEventListener('click', async () => {
  if (!state.lobby) return;
  const shareUrl = `${window.location.origin}/?lobby=${encodeURIComponent(state.lobby.code)}`;
  try {
    await navigator.clipboard.writeText(shareUrl);
    showToast(`Invite link copied (Room ${state.lobby.code})`);
  } catch {
    showToast(`Share code: ${state.lobby.code}`);
  }
});

els.startGameBtn.addEventListener('click', () => {
  socket.emit('start_game', {}, (res) => {
    if (!res?.ok) {
      showToast(res?.error || 'Could not start game.', { error: true });
    }
  });
});

els.playAgainBtn.addEventListener('click', () => {
  socket.emit('reset_lobby', {}, (res) => {
    if (!res?.ok) {
      showToast(res?.error || 'Could not start a new round.', { error: true });
    }
  });
});

els.approveUndoBtn.addEventListener('click', () => {
  socket.emit('vote_undo', { approve: true }, (res) => {
    if (!res?.ok) showToast(res?.error || 'Could not submit vote.', { error: true });
  });
});

els.declineUndoBtn.addEventListener('click', () => {
  socket.emit('vote_undo', { approve: false }, (res) => {
    if (!res?.ok) showToast(res?.error || 'Could not submit vote.', { error: true });
  });
});

els.cancelUndoBtn.addEventListener('click', () => {
  socket.emit('vote_undo', { approve: false }, (res) => {
    if (!res?.ok) showToast(res?.error || 'Could not cancel undo.', { error: true });
  });
});

function applyLobbyState(lobby) {
  if (!lobby) return;
  const prevPhase = state.lobby?.phase;
  state.lobby = lobby;
  if (!state.playerId) {
    state.playerId = state.playerToken;
  }
  updateUrlCode(lobby.code);

  if (lobby.phase === 'waiting') {
    els.undoModal.classList.add('hidden');
    renderWaitingRoom(lobby);
    switchView(els.viewWaiting);
    return;
  }

  if (lobby.phase === 'ended') {
    els.undoModal.classList.add('hidden');
    dismissLoudAnnouncement();
    renderFinalResults(lobby);
    switchView(els.viewResults);
    return;
  }

  // Active Game Phases: selecting_spinner | ready_to_spin | spinning | spin_result | undo_voting | ready_to_end
  switchView(els.viewGame);
  renderGameStage(lobby, prevPhase);
}

function renderWaitingRoom(lobby) {
  const isCreator = lobby.creatorId === state.playerId;
  const creator = lobby.players.find((p) => p.id === lobby.creatorId);

  els.waitingTitle.textContent = lobby.title;
  els.waitingCode.textContent = lobby.code;
  els.waitingCount.textContent = String(lobby.players.length);
  els.waitingHostName.textContent = creator ? creator.name : 'the host';

  els.waitingPlayers.innerHTML = lobby.players
    .map((p) => {
      const isMe = p.id === state.playerId;
      const badges = [];
      if (p.isCreator) badges.push('<span class="badge-host">★ Lobby creator</span>');
      if (isMe) badges.push('<span>You</span>');
      if (!p.connected) badges.push('<span>Offline</span>');

      return `
        <li class="player-tag${isMe ? ' is-me' : ''}">
          <span class="tag-hole" aria-hidden="true"></span>
          <div class="tag-body">
            <div class="tag-name">${escapeHtml(p.name)}</div>
            <div class="tag-badges">${badges.join(' &bull; ') || 'Ready'}</div>
          </div>
        </li>
      `;
    })
    .join('');

  els.waitingHostControls.classList.toggle('hidden', !isCreator);
  els.waitingGuestNotice.classList.toggle('hidden', isCreator);

  if (isCreator) {
    const enough = lobby.players.length >= 2;
    els.startGameBtn.disabled = !enough;
    els.waitingHostHint.textContent = enough
      ? `${lobby.players.length} participants ready. Click below when everyone is in!`
      : 'At least 2 participants need to join before starting the lucky draw.';
  }
}

function renderGameStage(lobby, prevPhase) {
  const isCreator = lobby.creatorId === state.playerId;
  const isCurrentSpinner = lobby.currentSpinnerId === state.playerId;
  const currentSpinner = lobby.players.find((p) => p.id === lobby.currentSpinnerId);
  const creator = lobby.players.find((p) => p.id === lobby.creatorId);

  els.gameRoomTitle.textContent = lobby.title;
  els.gameRoomCode.textContent = lobby.code;
  els.remainingGiftsCount.textContent = String(lobby.availableGifts.length);
  els.matchedPairsCount.textContent = String(lobby.pairs.length);

  // Spotlight Banner
  if (lobby.phase === 'selecting_spinner') {
    els.currentSpinnerName.textContent = 'Selecting spinner...';
    els.currentSpinnerSub.textContent =
      lobby.selectionReason === 'already_played' && lobby.alreadyPlayedName
        ? `${lobby.alreadyPlayedName} already played earlier — host chooses who spins next.`
        : `Host (${creator ? creator.name : 'Creator'}) chooses who spins first.`;
  } else if (lobby.phase === 'ready_to_end' && lobby.finalAutoAssignment) {
    els.currentSpinnerName.textContent = lobby.finalAutoAssignment.receiverName;
    els.currentSpinnerSub.textContent = `Final remaining gift from ${lobby.finalAutoAssignment.giverName} matched automatically!`;
  } else if (currentSpinner) {
    els.currentSpinnerName.textContent = `${currentSpinner.name}${isCurrentSpinner ? ' (You)' : ''}`;
    els.currentSpinnerSub.textContent = currentSpinner.giftAvailable
      ? `${currentSpinner.name}'s own gift is held off the wheel during their turn`
      : `${currentSpinner.name}'s gift was already claimed earlier`;
  }

  // Wheel Slices & Spin State
  if (lobby.phase === 'spinning' && lobby.lastSpin) {
    wheel.setSlicesAndRotation(lobby.wheelSlices, null);
    if (!wheel.activeSpin) {
      wheel.startSynchronizedSpin({
        startRotation: lobby.lastSpin.startRotation,
        targetRotation: lobby.lastSpin.targetRotation,
        durationMs: lobby.lastSpin.durationMs,
        elapsedMs: lobby.lastSpin.elapsedMs || 0,
      });
    }
  } else {
    wheel.stopAnimation(lobby.wheelRotation);
    wheel.setSlicesAndRotation(lobby.wheelSlices, lobby.wheelRotation);
  }

  // Celebrate when entering ready_to_end (final 1 gift left!)
  if (lobby.phase === 'ready_to_end' && prevPhase !== 'ready_to_end' && lobby.finalAutoAssignment) {
    triggerLoudAnnouncement({
      kicker: 'Only 1 gift left on the wheel!',
      winnerName: `${lobby.finalAutoAssignment.giverName}!`,
      detail: `${lobby.finalAutoAssignment.receiverName} automatically receives the last remaining gift from ${lobby.finalAutoAssignment.giverName}!`,
    });
  }

  renderPhaseActionCard(lobby, { isCreator, isCurrentSpinner, currentSpinner, creator });
  renderLivePairs(lobby);
  renderGamePlayers(lobby);
  renderUndoModal(lobby);
}

function renderPhaseActionCard(lobby, { isCreator, isCurrentSpinner, currentSpinner, creator }) {
  const card = els.phaseActionCard;

  if (lobby.phase === 'selecting_spinner') {
    const heading =
      lobby.selectionReason === 'already_played'
        ? 'Choose the next spinner'
        : 'Choose the start spinner';
    const explanation =
      lobby.selectionReason === 'already_played' && lobby.alreadyPlayedName
        ? `${escapeHtml(lobby.alreadyPlayedName)} already spun earlier! ${
            isCreator
              ? 'Select who spins next from the remaining guests:'
              : `Waiting for ${escapeHtml(creator?.name || 'the host')} to pick the next spinner...`
          }`
        : isCreator
          ? 'Pick who gets the very first spin. Their name will step off the wheel and become the current spinner:'
          : `Waiting for ${escapeHtml(creator?.name || 'the host')} to pick who spins first...`;

    if (isCreator) {
      const buttons = lobby.unplayedPlayers
        .map(
          (p) => `
          <button class="candidate-btn" data-select-spinner="${escapeHtml(p.id)}" type="button">
            ${escapeHtml(p.name)}
          </button>
        `
        )
        .join('');
      card.innerHTML = `
        <h2 class="phase-title">${heading}</h2>
        <p class="phase-desc">${explanation}</p>
        <div class="candidate-grid">${buttons}</div>
      `;
    } else {
      card.innerHTML = `
        <h2 class="phase-title">${heading}</h2>
        <p class="phase-desc">${explanation}</p>
      `;
    }
    return;
  }

  if (lobby.phase === 'ready_to_spin') {
    if (isCurrentSpinner) {
      card.innerHTML = `
        <h2 class="phase-title">It is your turn to spin!</h2>
        <p class="phase-desc">
          Tap below to spin the wheel of remaining gifts. Everyone in the lobby will watch your spin live.
        </p>
        <button id="spin-now-btn" class="btn btn-primary btn-lg btn-block" type="button">
          Spin the wheel
        </button>
      `;
      document.getElementById('spin-now-btn')?.addEventListener('click', (e) => {
        e.currentTarget.disabled = true;
        socket.emit('spin_wheel', {}, (res) => {
          if (!res?.ok) {
            showToast(res?.error || 'Could not spin wheel.', { error: true });
            renderGameStage(state.lobby, state.lobby?.phase);
          }
        });
      });
    } else {
      card.innerHTML = `
        <h2 class="phase-title">${escapeHtml(currentSpinner?.name || 'Spinner')} is up!</h2>
        <p class="phase-desc">
          Watch the wheel — waiting for <strong>${escapeHtml(currentSpinner?.name || 'the current spinner')}</strong> to hit Spin.
        </p>
      `;
    }
    return;
  }

  if (lobby.phase === 'spinning') {
    card.innerHTML = `
      <h2 class="phase-title">Wheel is spinning...</h2>
      <p class="phase-desc">
        <strong>${escapeHtml(currentSpinner?.name || 'Spinner')}</strong> gave the wheel a spin! Slowing down to reveal whose gift they get...
      </p>
    `;
    return;
  }

  if (lobby.phase === 'spin_result' || lobby.phase === 'undo_voting') {
    const winnerName = lobby.lastSpin?.winnerName || '—';
    const spinnerName = currentSpinner?.name || 'Spinner';

    const slipHtml = `
      <div class="result-highlight-slip">
        <div class="result-slip-kicker">Wheel stopped on</div>
        <div class="result-slip-winner">🎁 ${escapeHtml(winnerName)}</div>
        <div class="result-slip-detail">
          <strong>${escapeHtml(spinnerName)}</strong> receives <strong>${escapeHtml(winnerName)}</strong>'s gift
        </div>
      </div>
    `;

    if (isCurrentSpinner && lobby.phase === 'spin_result') {
      const undoBtnHtml = lobby.undoDeclinedThisTurn
        ? ''
        : `
          <button id="request-undo-btn" class="btn btn-ghost btn-block" type="button">
            Request undo from everyone
          </button>
        `;
      card.innerHTML = `
        <h2 class="phase-title">Confirm your draw or ask to undo</h2>
        ${slipHtml}
        <div class="phase-btn-stack">
          <button id="confirm-next-btn" class="btn btn-gold btn-lg btn-block" type="button">
            Next spinner
          </button>
          ${undoBtnHtml}
        </div>
      `;

      document.getElementById('confirm-next-btn')?.addEventListener('click', (e) => {
        e.currentTarget.disabled = true;
        socket.emit('next_turn', {}, (res) => {
          if (!res?.ok) {
            showToast(res?.error || 'Could not advance turn.', { error: true });
            renderGameStage(state.lobby, state.lobby?.phase);
          }
        });
      });

      document.getElementById('request-undo-btn')?.addEventListener('click', () => {
        socket.emit('request_undo', {}, (res) => {
          if (!res?.ok) {
            showToast(res?.error || 'Could not request undo.', { error: true });
          }
        });
      });
    } else {
      card.innerHTML = `
        <h2 class="phase-title">Gift drawn!</h2>
        ${slipHtml}
        <p class="phase-desc">
          Waiting for <strong>${escapeHtml(spinnerName)}</strong> to click Next (or request an undo vote).
        </p>
      `;
    }
    return;
  }

  if (lobby.phase === 'ready_to_end') {
    const auto = lobby.finalAutoAssignment;
    const autoHtml = auto
      ? `
        <div class="result-highlight-slip">
          <div class="result-slip-kicker">1 gift remained on the wheel</div>
          <div class="result-slip-winner">🎁 ${escapeHtml(auto.giverName)}</div>
          <div class="result-slip-detail">
            <strong>${escapeHtml(auto.receiverName)}</strong> receives the final gift from <strong>${escapeHtml(auto.giverName)}</strong>!
          </div>
        </div>
      `
      : '';

    if (isCreator) {
      card.innerHTML = `
        <h2 class="phase-title">All Christmas gifts matched!</h2>
        ${autoHtml}
        <p class="phase-desc">Everyone has been paired with a gift. Open the final results board for the whole room:</p>
        <button id="end-game-btn" class="btn btn-gold btn-lg btn-block" type="button">
          End game &amp; view final results
        </button>
      `;
      document.getElementById('end-game-btn')?.addEventListener('click', (e) => {
        e.currentTarget.disabled = true;
        socket.emit('end_game', {}, (res) => {
          if (!res?.ok) {
            showToast(res?.error || 'Could not end game.', { error: true });
            renderGameStage(state.lobby, state.lobby?.phase);
          }
        });
      });
    } else {
      card.innerHTML = `
        <h2 class="phase-title">All Christmas gifts matched!</h2>
        ${autoHtml}
        <p class="phase-desc">
          Waiting for <strong>${escapeHtml(creator?.name || 'the host')}</strong> to end the game and reveal the full gift exchange summary.
        </p>
      `;
    }
  }
}

els.phaseActionCard.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-select-spinner]');
  if (!btn) return;
  const spinnerId = btn.getAttribute('data-select-spinner');
  socket.emit('select_spinner', { spinnerId }, (res) => {
    if (!res?.ok) {
      showToast(res?.error || 'Could not select spinner.', { error: true });
    }
  });
});

function renderLivePairs(lobby) {
  if (!lobby.pairs.length) {
    els.livePairsList.innerHTML = '<li class="muted-empty">No gifts claimed yet.</li>';
    return;
  }

  els.livePairsList.innerHTML = [...lobby.pairs]
    .reverse()
    .map(
      (pair) => `
      <li class="live-pair-item">
        <span>#${pair.round} <strong>${escapeHtml(pair.giverName)}</strong>'s gift <span class="pair-arrow">&rarr;</span> <strong>${escapeHtml(pair.receiverName)}</strong></span>
        <span class="muted-empty">${pair.autoAssigned ? 'Last gift' : 'Spun'}</span>
      </li>
    `
    )
    .join('');
}

function renderGamePlayers(lobby) {
  els.gamePlayersList.innerHTML = lobby.players
    .map((p) => {
      const isMe = p.id === state.playerId;
      const giftPill = p.giftAvailable
        ? '<span class="mini-pill gift-in">Gift available</span>'
        : '<span class="mini-pill gift-out">Gift taken</span>';
      const turnPill = p.hasPlayed
        ? '<span class="mini-pill played">Got gift</span>'
        : '';

      return `
        <li class="game-player-row">
          <div class="gp-left">
            <span class="gp-dot${p.connected ? '' : ' offline'}"></span>
            <span class="gp-name">${escapeHtml(p.name)}${isMe ? ' (You)' : ''}${p.isCreator ? ' ★' : ''}</span>
          </div>
          <div class="gp-pills">
            ${turnPill}
            ${giftPill}
          </div>
        </li>
      `;
    })
    .join('');
}

function renderUndoModal(lobby) {
  if (lobby.phase !== 'undo_voting' || !lobby.undoVote) {
    els.undoModal.classList.add('hidden');
    return;
  }

  // Ensure loud overlay doesn't block undo modal voting
  dismissLoudAnnouncement();
  els.undoModal.classList.remove('hidden');

  const vote = lobby.undoVote;
  const approvedCount = Object.values(vote.approvals || {}).filter(Boolean).length;
  const totalNeeded = vote.eligibleVoterIds.length;

  els.undoModalDesc.innerHTML = `
    <strong>${escapeHtml(vote.requesterName)}</strong> asked to undo drawing
    <strong>${escapeHtml(vote.targetGiftName)}</strong>'s gift.
    Every other participant must approve (${approvedCount}/${totalNeeded} approved).
  `;

  els.undoVotersList.innerHTML = vote.eligibleVoterIds
    .map((voterId) => {
      const p = lobby.players.find((x) => x.id === voterId);
      const approved = Boolean(vote.approvals?.[voterId]);
      const isMe = voterId === state.playerId;
      return `
        <div class="voter-row">
          <span>${escapeHtml(p?.name || 'Guest')}${isMe ? ' (You)' : ''}</span>
          <span class="voter-status ${approved ? 'approved' : 'waiting'}">
            ${approved ? 'Approved ✓' : 'Waiting...'}
          </span>
        </div>
      `;
    })
    .join('');

  const isRequester = vote.requesterId === state.playerId;
  const isEligibleVoter = vote.eligibleVoterIds.includes(state.playerId);
  const alreadyApproved = Boolean(vote.approvals?.[state.playerId]);

  els.undoVoterActions.classList.toggle('hidden', !isEligibleVoter || alreadyApproved);
  els.undoRequesterActions.classList.toggle('hidden', !isRequester);
}

function renderFinalResults(lobby) {
  const isCreator = lobby.creatorId === state.playerId;
  els.resultsSubtitle.textContent = `${lobby.title} (${lobby.pairs.length} gift pairs)`;
  els.playAgainBtn.classList.toggle('hidden', !isCreator);

  const pairWhereIReceive = lobby.pairs.find((p) => p.receiverId === state.playerId);
  const pairWhereIGive = lobby.pairs.find((p) => p.giverId === state.playerId);

  if (pairWhereIReceive || pairWhereIGive) {
    els.myGiftSummary.classList.remove('hidden');
    els.myGiverName.textContent = pairWhereIReceive ? pairWhereIReceive.giverName : '—';
    els.myReceiverName.textContent = pairWhereIGive ? pairWhereIGive.receiverName : '—';
  } else {
    els.myGiftSummary.classList.add('hidden');
  }

  els.finalPairsList.innerHTML = lobby.pairs
    .map(
      (pair) => `
      <li class="final-pair-row">
        <div class="final-pair-num">${pair.round}</div>
        <div class="final-pair-body">
          <div class="final-pair-main">
            <strong>${escapeHtml(pair.giverName)}</strong> gives Christmas gift to <strong>${escapeHtml(pair.receiverName)}</strong>
          </div>
          <div class="final-pair-note">
            ${
              pair.autoAssigned
                ? `${escapeHtml(pair.receiverName)} got the last remaining gift`
                : `${escapeHtml(pair.receiverName)} spun ${escapeHtml(pair.giverName)}`
            }
          </div>
        </div>
      </li>
    `
    )
    .join('');
}
