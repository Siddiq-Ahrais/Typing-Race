/**
 * Race State Machine
 *
 * Manages the lifecycle of a single race through these states:
 *
 *   WAITING  →  COUNTDOWN  →  RACING  →  FINISHED
 *
 * Each state transition emits events that the room manager / socket layer
 * can listen to and broadcast to connected players.
 */
const { v4: uuidv4 } = require('uuid');
const store = require('../store/MemoryStore');
const config = require('../config');

/** Possible race states */
const RaceState = Object.freeze({
  WAITING: 'WAITING',
  COUNTDOWN: 'COUNTDOWN',
  RACING: 'RACING',
  FINISHED: 'FINISHED',
});

class RaceStateMachine {
  /**
   * @param {string} roomId
   * @param {Object} sentence  – { id, text, wordCount, difficulty }
   */
  constructor(roomId, sentence) {
    this.id = uuidv4();
    this.roomId = roomId;
    this.state = RaceState.WAITING;
    this.sentence = sentence;
    this.words = sentence.text.split(' ');
    this.totalWords = this.words.length;

    /** @type {Map<string, PlayerProgress>} */
    this.players = new Map();

    this.createdAt = Date.now();
    this.countdownStartedAt = null;
    this.raceStartedAt = null;
    this.finishedAt = null;

    /** Ordered list of finishers */
    this.finishOrder = [];

    /** Timer handles */
    this._countdownTimer = null;
    this._raceDurationTimer = null;

    /** Event listeners: { eventName: [callback, ...] } */
    this._listeners = {};
  }

  // ── Event emitter (minimal) ────────────────────────────

  on(event, fn) {
    if (!this._listeners[event]) this._listeners[event] = [];
    this._listeners[event].push(fn);
  }

  _emit(event, data) {
    (this._listeners[event] || []).forEach((fn) => fn(data));
  }

  // ── Player management ──────────────────────────────────

  addPlayer(userId, username) {
    if (this.state !== RaceState.WAITING) {
      return { ok: false, error: 'Race already started' };
    }
    if (this.players.size >= config.game.maxPlayers) {
      return { ok: false, error: 'Room is full' };
    }

    const progress = {
      userId,
      username,
      currentWordIndex: 0,
      correctWords: 0,
      wrongWords: 0,
      progress: 0,         // 0-1 fraction
      wpm: 0,
      accuracy: 100,
      finished: false,
      finishTime: null,
      position: null,
    };

    this.players.set(userId, progress);
    this._emit('playerJoined', { userId, username, playerCount: this.players.size });

    return { ok: true };
  }

  removePlayer(userId) {
    this.players.delete(userId);
    this._emit('playerLeft', { userId, playerCount: this.players.size });

    // During an active race, handle post-removal logic
    if (this.state === RaceState.RACING) {
      // Broadcast progress so clients refresh track list (removes ghost tracks)
      this._emit('progressUpdate', this.getProgressSnapshot());

      if (this.players.size === 0) {
        this._finishRace('all_players_left');
      } else {
        // Check if all REMAINING players have already finished
        const allFinished = [...this.players.values()].every((p) => p.finished);
        if (allFinished) {
          this._finishRace('all_finished');
        }
      }
    }
  }

  // ── State transitions ──────────────────────────────────

  /**
   * Transition: WAITING → COUNTDOWN
   * Called when enough players are in the room.
   */
  startCountdown() {
    if (this.state !== RaceState.WAITING) return;
    if (this.players.size < config.game.minPlayers) {
      return { ok: false, error: `Need at least ${config.game.minPlayers} players` };
    }

    this.state = RaceState.COUNTDOWN;
    this.countdownStartedAt = Date.now();

    let remaining = config.game.raceCountdown;

    this._emit('countdown', { remaining });

    this._countdownTimer = setInterval(() => {
      remaining -= 1;

      if (remaining <= 0) {
        clearInterval(this._countdownTimer);
        this._startRacing();
      } else {
        this._emit('countdown', { remaining });
      }
    }, 1000);

    return { ok: true };
  }

  /**
   * Transition: COUNTDOWN → RACING
   */
  _startRacing() {
    this.state = RaceState.RACING;
    this.raceStartedAt = Date.now();

    this._emit('raceStarted', {
      raceId: this.id,
      sentence: this.sentence,
      words: this.words,
      startedAt: this.raceStartedAt,
    });

    // Auto-end after maxRaceDuration
    this._raceDurationTimer = setTimeout(() => {
      if (this.state === RaceState.RACING) {
        this._finishRace('timeout');
      }
    }, config.game.maxRaceDuration * 1000);
  }

  // ── Word submission ────────────────────────────────────

