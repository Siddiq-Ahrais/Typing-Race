/**
 * Server entry point.
 *
 * Boots:
 * 1. Fastify (REST API)         – auth, sentences, scores
 * 2. Socket.IO (Game server)    – real-time race events
 * 3. Matchmaking queue          – automatic player pairing
 */
const path = require('path');
const Fastify = require('fastify');
const cors = require('@fastify/cors');
const fjwt = require('@fastify/jwt');
const fstatic = require('@fastify/static');
const { Server: SocketServer } = require('socket.io');
const http = require('http');

const config = require('./config');
const RoomManager = require('./game/RoomManager');
const MatchmakingQueue = require('./game/MatchmakingQueue');
const setupSocketHandlers = require('./game/socketHandler');

// ── REST API routes
const authRoutes = require('./api/routes/auth');
const sentenceRoutes = require('./api/routes/sentences');
const scoreRoutes = require('./api/routes/scores');

async function main() {
  // ── 1. Create Fastify app ──────────────────────────────

  const fastify = Fastify({
    logger: {
      level: 'info',
      transport: {
        target: 'pino-pretty',
        options: { colorize: true },
      },
    },
  });

  // Register plugins
  await fastify.register(cors, { origin: config.cors.origin });
  await fastify.register(fjwt, { secret: config.jwt.secret });
  await fastify.register(fstatic, {
    root: path.join(__dirname, '..', 'public'),
    prefix: '/',
  });

  // Register routes
  await fastify.register(authRoutes);
  await fastify.register(sentenceRoutes);
  await fastify.register(scoreRoutes);

  // Health check
  fastify.get('/api/health', async () => ({
    status: 'ok',
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
  }));

  // ── 2. Create raw HTTP server from Fastify ─────────────

  await fastify.ready();
  const httpServer = fastify.server;

  // ── 3. Attach Socket.IO ────────────────────────────────

  const io = new SocketServer(httpServer, {
    cors: { origin: config.cors.origin, methods: ['GET', 'POST'] },
    path: '/socket.io',
  });

  // ── 4. Initialize game layer ──────────────────────────

  const roomManager = new RoomManager(io);
  const matchmakingQueue = new MatchmakingQueue(roomManager);
  matchmakingQueue.start();

  setupSocketHandlers(io, roomManager, matchmakingQueue);

  // ── 5. Start listening ─────────────────────────────────

  await fastify.listen({ port: config.port, host: config.host });

  console.log('');
  console.log('╔══════════════════════════════════════════╗');
  console.log('║       🏎️  TYPING RACE SERVER  🏎️        ║');
  console.log('╠══════════════════════════════════════════╣');
  console.log(`║  REST API:   http://localhost:${config.port}       ║`);
  console.log(`║  Socket.IO:  ws://localhost:${config.port}         ║`);
  console.log('║  Status:     RUNNING                     ║');
  console.log('╚══════════════════════════════════════════╝');
  console.log('');
}

main().catch((err) => {
  console.error('❌ Server failed to start:', err);
  process.exit(1);
});
