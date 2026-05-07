/**
 * Bot Player
 *
 * Simulates a human-like opponent that types words at a realistic
 * speed with slight variance. Spawned by the matchmaking queue
 * when no real opponent is found within the configured delay.
 *
 * The bot:
 * - Joins a room as a fake player with a generated name
 * - Types each word at a WPM within the configured range
 * - Adds small random delays to feel human
 * - Occasionally makes a typo then corrects itself
 */
const { v4: uuidv4 } = require('uuid');
const config = require('../config');

/** Pool of bot display names */
const BOT_NAMES = [
  'SpeedTyper', 'KeyboardKing', 'FlashFingers', 'SwiftKeys',
  'TypeStorm', 'NitroTyper', 'QuickHands', 'TurboKeys',
  'BlitzType', 'RapidRacer', 'AceTyper', 'ProKeys',
  'VelocityType', 'PixelFingers', 'ByteRacer', 'KeyMaster',
];

class BotPlayer {
  /**
   * @param {import('./RoomManager')} roomManager
   * @param {string} roomId
   */
  constructor(roomManager, roomId) {
    this.roomManager = roomManager;
    this.roomId = roomId;
    this.userId = `bot_${uuidv4().slice(0, 8)}`;
    this.username = BOT_NAMES[Math.floor(Math.random() * BOT_NAMES.length)];
    this.isBot = true;

    // Typing speed: random WPM within range
    this.targetWpm = config.game.botMinWpm +
      Math.random() * (config.game.botMaxWpm - config.game.botMinWpm);

    /** Chance of making a typo per word (0-1) */
    this.typoChance = 0.08;

    /** Timer handles for word submissions */
    this._timers = [];
    this._destroyed = false;

    /** Fake socket that satisfies RoomManager's socket API */
    this.fakeSocket = this._createFakeSocket();
  }

  /**
   * Create a minimal fake socket object that satisfies
   * RoomManager.joinRoom() requirements without a real connection.
   */
  _createFakeSocket() {
    const self = this;
    return {
      id: `bot_socket_${self.userId}`,
      connected: true,
      join(_room) { /* no-op */ },
      leave(_room) { /* no-op */ },
      emit(_event, _data) { /* bot ignores socket events */ },
    };
  }

  /**
   * Join the room and register as a player.
   */
  join() {
    const room = this.roomManager.rooms.get(this.roomId);
    if (!room) return false;

    const result = room.race.addPlayer(this.userId, this.username);
    if (!result.ok) return false;

    // Track in room manager's socket map so submitWord works
    room.sockets.set(this.fakeSocket.id, {
      userId: this.userId,
      username: this.username,
    });
    this.roomManager.socketRoom.set(this.fakeSocket.id, this.roomId);

    return true;
  }

  /**
   * Start the bot's auto-typing loop.
   * Called when the race transitions to RACING state.
   */
  startTyping() {
    if (this._destroyed) return;

    const room = this.roomManager.rooms.get(this.roomId);
    if (!room) return;

    const race = room.race;
    const words = race.words;

    // Calculate delay per word from target WPM
    // WPM = words / minutes, so ms per word = 60000 / WPM
    const baseMsPerWord = 60000 / this.targetWpm;

    let delay = 0;

    for (let i = 0; i < words.length; i++) {
      // Add human-like variance: ±30% jitter
      const jitter = 0.7 + Math.random() * 0.6;
      const wordDelay = baseMsPerWord * jitter;

      // Longer words take slightly longer
      const lengthFactor = 1 + (words[i].length - 4) * 0.04;
      delay += wordDelay * Math.max(lengthFactor, 0.7);

      // Occasionally add a "thinking pause"
      if (Math.random() < 0.12) {
        delay += 400 + Math.random() * 800;
      }

      const wordIndex = i;
      const timer = setTimeout(() => {
        if (this._destroyed) return;

        const currentRoom = this.roomManager.rooms.get(this.roomId);
        if (!currentRoom || currentRoom.race.state !== 'RACING') return;

        // Occasionally make a typo then re-submit correct word
        if (Math.random() < this.typoChance && words[wordIndex].length > 2) {
          // Submit wrong word first
          currentRoom.race.submitWord(this.userId, words[wordIndex] + 'x');

          // Then correct it after a short delay
          const correctionTimer = setTimeout(() => {
            if (this._destroyed) return;
            const rm = this.roomManager.rooms.get(this.roomId);
            if (!rm || rm.race.state !== 'RACING') return;
            rm.race.submitWord(this.userId, words[wordIndex]);
          }, 200 + Math.random() * 400);

          this._timers.push(correctionTimer);
        } else {
          // Submit correct word
          currentRoom.race.submitWord(this.userId, words[wordIndex]);
        }
      }, delay);

      this._timers.push(timer);
    }
  }

  /**
   * Clean up all timers and remove from room.
   */
  destroy() {
    this._destroyed = true;
    for (const t of this._timers) {
      clearTimeout(t);
    }
    this._timers = [];

    // Clean up socket mappings
    const room = this.roomManager.rooms.get(this.roomId);
    if (room) {
      room.sockets.delete(this.fakeSocket.id);
    }
    this.roomManager.socketRoom.delete(this.fakeSocket.id);
    this.fakeSocket.connected = false;
  }
}

module.exports = BotPlayer;
