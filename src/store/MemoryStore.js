/**
 * In-memory data store.
 * Acts as a temporary replacement for PostgreSQL + Redis.
 * Every collection is a plain Map so it's trivial to swap for a real DB later.
 *
 * Sentences can be fetched live from the Advice Slip API or fall back
 * to a seeded local pool.
 */
const config = require('../config');

class MemoryStore {
  constructor() {
    /** @type {Map<string, Object>}  userId -> user object */
    this.users = new Map();

    /** @type {Map<string, Object>}  odId -> score record */
    this.scores = new Map();

    /** @type {Array<Object>} sentence pool */
    this.sentences = [];

    /** @type {Map<string, Object>}  odId -> leaderboard entry */
    this.leaderboard = new Map();

    /** Counter for dynamically fetched sentences */
    this._dynamicIdCounter = 1000;

    this._seedSentences();
  }

  // ── Users ──────────────────────────────────────────────

  createUser(user) {
    this.users.set(user.id, user);
    return user;
  }

  getUserById(id) {
    return this.users.get(id) || null;
  }

  getUserByUsername(username) {
    for (const u of this.users.values()) {
      if (u.username === username) return u;
    }
    return null;
  }

  // ── Sentences ──────────────────────────────────────────

  /**
   * Get a random sentence. Tries the Advice Slip API first,
   * falls back to local pool if the API is unreachable.
   */
  async getRandomSentenceAsync() {
    try {
      const sentence = await this._fetchFromAdviceApi();
      if (sentence) return sentence;
    } catch (err) {
      // API failed — fall back to local pool silently
    }
    return this.getRandomSentence();
  }

  /**
   * Synchronous fallback — picks from local pool only.
   */
  getRandomSentence() {
    const idx = Math.floor(Math.random() * this.sentences.length);
    return this.sentences[idx];
  }

  getSentenceById(id) {
    return this.sentences.find((s) => s.id === id) || null;
  }

  /**
   * Fetch a sentence from the Advice Slip API.
   * Returns a sentence object matching our schema, or null on failure.
   */
  async _fetchFromAdviceApi() {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4000);

    try {
      const res = await fetch(config.adviceApi.url, {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });

      if (!res.ok) return null;

      const data = await res.json();
      if (!data?.slip?.advice) return null;

      // Clean the advice text: remove trailing period if present,
      // strip non-alphanumeric chars except spaces/basic punctuation
      let text = data.slip.advice.trim();
      // Remove trailing period for cleaner typing experience
      if (text.endsWith('.')) text = text.slice(0, -1);

      const words = text.split(/\s+/);
      const wordCount = words.length;

      // Only use if it has enough words for a meaningful race
      if (wordCount < 5) return null;

      const id = `advice_${data.slip.id || ++this._dynamicIdCounter}`;
      const difficulty = wordCount <= 10 ? 'easy' : wordCount <= 14 ? 'medium' : 'hard';

      const sentence = { id, text, wordCount, difficulty };

      // Add to local pool so it can be reused
      if (!this.sentences.find((s) => s.id === id)) {
        this.sentences.push(sentence);
      }

      return sentence;
    } finally {
      clearTimeout(timeout);
    }
  }

  // ── Scores / Leaderboard ──────────────────────────────

  addScore(record) {
    this.scores.set(record.id, record);

    // Update leaderboard (keep best WPM per user)
    const existing = this.leaderboard.get(record.userId);
    if (!existing || record.wpm > existing.wpm) {
      this.leaderboard.set(record.userId, {
        userId: record.userId,
        username: record.username,
        wpm: record.wpm,
        accuracy: record.accuracy,
        timestamp: record.timestamp,
      });
    }

    return record;
  }

  getLeaderboard(limit = 10) {
    return [...this.leaderboard.values()]
      .sort((a, b) => b.wpm - a.wpm)
      .slice(0, limit);
  }

  getUserScores(userId) {
    return [...this.scores.values()]
      .filter((s) => s.userId === userId)
      .sort((a, b) => b.timestamp - a.timestamp);
  }

  // ── Seed data ──────────────────────────────────────────

  _seedSentences() {
    const raw = [
      'The quick brown fox jumps over the lazy dog near the riverbank',
      'A journey of a thousand miles begins with a single step forward',
      'To be or not to be that is the question we must answer today',
      'All that glitters is not gold but it certainly catches the eye',
      'In the middle of difficulty lies hidden opportunity waiting for you',
      'The only way to do great work is to love what you do daily',
      'Stars cannot shine without darkness so embrace the challenge ahead',
      'Every moment is a fresh beginning filled with endless possibilities',
      'Success is not final and failure is not fatal keep going forward',
      'Life is what happens when you are busy making other big plans',
      'Knowledge speaks but wisdom listens carefully before taking any action',
      'Time flies over us but leaves its shadow behind on everything',
      'Imagination is more important than knowledge for it circles the world',
      'The best way to predict the future is to create it yourself',
      'Do not watch the clock instead do what it does and keep going',
    ];

    this.sentences = raw.map((text, i) => ({
      id: `sentence_${i + 1}`,
      text,
      wordCount: text.split(' ').length,
      difficulty: text.split(' ').length <= 10 ? 'easy' : text.split(' ').length <= 12 ? 'medium' : 'hard',
    }));
  }
}

// Singleton
module.exports = new MemoryStore();