  /**
   * Player submits a word. Validates against expected word.
   * @param {string} userId
   * @param {string} typedWord
   * @returns {{ ok: boolean, correct?: boolean, progress?: Object }}
   */
  submitWord(userId, typedWord) {
    if (this.state !== RaceState.RACING) {
      return { ok: false, error: 'Race is not active' };
    }

    const player = this.players.get(userId);
    if (!player) return { ok: false, error: 'Player not in race' };
    if (player.finished) return { ok: false, error: 'Already finished' };

    const expectedWord = this.words[player.currentWordIndex];
    const correct = typedWord === expectedWord;

    if (correct) {
      player.correctWords += 1;
      player.currentWordIndex += 1;
      player.progress = player.currentWordIndex / this.totalWords;
    } else {
      player.wrongWords += 1;
    }

    // Recalculate stats
    const elapsedMin = (Date.now() - this.raceStartedAt) / 60000;
    // WPM = correct words / elapsed minutes  (standard metric)
    player.wpm = elapsedMin > 0 ? Math.round(player.correctWords / elapsedMin) : 0;
    const totalAttempts = player.correctWords + player.wrongWords;
    player.accuracy = totalAttempts > 0
      ? Math.round((player.correctWords / totalAttempts) * 100)
      : 100;

    // Check if player finished
    if (player.currentWordIndex >= this.totalWords) {
      player.finished = true;
      player.finishTime = Date.now();
      player.position = this.finishOrder.length + 1;
      this.finishOrder.push({
        userId: player.userId,
        username: player.username,
        position: player.position,
        wpm: player.wpm,
        accuracy: player.accuracy,
        duration: player.finishTime - this.raceStartedAt,
      });

      this._emit('playerFinished', {
        userId: player.userId,
        username: player.username,
        position: player.position,
        wpm: player.wpm,
        accuracy: player.accuracy,
      });

      // Save score
      store.addScore({
        id: uuidv4(),
        userId: player.userId,
        username: player.username,
        raceId: this.id,
        sentenceId: this.sentence.id,
        wpm: player.wpm,
        accuracy: player.accuracy,
        position: player.position,
        duration: player.finishTime - this.raceStartedAt,
        timestamp: player.finishTime,
      });

      // Update user stats (gamesPlayed, gamesWon, xp, level)
      // Silently skips bots since they don't exist in the user store
      store.updateUserStats(player.userId, {
        position: player.position,
        wpm: player.wpm,
        accuracy: player.accuracy,
      });

      // Check if all players finished
      const allFinished = [...this.players.values()].every((p) => p.finished);
      if (allFinished) {
        this._finishRace('all_finished');
      }
    }

    this._emit('progressUpdate', this.getProgressSnapshot());

    return {
      ok: true,
      correct,
      expectedWord,
      progress: {
        currentWordIndex: player.currentWordIndex,
        progress: player.progress,
        wpm: player.wpm,
        accuracy: player.accuracy,
        finished: player.finished,
      },
    };
  }

  // ── Race finish ────────────────────────────────────────

  /**
   * Transition: RACING → FINISHED
   */
  _finishRace(reason) {
    if (this.state === RaceState.FINISHED) return;

    this.state = RaceState.FINISHED;
    this.finishedAt = Date.now();

    clearInterval(this._countdownTimer);
    clearTimeout(this._raceDurationTimer);

    // Mark unfinished players
    for (const player of this.players.values()) {
      if (!player.finished) {
        player.finished = true;
        player.finishTime = this.finishedAt;
        player.position = this.finishOrder.length + 1;
        this.finishOrder.push({
          userId: player.userId,
          username: player.username,
          position: player.position,
          wpm: player.wpm,
          accuracy: player.accuracy,
          duration: player.finishTime - (this.raceStartedAt || this.createdAt),
          didNotFinish: true,
        });
      }
    }

    this._emit('raceFinished', {
      raceId: this.id,
      reason,
      results: this.finishOrder,
      duration: this.finishedAt - (this.raceStartedAt || this.createdAt),
    });
  }

  // ── Snapshots ──────────────────────────────────────────

  getProgressSnapshot() {
    const players = [];
    for (const p of this.players.values()) {
      players.push({
        userId: p.userId,
        username: p.username,
        progress: p.progress,
        wpm: p.wpm,
        accuracy: p.accuracy,
        currentWordIndex: p.currentWordIndex,
        finished: p.finished,
        position: p.position,
      });
    }
    return {
      raceId: this.id,
      state: this.state,
      sentence: this.sentence,
      totalWords: this.totalWords,
      players,
    };
  }

  destroy() {
    clearInterval(this._countdownTimer);
    clearTimeout(this._raceDurationTimer);
    this._listeners = {};
  }
}

module.exports = { RaceStateMachine, RaceState };
