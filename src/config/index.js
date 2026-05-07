/**
 * Application configuration.
 * Values are loaded from environment variables with sensible defaults
 * for local development.
 */
const config = {
  port: parseInt(process.env.PORT, 10) || 3000,
  host: process.env.HOST || '0.0.0.0',

  jwt: {
    secret: process.env.JWT_SECRET || 'dev-secret-change-me-in-prod',
    expiresIn: process.env.JWT_EXPIRES_IN || '7d',
  },

  game: {
    /** Minimum players to start a race */
    minPlayers: parseInt(process.env.MIN_PLAYERS, 10) || 2,
    /** Maximum players per room */
    maxPlayers: parseInt(process.env.MAX_PLAYERS, 10) || 5,
    /** Seconds to wait in lobby before auto-starting (if minPlayers met) */
    lobbyCountdown: parseInt(process.env.LOBBY_COUNTDOWN, 10) || 10,
    /** Seconds of countdown before the race begins (3-2-1-GO) */
    raceCountdown: parseInt(process.env.RACE_COUNTDOWN, 10) || 3,
    /** Maximum race duration in seconds before auto-ending */
    maxRaceDuration: parseInt(process.env.MAX_RACE_DURATION, 10) || 120,
    /** Seconds to wait before spawning a bot opponent */
    botSpawnDelay: parseInt(process.env.BOT_SPAWN_DELAY, 10) || 8,
    /** Bot typing speed range (WPM) */
    botMinWpm: parseInt(process.env.BOT_MIN_WPM, 10) || 30,
    botMaxWpm: parseInt(process.env.BOT_MAX_WPM, 10) || 65,
  },

  /** External API for fetching live sentences */
  adviceApi: {
    url: process.env.ADVICE_API_URL || 'https://api.adviceslip.com/advice',
  },

  cors: {
    origin: process.env.CORS_ORIGIN || '*',
  },
};

module.exports = config;
