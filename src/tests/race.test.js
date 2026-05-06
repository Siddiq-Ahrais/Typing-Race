/**
 * Race Logic Unit Tests
 *
 * Run with:  npm test
 *
 * Tests the core game logic without needing Socket.IO connections.
 * Validates the state machine, word submission, scoring, and edge cases.
 */
const { RaceStateMachine, RaceState } = require('../game/RaceStateMachine');
const store = require('../store/MemoryStore');
const config = require('../config');

let passed = 0;
let failed = 0;
const errors = [];

function assert(condition, message) {
  if (condition) {
    passed++;
    console.log(`  ✅ ${message}`);
  } else {
    failed++;
    errors.push(message);
    console.log(`  ❌ ${message}`);
  }
}

function section(name) {
  console.log(`\n── ${name} ${'─'.repeat(50 - name.length)}`);
}

// ═══════════════════════════════════════════════════════════
// Test 1: MemoryStore
// ═══════════════════════════════════════════════════════════

section('MemoryStore – Sentences');
{
  assert(store.sentences.length === 15, 'Should have 15 seeded sentences');

  const random = store.getRandomSentence();
  assert(random && random.id && random.text, 'getRandomSentence returns valid sentence');
  assert(random.wordCount > 0, 'Sentence has a word count');
  assert(['easy', 'medium', 'hard'].includes(random.difficulty), 'Sentence has valid difficulty');

  const byId = store.getSentenceById('sentence_1');
  assert(byId !== null, 'getSentenceById finds sentence_1');
  assert(store.getSentenceById('nonexistent') === null, 'getSentenceById returns null for missing');
}

section('MemoryStore – Users');
{
  const user = store.createUser({
    id: 'test_user_1',
    username: 'alice',
    password: 'hashed',
    createdAt: Date.now(),
    xp: 0,
    level: 1,
  });

  assert(store.getUserById('test_user_1') === user, 'getUserById retrieves user');
  assert(store.getUserByUsername('alice') === user, 'getUserByUsername retrieves user');
  assert(store.getUserByUsername('bob') === null, 'getUserByUsername returns null for missing');
}

// ═══════════════════════════════════════════════════════════
// Test 2: RaceStateMachine – Lifecycle
// ═══════════════════════════════════════════════════════════

section('RaceStateMachine – Lifecycle');
{
  const sentence = store.getSentenceById('sentence_1');
  const race = new RaceStateMachine('room_test', sentence);

  assert(race.state === RaceState.WAITING, 'Initial state is WAITING');
  assert(race.totalWords === sentence.wordCount, 'Total words matches sentence');

  // Add players
  const r1 = race.addPlayer('p1', 'Alice');
  assert(r1.ok === true, 'Player 1 added successfully');

  const r2 = race.addPlayer('p2', 'Bob');
  assert(r2.ok === true, 'Player 2 added successfully');

  assert(race.players.size === 2, 'Room has 2 players');

  // Can't start with too few players if minPlayers > current
  // (We have 2 which meets default minPlayers=2)

  // Start countdown
  const startResult = race.startCountdown();
  assert(startResult.ok === true, 'Countdown started');
  assert(race.state === RaceState.COUNTDOWN, 'State transitions to COUNTDOWN');

  // Can't add players during countdown
  const r3 = race.addPlayer('p3', 'Charlie');
  assert(r3.ok === false, 'Cannot add player during countdown');

  race.destroy();
}

// ═══════════════════════════════════════════════════════════
// Test 3: RaceStateMachine – Word Submission
// ═══════════════════════════════════════════════════════════

section('RaceStateMachine – Word Submission');
{
  const sentence = {
    id: 'test_sentence',
    text: 'hello world test',
    wordCount: 3,
    difficulty: 'easy',
  };

  const race = new RaceStateMachine('room_word_test', sentence);
  race.addPlayer('p1', 'Alice');
  race.addPlayer('p2', 'Bob');

  // Force state to RACING for testing word submission
  race.state = RaceState.RACING;
  race.raceStartedAt = Date.now() - 5000; // started 5s ago

  // Correct word
  const w1 = race.submitWord('p1', 'hello');
  assert(w1.ok === true, 'Submit correct word returns ok');
  assert(w1.correct === true, 'Word marked as correct');
  assert(w1.progress.currentWordIndex === 1, 'Word index advanced to 1');

  // Wrong word
  const w2 = race.submitWord('p1', 'wrongword');
  assert(w2.ok === true, 'Submit wrong word returns ok');
  assert(w2.correct === false, 'Word marked as incorrect');
  assert(w2.progress.currentWordIndex === 1, 'Word index stays at 1 after wrong word');

  // Complete remaining words for p1
  race.submitWord('p1', 'world');
  const w4 = race.submitWord('p1', 'test');
  assert(w4.progress.finished === true, 'Player 1 finished the race');
  assert(w4.progress.progress === 1, 'Player 1 progress is 100%');

  // Check player stats
  const p1 = race.players.get('p1');
  assert(p1.position === 1, 'Player 1 gets position 1 (first finisher)');
  assert(p1.correctWords === 3, 'Player 1 has 3 correct words');
  assert(p1.wrongWords === 1, 'Player 1 has 1 wrong word');
  assert(p1.accuracy === 75, 'Accuracy = 3/(3+1) = 75%');
  assert(p1.wpm > 0, `WPM calculated: ${p1.wpm}`);

  // Can't submit after finishing
  const w5 = race.submitWord('p1', 'extra');
  assert(w5.ok === false, 'Cannot submit word after finishing');

  // p2 hasn't started
  const p2 = race.players.get('p2');
  assert(p2.currentWordIndex === 0, 'Player 2 still at word 0');

  race.destroy();
}

