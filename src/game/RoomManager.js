/**
 * Room Manager
 *
 * Manages game rooms. Each room wraps a RaceStateMachine and tracks
 * connected socket IDs for broadcasting.
 *
 * Responsibilities:
 * - Create / destroy rooms
 * - Map socket IDs to player identities
 * - Proxy game events to Socket.IO broadcasts
 */
const { v4: uuidv4 } = require('uuid');
const { RaceStateMachine, RaceState } = require('./RaceStateMachine');
const store = require('../store/MemoryStore');
const config = require('../config');

class RoomManager {
  constructor(io) {
    /** @type {import('socket.io').Server} */
    this.io = io;

    /**
     * roomId -> {
     *   id, race, sockets: Map<socketId, { userId, username }>,
     *   createdAt, lobbyTimer, isPrivate, code, hostUserId
     * }
     */
    this.rooms = new Map();

    /**
     * socketId -> roomId   (reverse lookup)
     */
    this.socketRoom = new Map();

    /**
     * code -> roomId  (private room code lookup)
     */
    this.codeLookup = new Map();
  }

  // ── Room lifecycle ─────────────────────────────────────

  async createRoom() {
    // Try API-backed sentence first, fall back to local pool
    let sentence;
    try {
      sentence = await store.getRandomSentenceAsync();
    } catch (_) {
      sentence = store.getRandomSentence();
    }
    const roomId = `room_${uuidv4().slice(0, 8)}`;

    const race = new RaceStateMachine(roomId, sentence);

    // Wire race events to Socket.IO broadcasts
    race.on('playerJoined', (data) => this._broadcast(roomId, 'player:joined', data));
    race.on('playerLeft', (data) => this._broadcast(roomId, 'player:left', data));
    race.on('countdown', (data) => this._broadcast(roomId, 'race:countdown', data));
    race.on('raceStarted', (data) => this._broadcast(roomId, 'race:started', data));
    race.on('progressUpdate', (data) => this._broadcast(roomId, 'race:progress', data));
    race.on('playerFinished', (data) => this._broadcast(roomId, 'race:playerFinished', data));
    race.on('raceFinished', (data) => {
      this._broadcast(roomId, 'race:finished', data);
      // Clean up room after a delay so clients can show results
      setTimeout(() => this.destroyRoom(roomId), 10000);
    });

    const room = {
      id: roomId,
      race,
      sockets: new Map(),
      createdAt: Date.now(),
      lobbyTimer: null,
    };

    this.rooms.set(roomId, room);
    return room;
  }

  destroyRoom(roomId) {
    const room = this.rooms.get(roomId);
    if (!room) return;

    clearTimeout(room.lobbyTimer);
    room.race.destroy();

    // Clean up code lookup for private rooms
    if (room.code) {
      this.codeLookup.delete(room.code);
    }

    // Clean up socket mappings
    for (const socketId of room.sockets.keys()) {
      this.socketRoom.delete(socketId);
    }

    this.rooms.delete(roomId);
  }

  // ── Private rooms ─────────────────────────────────────

