/**
 * JWT authentication middleware for Fastify.
 * Attaches decoded user to request.user on protected routes.
 */
async function authenticate(request, reply) {
  try {
    await request.jwtVerify();
  } catch (err) {
    reply.code(401).send({ error: 'Unauthorized', message: err.message });
  }
}

module.exports = { authenticate };
