/**
 * Score / Leaderboard routes.
 * GET /api/scores/leaderboard         – global leaderboard (top N)
 * GET /api/scores/me                  – current user's score history (protected)
 */
const store = require('../../store/MemoryStore');
const { authenticate } = require('../../middleware/auth');

async function scoreRoutes(fastify) {
  // Public leaderboard
  fastify.get('/api/scores/leaderboard', async (request) => {
    const limit = parseInt(request.query.limit, 10) || 10;
    return { leaderboard: store.getLeaderboard(limit) };
  });

  // User's own score history (protected)
  fastify.get('/api/scores/me', {
    preHandler: [authenticate],
  }, async (request) => {
    const scores = store.getUserScores(request.user.id);
    return { scores };
  });
}

module.exports = scoreRoutes;
