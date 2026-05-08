/**
 * Matchmaking Queue
 *
 * For public matchmaking, players always race against bots.
 * Bot count scales with player level:
 *   - Level 1-2: 1 bot  (2 total)
 *   - Level 3-4: 2 bots (3 total)
 *   - Level 5+:  4 bots (5 total)
 *
 * Private rooms are handled separately by RoomManager and allow
 * real player-vs-player matches.
 */
const config = require('../config');
const BotPlayer = require('./BotPlayer');

class MatchmakingQueue {
  /**
   * @param {import('./RoomManager')} roomManager
   */
  constructor(roomManager) {
    this.roomManager = roomManager;

    /**
     * Queue entries: [{ socket, userId, username, enqueuedAt, botTimer }]
     */
    this.queue = [];

    /** Active bots: roomId -> BotPlayer */
    this.activeBots = new Map();

    /** Interval handle for periodic matching attempts */
    this._matchInterval = null;
  }

  /**
   * Start the matchmaking loop.
   */
  start() {
    // Periodic cleanup of disconnected sockets
    this._matchInterval = setInterval(() => this._cleanupQueue(), 5000);
  }

  stop() {
    clearInterval(this._matchInterval);
    // Clean up all bot timers
    for (const entry of this.queue) {
      if (entry.botTimer) clearTimeout(entry.botTimer);
    }
    // Destroy all active bots
    for (const bot of this.activeBots.values()) {
      bot.destroy();
    }
  }

  /**
   * Add a player to the matchmaking queue.
   * Public matchmaking always spawns bots after a short delay.
   * @param {number} level - Player's level (affects bot count)
   */
  enqueue(socket, userId, username, level = 1) {
    // Don't double-enqueue
    if (this.queue.some((e) => e.userId === userId)) {
      return { ok: false, error: 'Already in queue' };
    }

    const entry = { socket, userId, username, level, enqueuedAt: Date.now(), botTimer: null };

    socket.emit('matchmaking:queued', {
      position: 1,
      estimatedWait: 'Finding opponents...',
    });

    // Always spawn bots for public matchmaking (short delay for UX feel)
    entry.botTimer = setTimeout(() => {
      this._spawnBotForPlayer(entry);
    }, 2000); // 2 second delay to feel like it's searching

    this.queue.push(entry);

    return { ok: true };
  }

  /**
   * Remove a player from the queue.
   */
  dequeue(socketId) {
    const entry = this.queue.find((e) => e.socket.id === socketId);
    if (entry && entry.botTimer) {
      clearTimeout(entry.botTimer);
    }
    this.queue = this.queue.filter((e) => e.socket.id !== socketId);
  }

  /**
   * Cleanup disconnected sockets from the queue.
   * (Real player matching removed — public games always use bots)
   */
  _cleanupQueue() {
    this.queue = this.queue.filter((e) => {
      if (!e.socket.connected) {
        if (e.botTimer) clearTimeout(e.botTimer);
        return false;
      }
      return true;
    });
  }

  /**
   * Determine bot count based on player level.
   *   Level 1-2: 1 bot  (2 total players)
   *   Level 3-4: 2 bots (3 total players)
   *   Level 5+:  4 bots (5 total players)
   */
  _getBotCount(level) {
    if (level >= 5) return 4;
    if (level >= 3) return 2;
    return 1;
  }

  /**
   * Spawn bot opponents for a player in public matchmaking.
   */
  async _spawnBotForPlayer(entry) {
    // Check if player is still in queue
    const idx = this.queue.indexOf(entry);
    if (idx === -1 || !entry.socket.connected) return;

    // Remove from queue
    this.queue.splice(idx, 1);

    // Create a room with a sentence from the API
    const room = await this.roomManager.createRoom();

    // Join the real player first
    const result = this.roomManager.joinRoom(
      room.id,
      entry.socket,
      entry.userId,
      entry.username
    );

    entry.socket.emit('matchmaking:matched', {
      roomId: room.id,
      raceSnapshot: result.raceSnapshot,
    });

    // Determine bot count based on player level
    const botCount = this._getBotCount(entry.level || 1);

    // Create and join bots
    const bots = [];
    for (let i = 0; i < botCount; i++) {
      const bot = new BotPlayer(this.roomManager, room.id);
      bot.join();
      bots.push(bot);
    }
    this.activeBots.set(room.id, bots);

    // Listen for race events to control the bots
    room.race.on('raceStarted', () => {
      for (const bot of bots) {
        bot.startTyping();
      }
    });

    room.race.on('raceFinished', () => {
      for (const bot of bots) {
        bot.destroy();
      }
      this.activeBots.delete(room.id);
    });

    // Trigger the lobby countdown since we have enough players
    if (
      room.race.players.size >= config.game.minPlayers &&
      room.race.state === 'WAITING' &&
      !room.lobbyTimer
    ) {
      this.roomManager._startLobbyCountdown(room);
    }
  }

  getQueueStatus() {
    return {
      queueLength: this.queue.length,
      minPlayers: config.game.minPlayers,
    };
  }
}

module.exports = MatchmakingQueue;
