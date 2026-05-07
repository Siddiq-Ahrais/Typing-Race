/**
 * Matchmaking Queue
 *
 * A FIFO queue that pairs waiting players into rooms.
 * If no real opponent is found within `botSpawnDelay` seconds,
 * a bot player is spawned so the player never waits forever.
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
    // Try to match every second
    this._matchInterval = setInterval(() => this._tryMatch(), 1000);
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
   * @param {number} level - Player's level (affects match size)
   */
  enqueue(socket, userId, username, level = 1) {
    // Don't double-enqueue
    if (this.queue.some((e) => e.userId === userId)) {
      return { ok: false, error: 'Already in queue' };
    }

    const entry = { socket, userId, username, level, enqueuedAt: Date.now(), botTimer: null };

    // Set a timer: if no match found within botSpawnDelay, spawn a bot
    entry.botTimer = setTimeout(() => {
      this._spawnBotForPlayer(entry);
    }, config.game.botSpawnDelay * 1000);

    this.queue.push(entry);

    socket.emit('matchmaking:queued', {
      position: this.queue.length,
      estimatedWait: this.queue.length < config.game.minPlayers
        ? `Waiting for ${config.game.minPlayers - this.queue.length} more player(s)`
        : 'Matching soon...',
    });

    // Try immediately in case we have enough
    this._tryMatch();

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
   * Attempt to form a match between real players.
   */
  async _tryMatch() {
    // Remove disconnected sockets and clear their bot timers
    this.queue = this.queue.filter((e) => {
      if (!e.socket.connected) {
        if (e.botTimer) clearTimeout(e.botTimer);
        return false;
      }
      return true;
    });

    if (this.queue.length < config.game.minPlayers) return;

    // Grab up to maxPlayers from the front of the queue
    const batch = this.queue.splice(0, config.game.maxPlayers);

    // Clear bot timers for matched players (they got a real match)
    for (const entry of batch) {
      if (entry.botTimer) clearTimeout(entry.botTimer);
    }

    // Find or create a room
    let room = this.roomManager.findAvailableRoom();
    if (!room) {
      room = await this.roomManager.createRoom();
    }

    // Join all players
    for (const entry of batch) {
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
    }
  }

  /**
   * Spawn a bot opponent for a player who's been waiting too long.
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

    // Determine bot count based on level
    // Level 3+ = 4 bots (5 total), below = 1 bot (2 total)
    const botCount = (entry.level || 1) >= 3 ? 4 : 1;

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