// ═══════════════════════════════════════════════════════════
// Test 4: RaceStateMachine – Race Finish & Scoring
// ═══════════════════════════════════════════════════════════

section('RaceStateMachine – Race Finish & Scoring');
{
  const sentence = {
    id: 'test_sentence_2',
    text: 'one two three',
    wordCount: 3,
    difficulty: 'easy',
  };

  const race = new RaceStateMachine('room_finish_test', sentence);
  race.addPlayer('p1', 'Alice');
  race.addPlayer('p2', 'Bob');

  race.state = RaceState.RACING;
  race.raceStartedAt = Date.now() - 3000;

  let finishEvent = null;
  race.on('raceFinished', (data) => { finishEvent = data; });

  // Both players finish
  race.submitWord('p1', 'one');
  race.submitWord('p1', 'two');
  race.submitWord('p1', 'three');

  race.submitWord('p2', 'one');
  race.submitWord('p2', 'two');
  race.submitWord('p2', 'three');

  assert(race.state === RaceState.FINISHED, 'Race finishes when all players complete');
  assert(finishEvent !== null, 'raceFinished event was emitted');
  assert(finishEvent.reason === 'all_finished', 'Finish reason is all_finished');
  assert(finishEvent.results.length === 2, 'Results have 2 players');
  assert(finishEvent.results[0].position === 1, 'First finisher has position 1');
  assert(finishEvent.results[1].position === 2, 'Second finisher has position 2');

  // Check scores were saved to store
  const aliceScores = store.getUserScores('p1');
  assert(aliceScores.length > 0, 'Alice has score records in store');

  const leaderboard = store.getLeaderboard();
  assert(leaderboard.length > 0, 'Leaderboard has entries');

  race.destroy();
}

// ═══════════════════════════════════════════════════════════
// Test 5: RaceStateMachine – Edge Cases
// ═══════════════════════════════════════════════════════════

section('RaceStateMachine – Edge Cases');
{
  const sentence = {
    id: 'test_sentence_3',
    text: 'alpha beta',
    wordCount: 2,
    difficulty: 'easy',
  };

  // Can't start countdown with only 1 player
  const race1 = new RaceStateMachine('room_edge_1', sentence);
  race1.addPlayer('solo', 'Solo');
  const r = race1.startCountdown();
  assert(r.ok === false, 'Cannot start countdown with < minPlayers');
  race1.destroy();

  // Room full
  const race2 = new RaceStateMachine('room_edge_2', sentence);
  for (let i = 0; i < config.game.maxPlayers; i++) {
    race2.addPlayer(`player_${i}`, `Player${i}`);
  }
  const rFull = race2.addPlayer('extra', 'Extra');
  assert(rFull.ok === false, 'Cannot join full room');
  assert(rFull.error === 'Room is full', 'Error message says room is full');
  race2.destroy();

  // Submit word when not racing
  const race3 = new RaceStateMachine('room_edge_3', sentence);
  race3.addPlayer('p1', 'Alice');
  const notRacing = race3.submitWord('p1', 'hello');
  assert(notRacing.ok === false, 'Cannot submit word when not racing');
  race3.destroy();

  // Unknown player submit
  const race4 = new RaceStateMachine('room_edge_4', sentence);
  race4.addPlayer('p1', 'Alice');
  race4.addPlayer('p2', 'Bob');
  race4.state = RaceState.RACING;
  race4.raceStartedAt = Date.now();
  const unknown = race4.submitWord('unknown', 'word');
  assert(unknown.ok === false, 'Unknown player cannot submit');
  race4.destroy();

  // Remove player
  const race5 = new RaceStateMachine('room_edge_5', sentence);
  race5.addPlayer('p1', 'Alice');
  race5.addPlayer('p2', 'Bob');
  race5.removePlayer('p1');
  assert(race5.players.size === 1, 'Player removed, room has 1 player');
  race5.destroy();
}

// ═══════════════════════════════════════════════════════════
// Test 6: Progress Snapshot
// ═══════════════════════════════════════════════════════════

section('RaceStateMachine – Progress Snapshot');
{
  const sentence = {
    id: 'test_snap',
    text: 'quick brown fox',
    wordCount: 3,
    difficulty: 'easy',
  };

  const race = new RaceStateMachine('room_snap', sentence);
  race.addPlayer('p1', 'Alice');
  race.addPlayer('p2', 'Bob');

  race.state = RaceState.RACING;
  race.raceStartedAt = Date.now() - 2000;

  race.submitWord('p1', 'quick');

  const snap = race.getProgressSnapshot();
  assert(snap.raceId === race.id, 'Snapshot has raceId');
  assert(snap.state === RaceState.RACING, 'Snapshot state is RACING');
  assert(snap.players.length === 2, 'Snapshot has 2 players');

  const aliceSnap = snap.players.find((p) => p.userId === 'p1');
  assert(aliceSnap.progress > 0, 'Alice has nonzero progress in snapshot');
  assert(aliceSnap.currentWordIndex === 1, 'Alice word index is 1 in snapshot');

  race.destroy();
}

// ═══════════════════════════════════════════════════════════
// Summary
// ═══════════════════════════════════════════════════════════

console.log('\n' + '═'.repeat(55));
console.log(`  Results: ${passed} passed, ${failed} failed`);
if (errors.length > 0) {
  console.log('\n  Failed tests:');
  errors.forEach((e) => console.log(`    ❌ ${e}`));
}
console.log('═'.repeat(55) + '\n');

process.exit(failed > 0 ? 1 : 0);
