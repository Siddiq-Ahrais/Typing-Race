/**
 * Auth routes – register & login.
 * POST /api/auth/register
 * POST /api/auth/login
 * GET  /api/auth/me        (protected)
 */
const { v4: uuidv4 } = require('uuid');
const bcrypt = require('bcryptjs');
const store = require('../../store/MemoryStore');
const { authenticate } = require('../../middleware/auth');

async function authRoutes(fastify) {
  // ── Register ─────────────────────────────────────────

  fastify.post('/api/auth/register', {
    schema: {
      body: {
        type: 'object',
        required: ['username', 'password'],
        properties: {
          username: { type: 'string', minLength: 3, maxLength: 20 },
          password: { type: 'string', minLength: 6 },
        },
      },
    },
  }, async (request, reply) => {
    const { username, password } = request.body;

    // Check duplicate
    if (store.getUserByUsername(username)) {
      return reply.code(409).send({ error: 'Username already taken' });
    }

    const hashedPassword = await bcrypt.hash(password, 10);

    const user = store.createUser({
      id: uuidv4(),
      username,
      password: hashedPassword,
      createdAt: Date.now(),
      xp: 0,
      level: 1,
      gamesPlayed: 0,
      gamesWon: 0,
      bestWpm: 0,
    });

    const token = fastify.jwt.sign({
      id: user.id,
      username: user.username,
    });

    return reply.code(201).send({
      token,
      user: {
        id: user.id,
        username: user.username,
        xp: user.xp,
        level: user.level,
      },
    });
  });

  // ── Login ────────────────────────────────────────────

  fastify.post('/api/auth/login', {
    schema: {
      body: {
        type: 'object',
        required: ['username', 'password'],
        properties: {
          username: { type: 'string' },
          password: { type: 'string' },
        },
      },
    },
  }, async (request, reply) => {
    const { username, password } = request.body;

    const user = store.getUserByUsername(username);
    if (!user) {
      return reply.code(401).send({ error: 'Invalid credentials' });
    }

    const valid = await bcrypt.compare(password, user.password);
    if (!valid) {
      return reply.code(401).send({ error: 'Invalid credentials' });
    }

    const token = fastify.jwt.sign({
      id: user.id,
      username: user.username,
    });

    return {
      token,
      user: {
        id: user.id,
        username: user.username,
        xp: user.xp,
        level: user.level,
        gamesPlayed: user.gamesPlayed,
        gamesWon: user.gamesWon,
      },
    };
  });

  // ── Get current user (protected) ─────────────────────

  fastify.get('/api/auth/me', {
    preHandler: [authenticate],
  }, async (request) => {
    const user = store.getUserById(request.user.id);
    if (!user) return { error: 'User not found' };

    return {
      id: user.id,
      username: user.username,
      xp: user.xp,
      level: user.level,
      gamesPlayed: user.gamesPlayed,
      gamesWon: user.gamesWon,
      bestWpm: user.bestWpm || 0,
    };
  });
}

module.exports = authRoutes;
