/**
 * Typing Race – Frontend Application
 *
 * Single-file client that manages:
 * - Authentication (login / register / guest)
 * - Socket.IO connection & events
 * - Matchmaking queue
 * - Race gameplay (word-by-word typing)
 * - Results & leaderboard display
 */

const App = (() => {
  // ═══════════════════════════════════════════════════════
  // State
  // ═══════════════════════════════════════════════════════

  let socket = null;
  let token = localStorage.getItem('typing_race_token');
  let user = JSON.parse(localStorage.getItem('typing_race_user') || 'null');
  let currentScreen = 'auth';

  // Race state
  let raceState = null;   // snapshot from server
  let raceWords = [];
  let currentWordIndex = 0;
  let raceStartTime = null;
  let raceTimerInterval = null;
  let localWpm = 0;
  let localAccuracy = 100;
  let localCorrect = 0;
  let localWrong = 0;
  let isPrivateRace = false;

  // ═══════════════════════════════════════════════════════
  // Initialization
  // ═══════════════════════════════════════════════════════

  function init() {
    // If we have a saved token, try auto-login
    if (token && user) {
      connectSocket();
      showScreen('lobby');
      updateHeaderUser();
      loadUserStats();
    }
  }

  // ═══════════════════════════════════════════════════════
  // Screen Management
  // ═══════════════════════════════════════════════════════

  function showScreen(name) {
    // Hide all screens
    document.querySelectorAll('.screen').forEach((s) => s.classList.remove('active'));
    
    // Show target screen
    const el = document.getElementById(`screen-${name}`);
    if (el) {
      el.classList.add('active');
    }
    currentScreen = name;

    // Update header nav active states
    updateNavActive(name);

    // Screen-specific setup
    if (name === 'lobby') {
      refreshRooms();
      updateLobbyUI();
    } else if (name === 'leaderboard') {
      loadLeaderboard();
    }
  }

  function goHome() {
    if (user) {
      showScreen('lobby');
    } else {
      showScreen('auth');
    }
  }

  function updateNavActive(screen) {
    const userBtn = document.getElementById('header-user');
    const rankBtn = document.getElementById('btn-leaderboard');
    if (userBtn) userBtn.classList.toggle('active', screen === 'lobby');
    if (rankBtn) rankBtn.classList.toggle('active', screen === 'leaderboard');
  }

  // ═══════════════════════════════════════════════════════
  // Authentication
  // ═══════════════════════════════════════════════════════

  function switchAuthTab(tab) {
    document.getElementById('tab-login').classList.toggle('active', tab === 'login');
    document.getElementById('tab-register').classList.toggle('active', tab === 'register');
    document.getElementById('form-login').classList.toggle('hidden', tab !== 'login');
    document.getElementById('form-register').classList.toggle('hidden', tab !== 'register');
    hideAuthError();
  }

  async function handleLogin(e) {
    e.preventDefault();
    const username = document.getElementById('login-username').value.trim();
    const password = document.getElementById('login-password').value;

    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Login failed');

      saveAuth(data.token, data.user);
      connectSocket();
      showScreen('lobby');
      toast('Logged in successfully!', 'success');
    } catch (err) {
      showAuthError(err.message);
    }
  }

  async function handleRegister(e) {
    e.preventDefault();
    const username = document.getElementById('reg-username').value.trim();
    const password = document.getElementById('reg-password').value;

    try {
      const res = await fetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Registration failed');

      saveAuth(data.token, data.user);
      connectSocket();
      showScreen('lobby');
      toast('Account created! Welcome!', 'success');
    } catch (err) {
      showAuthError(err.message);
    }
  }

  function playAsGuest() {
    user = { id: null, username: 'Guest', isGuest: true };
    token = null;
    localStorage.removeItem('typing_race_token');
    localStorage.setItem('typing_race_user', JSON.stringify(user));
    connectSocket();
    showScreen('lobby');
    updateHeaderUser();
    toast('Playing as Guest', 'info');
  }

  function logout() {
    if (socket) socket.disconnect();
    socket = null;
    token = null;
    user = null;
    localStorage.removeItem('typing_race_token');
    localStorage.removeItem('typing_race_user');
    showScreen('auth');
    updateHeaderUser();
    resetRaceState();
  }

  function saveAuth(newToken, newUser) {
    token = newToken;
    user = newUser;
    localStorage.setItem('typing_race_token', newToken);
    localStorage.setItem('typing_race_user', JSON.stringify(newUser));
    updateHeaderUser();
  }

  function updateHeaderUser() {
    const el = document.getElementById('header-user');
    const logoutBtn = document.getElementById('btn-logout');

    if (user) {
      el.textContent = `▸ ${user.username}`;
      el.classList.remove('hidden');
      logoutBtn.classList.remove('hidden');
    } else {
      el.classList.add('hidden');
      logoutBtn.classList.add('hidden');
    }
  }

  function showAuthError(msg) {
    const el = document.getElementById('auth-error');
    el.textContent = msg;
    el.classList.remove('hidden');
  }

  function hideAuthError() {
    document.getElementById('auth-error').classList.add('hidden');
  }

  async function loadUserStats() {
    if (!token) return;
    try {
      const res = await fetch('/api/auth/me', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const data = await res.json();
        user = { ...user, ...data };
        localStorage.setItem('typing_race_user', JSON.stringify(user));
        updateLobbyUI();
      }
    } catch (_) { /* ignore */ }
  }

  // ═══════════════════════════════════════════════════════
  // Socket.IO Connection
  // ═══════════════════════════════════════════════════════

  function connectSocket() {
    if (socket && socket.connected) return;

    const opts = {};
    if (token) {
      opts.auth = { token };
    }

    socket = io(window.location.origin, opts);

    // ── Connection events
    socket.on('connect', () => {
      console.log('⚡ Connected:', socket.id);
    });

    socket.on('connect_error', (err) => {
      console.error('Connection error:', err.message);
      toast('Connection failed: ' + err.message, 'error');
    });

    socket.on('disconnect', (reason) => {
      console.log('💤 Disconnected:', reason);
      if (reason !== 'io client disconnect') {
        toast('Disconnected from server', 'error');
      }
    });

    // ── Matchmaking events
    socket.on('matchmaking:queued', (data) => {
      showMatchmakingStatus(data.estimatedWait);
    });

    socket.on('matchmaking:matched', (data) => {
      hideMatchmakingStatus();
      toast('Match found!', 'success');
      enterRace(data.roomId, data.raceSnapshot);
    });

    socket.on('matchmaking:error', (data) => {
      toast(data.error, 'error');
      hideMatchmakingStatus();
    });

    // ── Room events
    socket.on('room:joined', (data) => {
      enterRace(data.roomId, data.raceSnapshot);
    });

    socket.on('room:error', (data) => {
      toast(data.error, 'error');
    });

    // ── Lobby countdown (waiting for more players in room)
    socket.on('lobby:countdown', (data) => {
      updateRaceBadge('WAITING', `Starting in ${data.remaining}s...`);
    });

    socket.on('lobby:countdownCancelled', () => {
      updateRaceBadge('WAITING', 'Waiting for players...');
    });

    // ── Player join/leave
    socket.on('player:joined', (data) => {
      toast(`${data.username} joined (${data.playerCount} players)`, 'info');
      // Update private room player list directly
      if (privateRoomId) {
        privateRoomPlayers.push({ userId: data.userId, username: data.username });
        updatePrivateRoomPlayers(privateRoomPlayers);
      }
    });

    socket.on('player:left', (data) => {
      toast(`A player left (${data.playerCount} remaining)`, 'info');
      if (privateRoomId) {
        privateRoomPlayers = privateRoomPlayers.filter(p => p.userId !== data.userId);
        updatePrivateRoomPlayers(privateRoomPlayers);
      }
    });

    // ── Private room events
    socket.on('room:privateCreated', (data) => {
      privateRoomId = data.roomId;
      privateRoomCode = data.code;
      showPrivateRoomUI(true, data.code, data.raceSnapshot?.players);
      toast(`Room created! Code: ${data.code}`, 'info');
    });

    socket.on('room:privateJoined', (data) => {
      privateRoomId = data.roomId;
      privateRoomCode = data.code;
      showPrivateRoomUI(true, data.code, data.raceSnapshot?.players);
      toast(`Joined room ${data.code}!`, 'info');
    });

    // ── Rematch (private rooms)
    socket.on('room:rematchReady', (data) => {
      privateRoomId = data.roomId;
      privateRoomCode = data.code;
      showScreen('lobby');
      updateLobbyUI();
      showPrivateRoomUI(true, data.code, data.raceSnapshot?.players);
      toast('Rematch ready! New words, same room.', 'success');
    });

    // ── Private room race start (transition all clients to race screen)
    socket.on('race:entering', (data) => {
      enterRace(data.roomId, data.raceSnapshot);
    });

    // ── Race countdown (3-2-1-GO)
    socket.on('race:countdown', (data) => {
      showCountdownOverlay(data.remaining);
    });

    // ── Race started
    socket.on('race:started', (data) => {
      hideCountdownOverlay();
      startRace(data);
    });

    // ── Progress updates (from all players)
    socket.on('race:progress', (data) => {
      updateTracks(data);
    });

    // ── Word result (your own submission result)
    socket.on('race:wordResult', (data) => {
      handleWordResult(data);
    });

    // ── Player finished
    socket.on('race:playerFinished', (data) => {
      toast(`${data.username} finished #${data.position}! (${data.wpm} WPM)`, 'info');
    });

    // ── Race finished
    socket.on('race:finished', (data) => {
      endRace(data);
    });

    // ── Race error
    socket.on('race:error', (data) => {
      toast(data.error, 'error');
    });

    // ── Room list response
    socket.on('rooms:list', (data) => {
      renderRoomList(data.rooms);
    });
  }

  // ═══════════════════════════════════════════════════════
  // Lobby
  // ═══════════════════════════════════════════════════════

  function updateLobbyUI() {
    if (!user) return;
    document.getElementById('lobby-username').textContent = user.username;

    const bestWpm = user.bestWpm || 0;
    const statsEl = document.getElementById('player-stats');
    statsEl.innerHTML = `
      <div class="stat-card">
        <span class="stat-value">${user.level || 1}</span>
        <span class="stat-label">Level</span>
      </div>
      <div class="stat-card">
        <span class="stat-value">${user.xp || 0}</span>
        <span class="stat-label">XP</span>
      </div>
      <div class="stat-card">
        <span class="stat-value">${bestWpm}</span>
        <span class="stat-label">Best WPM</span>
      </div>
      <div class="stat-card">
        <span class="stat-value">${user.gamesPlayed || 0}</span>
        <span class="stat-label">Games</span>
      </div>
      <div class="stat-card">
        <span class="stat-value">${user.gamesWon || 0}</span>
        <span class="stat-label">Wins</span>
      </div>
    `;
  }

  function findMatch() {
    if (!socket || !socket.connected) {
      connectSocket();
    }
    // Always go to lobby so the matchmaking UI is visible
    showScreen('lobby');
    socket.emit('matchmaking:join');
    showMatchmakingStatus('Scanning for opponents...');
    toast('Searching for a match...', 'info');
  }

  function cancelMatch() {
    if (socket) socket.emit('matchmaking:leave');
    hideMatchmakingStatus();
  }

  function showMatchmakingStatus(text) {
    document.getElementById('matchmaking-status').classList.remove('hidden');
    document.getElementById('matchmaking-text').textContent = text;
    document.getElementById('btn-find-match').classList.add('hidden');
    document.getElementById('btn-cancel-match').classList.remove('hidden');
  }

  function hideMatchmakingStatus() {
    document.getElementById('matchmaking-status').classList.add('hidden');
    document.getElementById('btn-find-match').classList.remove('hidden');
    document.getElementById('btn-cancel-match').classList.add('hidden');
  }

  function refreshRooms() {
    if (socket && socket.connected) {
      socket.emit('rooms:list');
    }
  }

  function renderRoomList(rooms) {
    const el = document.getElementById('room-list');

    if (!rooms || rooms.length === 0) {
      el.innerHTML = '<p class="empty-state">No open rooms. Start a match!</p>';
      return;
    }

    el.innerHTML = rooms.map((room) => `
      <div class="room-card" onclick="App.joinRoom('${room.roomId}')">
        <div class="room-info">
          <span class="room-id">${room.roomId}</span>
          <div class="room-meta">
            <span class="badge badge-${room.state.toLowerCase()}">${room.state}</span>
            <span class="badge badge-${room.sentence.difficulty}">${room.sentence.difficulty}</span>
          </div>
        </div>
        <div>
          <span style="font-size:0.8rem; color:var(--text2)">
            ${room.playerCount}/${room.maxPlayers} players
          </span>
        </div>
      </div>
    `).join('');
  }

  function joinRoom(roomId) {
    if (!socket || !socket.connected) connectSocket();
    socket.emit('room:join', { roomId });
  }

  // ═══════════════════════════════════════════════════════
  // Private Rooms
  // ═══════════════════════════════════════════════════════

  let privateRoomId = null;
  let privateRoomCode = null;
  let privateRoomPlayers = [];

  function createPrivateRoom() {
    if (!socket || !socket.connected) connectSocket();
    socket.emit('room:createPrivate');
    toast('Creating private room...', 'info');
  }

  function joinPrivateRoom() {
    const codeInput = document.getElementById('join-room-code');
    if (!codeInput) {
      toast('Code input not found', 'error');
      return;
    }
    const code = codeInput.value.trim().toUpperCase();
    if (!code || code.length !== 5) {
      toast('Enter a 5-character room code', 'error');
      codeInput.focus();
      return;
    }
    if (!socket || !socket.connected) connectSocket();
    socket.emit('room:joinByCode', { code });
    toast('Joining room...', 'info');
  }

  function startPrivateRoom() {
    if (!socket || !socket.connected) return;
    socket.emit('room:forceStart');
  }

  function requestRematch() {
    if (!socket || !socket.connected) return;
    socket.emit('room:requestRematch');
    toast('Setting up rematch...', 'info');
  }

  function leavePrivateRoom() {
    if (!socket || !socket.connected) return;
    socket.emit('room:leave');
    privateRoomId = null;
    privateRoomCode = null;
    showPrivateRoomUI(false);
    toast('Left the room', 'info');
  }

  function showPrivateRoomUI(show, code, players) {
    const actions = document.querySelector('.private-room-actions');
    const info = document.getElementById('private-room-info');

    if (show) {
      actions.classList.add('hidden');
      info.classList.remove('hidden');
      document.getElementById('private-room-code').textContent = code || '-----';
      privateRoomPlayers = players || [];
      updatePrivateRoomPlayers(privateRoomPlayers);
    } else {
      actions.classList.remove('hidden');
      info.classList.add('hidden');
      privateRoomPlayers = [];
    }
  }

  function updatePrivateRoomPlayers(players) {
    const el = document.getElementById('private-room-players');
    if (!players || players.length === 0) {
      el.innerHTML = '<p class="empty-state" style="padding:8px">Waiting for players...</p>';
      return;
    }
    el.innerHTML = players.map((p) =>
      `<div class="private-room-player ${p.userId === user?.id ? 'host' : ''}">${p.username}</div>`
    ).join('');
  }

  // Player list is now maintained locally via player:joined / player:left events

  // ═══════════════════════════════════════════════════════
  // Race — Setup & Lifecycle
  // ═══════════════════════════════════════════════════════

  function enterRace(roomId, snapshot) {
    // Track if this is a private room race (before resetting)
    isPrivateRace = !!privateRoomId;

    // Reset private room UI state
    privateRoomId = null;
    privateRoomCode = null;
    showPrivateRoomUI(false);

    raceState = snapshot;
    raceWords = snapshot.sentence.text.split(' ');
    currentWordIndex = 0;
    localWpm = 0;
    localAccuracy = 100;
    localCorrect = 0;
    localWrong = 0;
    raceStartTime = null;

    showScreen('race');
    renderSentence();
    updateTracks(snapshot);
    updateRaceBadge(snapshot.state);

    const input = document.getElementById('race-input');
    input.value = '';
    input.disabled = true;

    if (snapshot.state === 'RACING') {
      startRace({ sentence: snapshot.sentence, words: raceWords, startedAt: Date.now() });
    }
  }

  function startRace(data) {
    raceStartTime = data.startedAt || Date.now();
    updateRaceBadge('RACING');

    const input = document.getElementById('race-input');
    input.disabled = false;
    input.focus();

    // Start timer
    clearInterval(raceTimerInterval);
    raceTimerInterval = setInterval(updateRaceTimer, 100);
  }

  function endRace(data) {
    clearInterval(raceTimerInterval);

    const input = document.getElementById('race-input');
    input.disabled = true;

    updateRaceBadge('FINISHED');

    // Refresh user stats from server (registered users)
    // or update locally (guests)
    refreshUserStats(data);

    // Show results after a brief delay
    setTimeout(() => {
      showResults(data);
    }, 1000);
  }

  function refreshUserStats(raceData) {
    if (token && !user?.isGuest) {
      // Registered user: fetch latest stats from server
      loadUserStats();
    } else if (user?.isGuest) {
      // Guest: update stats locally
      const userId = user.id || socket?.id;
      const myResult = raceData?.results?.find((r) =>
        r.userId === userId ||
        (r.username?.startsWith('Guest_') && r.userId?.includes(socket?.id))
      );

      user.gamesPlayed = (user.gamesPlayed || 0) + 1;
      if (myResult && myResult.position === 1 && !myResult.didNotFinish) {
        user.gamesWon = (user.gamesWon || 0) + 1;
      }
      const wpm = myResult?.wpm || 0;
      if (wpm > (user.bestWpm || 0)) {
        user.bestWpm = wpm;
      }
      user.xp = (user.xp || 0) + 10 + Math.round(wpm / 2) + (myResult?.position === 1 ? 20 : 0);
      user.level = Math.floor(user.xp / 100) + 1;

      localStorage.setItem('typing_race_user', JSON.stringify(user));
      updateLobbyUI();
    }
  }

  function resetRaceState() {
    clearInterval(raceTimerInterval);
    raceState = null;
    raceWords = [];
    currentWordIndex = 0;
    raceStartTime = null;
  }

  // ═══════════════════════════════════════════════════════
  // Race — Rendering
  // ═══════════════════════════════════════════════════════

  function renderSentence() {
    const el = document.getElementById('race-sentence');
    el.innerHTML = raceWords.map((word, i) => {
      let cls = 'word upcoming';
      if (i < currentWordIndex) cls = 'word completed';
      else if (i === currentWordIndex) cls = 'word current';
      return `<span class="${cls}" id="word-${i}">${word}</span>`;
    }).join(' ');
  }

  function updateSentenceHighlight() {
    raceWords.forEach((_, i) => {
      const el = document.getElementById(`word-${i}`);
      if (!el) return;
      el.className = 'word ' + (
        i < currentWordIndex ? 'completed' :
        i === currentWordIndex ? 'current' : 'upcoming'
      );
    });
  }

  function updateTracks(snapshot) {
    const el = document.getElementById('race-tracks');
    if (!snapshot || !snapshot.players) return;

    const userId = user?.id || socket?.id;

    el.innerHTML = snapshot.players.map((p) => {
      const isYou = p.userId === userId ||
        (user?.isGuest && p.username?.startsWith('Guest_') && p.userId?.includes(socket?.id));
      const pct = Math.round(p.progress * 100);
      const youCls = isYou ? ' is-you' : '';

      return `
        <div class="track">
          <span class="track-name${youCls}">${isYou ? '➤ YOU' : p.username}</span>
          <div class="track-bar">
            <div class="track-fill${youCls}" style="width: ${Math.max(pct, 5)}%">
              <span class="track-car">🏎️</span>
            </div>
          </div>
          <span class="track-wpm">${p.wpm} WPM</span>
        </div>
      `;
    }).join('');
  }

  function updateRaceBadge(state, extra) {
    const badge = document.getElementById('race-state-badge');
    badge.className = `hud-badge ${state.toLowerCase()}`;
    badge.textContent = extra || state;
  }

  function updateRaceTimer() {
    if (!raceStartTime) return;
    const elapsed = (Date.now() - raceStartTime) / 1000;
    const min = Math.floor(elapsed / 60);
    const sec = Math.floor(elapsed % 60).toString().padStart(2, '0');
    document.getElementById('race-timer').textContent = `${min}:${sec}`;
  }

  function updateLocalStats() {
    document.getElementById('race-wpm').textContent = localWpm;
    document.getElementById('race-accuracy').textContent = localAccuracy;
  }

  // ═══════════════════════════════════════════════════════
  // Race — Input Handling
  // ═══════════════════════════════════════════════════════

  function setupInputHandler() {
    const input = document.getElementById('race-input');

    input.addEventListener('keydown', (e) => {
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        const typed = input.value.trim();
        if (!typed) return;

        // Send to server
        socket.emit('race:submitWord', { word: typed });
        input.value = '';
      }
    });
  }

  function handleWordResult(data) {
    const input = document.getElementById('race-input');
    const feedback = document.getElementById('race-input-feedback');

    if (data.correct) {
      localCorrect++;
      currentWordIndex = data.progress.currentWordIndex;
      localWpm = data.progress.wpm;
      localAccuracy = data.progress.accuracy;

      // Visual feedback
      input.classList.add('correct-flash');
      feedback.textContent = '✓ Correct!';
      feedback.className = 'input-feedback correct';
      setTimeout(() => input.classList.remove('correct-flash'), 300);

      updateSentenceHighlight();

      // Auto-scroll sentence to keep current word visible
      const currentWordEl = document.getElementById(`word-${currentWordIndex}`);
      if (currentWordEl) {
        currentWordEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    } else {
      localWrong++;
      localAccuracy = data.progress.accuracy;

      // Shake feedback
      input.classList.add('wrong-flash');
      feedback.textContent = `✗ Expected: "${data.expectedWord}"`;
      feedback.className = 'input-feedback wrong';
      setTimeout(() => input.classList.remove('wrong-flash'), 300);

      // Shake the current word
      const wordEl = document.getElementById(`word-${currentWordIndex}`);
      if (wordEl) {
        wordEl.classList.add('wrong-flash');
        setTimeout(() => wordEl.classList.remove('wrong-flash'), 300);
      }
    }

    updateLocalStats();

    // Clear feedback after a bit
    setTimeout(() => {
      feedback.textContent = '';
      feedback.className = 'input-feedback';
    }, 2000);

    // If finished
    if (data.progress.finished) {
      input.disabled = true;
      input.placeholder = '🏁 Finished! Waiting for others...';
    }
  }

  // ═══════════════════════════════════════════════════════
  // Countdown Overlay
  // ═══════════════════════════════════════════════════════

  function showCountdownOverlay(number) {
    const overlay = document.getElementById('race-countdown-overlay');
    const numEl = document.getElementById('race-countdown-number');
    overlay.classList.remove('hidden');
    numEl.textContent = number === 0 ? 'GO!' : number;
    updateRaceBadge('COUNTDOWN', `Starting in ${number}...`);
  }

  function hideCountdownOverlay() {
    document.getElementById('race-countdown-overlay').classList.add('hidden');
  }

  // ═══════════════════════════════════════════════════════
  // Results
  // ═══════════════════════════════════════════════════════

  function showResults(data) {
    const userId = user?.id || socket?.id;

    // Determine title based on user position
    const myResult = data.results.find((r) =>
      r.userId === userId ||
      (user?.isGuest && r.username?.startsWith('Guest_') && r.userId?.includes(socket?.id))
    );

    const titleEl = document.getElementById('results-title');
    if (myResult && myResult.position === 1 && !myResult.didNotFinish) {
      titleEl.textContent = '🥇 You Won!';
    } else if (data.reason === 'timeout') {
      titleEl.textContent = '⏰ Time\'s Up!';
    } else {
      titleEl.textContent = '🏁 Race Finished!';
    }

    const listEl = document.getElementById('results-list');
    listEl.innerHTML = data.results.map((r) => {
      const isYou = r.userId === userId ||
        (user?.isGuest && r.username?.startsWith('Guest_') && r.userId?.includes(socket?.id));
      const posClass = r.position === 1 ? 'gold' :
                       r.position === 2 ? 'silver' :
                       r.position === 3 ? 'bronze' : 'other';
      const posLabel = r.position <= 3 ? ['🥇', '🥈', '🥉'][r.position - 1] : `#${r.position}`;

      const duration = r.duration ? `${(r.duration / 1000).toFixed(1)}s` : '—';

      return `
        <div class="result-card${isYou ? ' is-you' : ''}">
          <div class="result-position ${posClass}">${posLabel}</div>
          <div class="result-info">
            <div class="result-name">${r.username}${isYou ? ' (You)' : ''}</div>
            <div class="result-stats">
              <span>${r.wpm} WPM</span>
              <span>${r.accuracy}% ACC</span>
              <span>${duration}</span>
            </div>
            ${r.didNotFinish ? '<span class="result-dnf">Did not finish</span>' : ''}
          </div>
        </div>
      `;
    }).join('');

    // Show different buttons for private room vs public matches
    const actionsEl = document.querySelector('.results-actions');
    if (isPrivateRace) {
      actionsEl.innerHTML = `
        <button class="btn-race" onclick="App.requestRematch()">REMATCH ⚡</button>
        <button class="btn-outline" onclick="App.showScreen('lobby')">← BACK TO PIT</button>
      `;
    } else {
      actionsEl.innerHTML = `
        <button class="btn-race" onclick="App.findMatch()">RACE AGAIN ⚡</button>
        <button class="btn-outline" onclick="App.showScreen('lobby')">← BACK TO PIT</button>
      `;
    }

    showScreen('results');
  }

  // ═══════════════════════════════════════════════════════
  // Leaderboard
  // ═══════════════════════════════════════════════════════

  async function loadLeaderboard() {
    try {
      const res = await fetch('/api/scores/leaderboard?limit=20');
      const data = await res.json();
      renderLeaderboard(data.leaderboard);
    } catch (err) {
      toast('Failed to load leaderboard', 'error');
    }
  }

  function renderLeaderboard(entries) {
    const el = document.getElementById('leaderboard-list');

    if (!entries || entries.length === 0) {
      el.innerHTML = '<p class="empty-state">No scores yet. Be the first to race!</p>';
      return;
    }

    el.innerHTML = entries.map((e, i) => {
      const rank = i + 1;
      const posClass = rank === 1 ? 'gold' : rank === 2 ? 'silver' : rank === 3 ? 'bronze' : 'other';

      return `
        <div class="lb-row">
          <div class="lb-rank ${posClass}">${rank <= 3 ? ['🥇', '🥈', '🥉'][rank - 1] : rank}</div>
          <span class="lb-name">${e.username}</span>
          <span class="lb-wpm">${e.wpm} WPM</span>
          <span class="lb-acc">${e.accuracy}%</span>
        </div>
      `;
    }).join('');
  }

  // ═══════════════════════════════════════════════════════
  // Toast Notifications
  // ═══════════════════════════════════════════════════════

  function toast(message, type = 'info') {
    const container = document.getElementById('toast-container');
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = message;
    container.appendChild(el);

    setTimeout(() => {
      el.style.animation = 'toastOut 300ms var(--ease) forwards';
      setTimeout(() => el.remove(), 300);
    }, 3500);
  }

  // ═══════════════════════════════════════════════════════
  // Boot
  // ═══════════════════════════════════════════════════════

  document.addEventListener('DOMContentLoaded', () => {
    setupInputHandler();
    init();
  });

  // ═══════════════════════════════════════════════════════
  // Public API (exposed to HTML onclick handlers)
  // ═══════════════════════════════════════════════════════

  return {
    showScreen,
    goHome,
    switchAuthTab,
    handleLogin,
    handleRegister,
    playAsGuest,
    logout,
    findMatch,
    cancelMatch,
    refreshRooms,
    joinRoom,
    createPrivateRoom,
    joinPrivateRoom,
    startPrivateRoom,
    leavePrivateRoom,
    requestRematch,
  };
})();
