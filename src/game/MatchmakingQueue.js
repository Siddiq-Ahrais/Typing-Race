/**
 * Matchmaking Queue
 *
 * A simple FIFO queue that pairs waiting players into rooms.
 * When enough players accumulate, they are assigned to an existing
 * available room or a new room is created.
 */
const config = require('../config');

class MatchmakingQueue {
  /**
   * @param {import('./RoomManager')} roomManager
   */
  constructor(roomManager) {
    this.roomManager = roomManager;

    /**
     * Queue entries: [{ socket, userId, username, enqueuedAt }]
     */
    this.queue = [];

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
  }

  /**
   * Add a player to the matchmaking queue.
   */
  enqueue(socket, userId, username) {
    // Don't double-enqueue
    if (this.queue.some((e) => e.userId === userId)) {
      return { ok: false, error: 'Already in queue' };
    }

    this.queue.push({ socket, userId, username, enqueuedAt: Date.now() });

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
    this.queue = this.queue.filter((e) => e.socket.id !== socketId);
  }

  /**
   * Attempt to form a match.
   */
  _tryMatch() {
    // Remove disconnected sockets
    this.queue = this.queue.filter((e) => e.socket.connected);

    if (this.queue.length < config.game.minPlayers) return;

    // Grab up to maxPlayers from the front of the queue
    const batch = this.queue.splice(0, config.game.maxPlayers);

    // Find or create a room
    let room = this.roomManager.findAvailableRoom();
    if (!room) {
      room = this.roomManager.createRoom();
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

  getQueueStatus() {
    return {
      queueLength: this.queue.length,
      minPlayers: config.game.minPlayers,
    };
  }
}

module.exports = MatchmakingQueue;
