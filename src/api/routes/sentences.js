/**
 * Sentence routes – sentence library endpoints.
 * GET /api/sentences         – list all sentences
 * GET /api/sentences/random  – get a random sentence
 * GET /api/sentences/:id     – get a specific sentence
 */
const store = require('../../store/MemoryStore');

async function sentenceRoutes(fastify) {
  fastify.get('/api/sentences', async () => {
    return { sentences: store.sentences };
  });

  fastify.get('/api/sentences/random', async () => {
    return { sentence: store.getRandomSentence() };
  });

  fastify.get('/api/sentences/:id', async (request, reply) => {
    const sentence = store.getSentenceById(request.params.id);
    if (!sentence) {
      return reply.code(404).send({ error: 'Sentence not found' });
    }
    return { sentence };
  });
}

module.exports = sentenceRoutes;
