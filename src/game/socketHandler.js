/**
 * Socket.IO event handler.
 *
 * Authenticates sockets via JWT, then wires up game events
 * to the RoomManager and MatchmakingQueue.
 *
 * Client events (incoming):
 *   matchmaking:join       – join the matchmaking queue
 *   matchmaking:leave      – leave the matchmaking queue
 *   room:join   { roomId } – join a specific room directly
 *   room:leave             – leave current room
 *   race:submitWord { word } – submit a typed word
 *
 * Server events (outgoing) – see RoomManager.js for the full list
 */
const jwt = require('jsonwebtoken');
const config = require('../config');

function setupSocketHandlers(io, roomManager, matchmakingQueue) {
  // ── Socket authentication middleware ───────────────────

  io.use((socket, next) => {
    const token = socket.handshake.auth?.token || socket.handshake.query?.token;

    if (!token) {
      // Allow anonymous play with a guest identity
      socket.user = {
        id: `guest_${socket.id}`,
        username: `Guest_${socket.id.slice(0, 6)}`,
        isGuest: true,
      };
      return next();
    }

    try {
      const decoded = jwt.verify(token, config.jwt.secret);
      socket.user = decoded;
      next();
    } catch (err) {
      next(new Error('Authentication failed'));
    }
  });

  // ── Connection handler ─────────────────────────────────

  io.on('connection', (socket) => {
    const { id: userId, username } = socket.user;
    console.log(`⚡ Socket connected: ${username} (${socket.id})`);

    // ── Matchmaking ────────────────────────────────────

    socket.on('matchmaking:join', () => {
      // Get player level for level-based matchmaking
      const store = require('../store/MemoryStore');
      const dbUser = store.getUserById(userId);
      const level = dbUser?.level || 1;

      const result = matchmakingQueue.enqueue(socket, userId, username, level);
      if (!result.ok) {
        socket.emit('matchmaking:error', { error: result.error });
      }
    });

    socket.on('matchmaking:leave', () => {
      matchmakingQueue.dequeue(socket.id);
      socket.emit('matchmaking:left', {});
    });

    // ── Room direct join ───────────────────────────────

    socket.on('room:join', ({ roomId }) => {
      const result = roomManager.joinRoom(roomId, socket, userId, username);
      if (!result.ok) {
        socket.emit('room:error', { error: result.error });
      } else {
        socket.emit('room:joined', {
          roomId: result.roomId,
          raceSnapshot: result.raceSnapshot,
        });
      }
    });

    socket.on('room:leave', () => {
      roomManager.leaveRoom(socket);
      socket.emit('room:left', {});
    });

    // ── Private room actions ──────────────────────────

    socket.on('room:createPrivate', async () => {
      const result = await roomManager.createPrivateRoom(socket, userId, username);
      socket.emit('room:privateCreated', {
        roomId: result.roomId,
        code: result.code,
        raceSnapshot: result.raceSnapshot,
      });
    });

    socket.on('room:joinByCode', ({ code }) => {
      const result = roomManager.joinByCode(code, socket, userId, username);
      if (!result.ok) {
        socket.emit('room:error', { error: result.error });
      } else {
        socket.emit('room:privateJoined', {
          roomId: result.roomId,
          code: result.code,
          raceSnapshot: result.raceSnapshot,
        });
      }
    });

    socket.on('room:forceStart', () => {
      const result = roomManager.forceStartRoom(socket);
      if (!result.ok) {
        socket.emit('room:error', { error: result.error });
      }
    });

    socket.on('room:requestRematch', async () => {
      const result = await roomManager.requestRematch(socket);
      if (!result.ok) {
        socket.emit('room:error', { error: result.error });
      }
    });

    // ── Race actions ───────────────────────────────────

    socket.on('race:submitWord', ({ word }) => {
      const result = roomManager.submitWord(socket, word);
      if (!result.ok) {
        socket.emit('race:error', { error: result.error });
      } else {
        socket.emit('race:wordResult', result);
      }
    });

    // ── Room listing (for lobby UI) ────────────────────

    socket.on('rooms:list', () => {
      socket.emit('rooms:list', { rooms: roomManager.getRoomList() });
    });

    // ── Queue status ───────────────────────────────────

    socket.on('matchmaking:status', () => {
      socket.emit('matchmaking:status', matchmakingQueue.getQueueStatus());
    });

    // ── Disconnect cleanup ─────────────────────────────

    socket.on('disconnect', (reason) => {
      console.log(`💤 Socket disconnected: ${username} (${reason})`);
      matchmakingQueue.dequeue(socket.id);
      roomManager.leaveRoom(socket);
    });
  });
}

module.exports = setupSocketHandlers;