  /**
   * Generate a random 5-character uppercase code.
   */
  _generateCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no I/O/0/1 to avoid confusion
    let code = '';
    for (let i = 0; i < 5; i++) {
      code += chars[Math.floor(Math.random() * chars.length)];
    }
    return code;
  }

  /**
   * Create a private room with a 5-char code.
   * @returns {{ roomId, code }}
   */
  async createPrivateRoom(socket, userId, username) {
    const room = await this.createRoom();

    // Generate unique code
    let code = this._generateCode();
    while (this.codeLookup.has(code)) {
      code = this._generateCode();
    }

    room.isPrivate = true;
    room.code = code;
    room.hostUserId = userId;
    this.codeLookup.set(code, room.id);

    // Join the host
    const result = this.joinRoom(room.id, socket, userId, username);

    return { roomId: room.id, code, raceSnapshot: result.raceSnapshot };
  }

  /**
   * Join a private room by its 5-char code.
   */
  joinByCode(code, socket, userId, username) {
    const upperCode = code.toUpperCase().trim();
    const roomId = this.codeLookup.get(upperCode);

    if (!roomId) {
      return { ok: false, error: 'Invalid room code' };
    }

    const room = this.rooms.get(roomId);
    if (!room) {
      this.codeLookup.delete(upperCode);
      return { ok: false, error: 'Room no longer exists' };
    }

    if (room.race.state !== 'WAITING') {
      return { ok: false, error: 'Race already started' };
    }

    const result = this.joinRoom(roomId, socket, userId, username);
    if (!result.ok) return result;

    return { ok: true, roomId, code: upperCode, raceSnapshot: result.raceSnapshot };
  }

  /**
   * Force-start a private room (host only).
   */
  forceStartRoom(socket) {
    const roomId = this.socketRoom.get(socket.id);
    if (!roomId) return { ok: false, error: 'Not in a room' };

    const room = this.rooms.get(roomId);
    if (!room) return { ok: false, error: 'Room not found' };

    const playerInfo = room.sockets.get(socket.id);
    if (!playerInfo || playerInfo.userId !== room.hostUserId) {
      return { ok: false, error: 'Only the host can start' };
    }

    if (room.race.state !== 'WAITING') {
      return { ok: false, error: 'Race already started' };
    }

    if (room.race.players.size < 2) {
      return { ok: false, error: 'Need at least 2 players' };
    }

    // Start the countdown directly
    room.race.startCountdown();
    return { ok: true };
  }

  // ── Player join / leave ────────────────────────────────

  /**
   * @returns {{ ok: boolean, roomId?: string, error?: string }}
   */
  joinRoom(roomId, socket, userId, username) {
    const room = this.rooms.get(roomId);
    if (!room) return { ok: false, error: 'Room not found' };

    const result = room.race.addPlayer(userId, username);
    if (!result.ok) return result;

    // Track socket ↔ room mapping
    room.sockets.set(socket.id, { userId, username });
    this.socketRoom.set(socket.id, roomId);
    socket.join(roomId);

    // Start lobby countdown if we hit minPlayers
    if (
      room.race.players.size >= config.game.minPlayers &&
      room.race.state === RaceState.WAITING &&
      !room.lobbyTimer
    ) {
      this._startLobbyCountdown(room);
    }

    return {
      ok: true,
      roomId,
      raceSnapshot: room.race.getProgressSnapshot(),
    };
  }

  leaveRoom(socket) {
    const roomId = this.socketRoom.get(socket.id);
    if (!roomId) return;

    const room = this.rooms.get(roomId);
    if (!room) return;

    const playerInfo = room.sockets.get(socket.id);
    if (playerInfo) {
      room.race.removePlayer(playerInfo.userId);
    }

    room.sockets.delete(socket.id);
    this.socketRoom.delete(socket.id);
    socket.leave(roomId);

    // If lobby is now below minPlayers and still waiting, cancel countdown
    if (
      room.race.state === RaceState.WAITING &&
      room.race.players.size < config.game.minPlayers &&
      room.lobbyTimer
    ) {
      clearTimeout(room.lobbyTimer);
      room.lobbyTimer = null;
      this._broadcast(roomId, 'lobby:countdownCancelled', {
        reason: 'Not enough players',
      });
    }

    // Destroy empty rooms
    if (room.sockets.size === 0) {
      this.destroyRoom(roomId);
    }
  }

  // ── Word submission (proxied) ──────────────────────────

  submitWord(socket, typedWord) {
    const roomId = this.socketRoom.get(socket.id);
    if (!roomId) return { ok: false, error: 'Not in a room' };

    const room = this.rooms.get(roomId);
    if (!room) return { ok: false, error: 'Room not found' };

    const playerInfo = room.sockets.get(socket.id);
    if (!playerInfo) return { ok: false, error: 'Not in this race' };

    return room.race.submitWord(playerInfo.userId, typedWord);
  }

  // ── Queries ────────────────────────────────────────────

  getRoomList() {
    const list = [];
    for (const room of this.rooms.values()) {
      list.push({
        roomId: room.id,
        state: room.race.state,
        playerCount: room.race.players.size,
        maxPlayers: config.game.maxPlayers,
        sentence: {
          difficulty: room.race.sentence.difficulty,
          wordCount: room.race.sentence.wordCount,
        },
      });
    }
    return list;
  }

  findAvailableRoom() {
    for (const room of this.rooms.values()) {
      if (
        room.race.state === RaceState.WAITING &&
        room.race.players.size < config.game.maxPlayers
      ) {
        return room;
      }
    }
    return null;
  }

  // ── Private helpers ────────────────────────────────────

  _startLobbyCountdown(room) {
    let remaining = config.game.lobbyCountdown;

    this._broadcast(room.id, 'lobby:countdown', { remaining });

    room.lobbyTimer = setInterval(() => {
      remaining -= 1;

      if (remaining <= 0) {
        clearInterval(room.lobbyTimer);
        room.lobbyTimer = null;
        room.race.startCountdown();
      } else {
        this._broadcast(room.id, 'lobby:countdown', { remaining });
      }
    }, 1000);
  }

  _broadcast(roomId, event, data) {
    this.io.to(roomId).emit(event, data);
  }
}

module.exports = RoomManager;
