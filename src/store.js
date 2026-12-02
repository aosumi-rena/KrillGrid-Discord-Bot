import { DatabaseSync } from 'node:sqlite';
import { previousDay, ROUNDS, TIERS } from './puzzles.js';

export function openStore(filename) {
  const db = new DatabaseSync(filename);
  db.exec(
    'PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 3000;'
    + 'CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);'
    + 'CREATE TABLE IF NOT EXISTS editions (day TEXT PRIMARY KEY, questions TEXT NOT NULL);'
    + 'CREATE TABLE IF NOT EXISTS dives ('
    + ' day TEXT NOT NULL, user TEXT NOT NULL, round INTEGER NOT NULL DEFAULT 0,'
    + ' answer_opens INTEGER, deadline INTEGER, check_started INTEGER, results TEXT NOT NULL DEFAULT \'[]\', points INTEGER NOT NULL DEFAULT 0,'
    + ' streak INTEGER, finished INTEGER, PRIMARY KEY (day, user));'
    + 'CREATE INDEX IF NOT EXISTS dives_user_day ON dives (user, day DESC);'
    + 'CREATE TABLE IF NOT EXISTS crews ('
    + ' channel TEXT NOT NULL, day TEXT NOT NULL, streak INTEGER NOT NULL, finisher TEXT NOT NULL,'
    + ' posted INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (channel, day));'
    + 'CREATE TABLE IF NOT EXISTS shared ('
    + ' day TEXT NOT NULL, user TEXT NOT NULL, PRIMARY KEY (day, user));'
    + 'CREATE TABLE IF NOT EXISTS dive_reports ('
    + ' day TEXT NOT NULL, user TEXT NOT NULL, channel TEXT NOT NULL, finished INTEGER NOT NULL,'
    + ' next_attempt INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, user));'
    + 'CREATE TABLE IF NOT EXISTS retired_editions ('
    + ' id INTEGER PRIMARY KEY, day TEXT NOT NULL, archived_at INTEGER NOT NULL, snapshot TEXT NOT NULL);'
    + 'CREATE TABLE IF NOT EXISTS rulings ('
    + ' question TEXT NOT NULL, guess TEXT NOT NULL, result TEXT NOT NULL, PRIMARY KEY (question, guess));',
  );
  const diveColumns = new Set(db.prepare('PRAGMA table_info(dives)').all().map(({ name }) => name));
  for (const column of ['check_started', 'answer_opens']) {
    if (!diveColumns.has(column)) db.exec('ALTER TABLE dives ADD COLUMN ' + column + ' INTEGER');
  }

  function transaction(run) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = run();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  const findDive = db.prepare('SELECT * FROM dives WHERE day = ? AND user = ?');
  const readDive = (day, user) => {
    const row = findDive.get(day, user);
    return row ? { ...row, results: JSON.parse(row.results) } : null;
  };
  const crew = db.prepare('SELECT * FROM crews WHERE channel = ? AND day = ?');
  const readRuling = db.prepare('SELECT result FROM rulings WHERE question = ? AND guess = ?');
  const writeRuling = db.prepare('INSERT OR IGNORE INTO rulings VALUES (?, ?, ?)');
  const writeAcceptedRuling = db.prepare(
    'INSERT INTO rulings VALUES (?, ?, ?) ON CONFLICT (question, guess) DO UPDATE SET result = excluded.result'
    + " WHERE json_extract(rulings.result, '$.tier') = 'miss'",
  );

  function record({ day, user, round, channel, result, now, expectedDeadline, expectedCheck }) {
    return transaction(() => {
      const dive = readDive(day, user);
      if (!dive || dive.round !== round || dive.deadline !== expectedDeadline || dive.check_started !== expectedCheck) {
        return { dive, changed: false };
      }
      const next = round + 1;
      const results = [...dive.results, result];
      const points = dive.points + TIERS[result.tier].points;
      let streak = null;
      let finished = null;
      if (next === ROUNDS) {
        const yesterday = previousDay(day);
        const prior = findDive.get(yesterday, user);
        streak = points > 0 ? (prior?.streak ?? 0) + 1 : 0;
        finished = now;
        if (channel) db.prepare('INSERT INTO dive_reports (day, user, channel, finished) VALUES (?, ?, ?, ?)')
          .run(day, user, channel, finished);
        if (channel && streak > 0) {
          const crewStreak = (crew.get(channel, yesterday)?.streak ?? 0) + 1;
          db.prepare('INSERT OR IGNORE INTO crews (channel, day, streak, finisher) VALUES (?, ?, ?, ?)')
            .run(channel, day, crewStreak, user);
        }
      }
      db.prepare(
        'UPDATE dives SET round = ?, answer_opens = NULL, deadline = NULL, check_started = NULL, results = ?, points = ?, streak = ?, finished = ?'
        + ' WHERE day = ? AND user = ?',
      ).run(next, JSON.stringify(results), points, streak, finished, day, user);
      return { dive: readDive(day, user), changed: true };
    });
  }

  return {
    close: () => db.close(),
    boundGuild: () => db.prepare("SELECT value FROM settings WHERE key = 'guild'").get()?.value ?? null,
    bindGuild(guild) {
      db.prepare("INSERT OR IGNORE INTO settings VALUES ('guild', ?)").run(guild);
      return this.boundGuild();
    },
    readDive,
    edition(day, questions) {
      db.prepare('INSERT OR IGNORE INTO editions VALUES (?, ?)').run(day, JSON.stringify(questions));
      return JSON.parse(db.prepare('SELECT questions FROM editions WHERE day = ?').get(day).questions);
    },
    resetEdition(day, questions, at) {
      return transaction(() => {
        const previous = db.prepare('SELECT questions FROM editions WHERE day = ?').get(day);
        const replacement = JSON.stringify(questions);
        if (previous?.questions === replacement) return { changed: false, runs: 0 };
        const dives = db.prepare('SELECT * FROM dives WHERE day = ?').all(day);
        if (previous || dives.length) {
          const snapshot = {
            questions: previous ? JSON.parse(previous.questions) : null,
            dives,
            crews: db.prepare('SELECT * FROM crews WHERE day = ?').all(day),
            shared: db.prepare('SELECT * FROM shared WHERE day = ?').all(day),
            reports: db.prepare('SELECT * FROM dive_reports WHERE day = ?').all(day),
          };
          db.prepare('INSERT INTO retired_editions (day, archived_at, snapshot) VALUES (?, ?, ?)')
            .run(day, at, JSON.stringify(snapshot));
        }
        db.prepare('DELETE FROM dive_reports WHERE day = ?').run(day);
        db.prepare('DELETE FROM shared WHERE day = ?').run(day);
        db.prepare('DELETE FROM crews WHERE day = ?').run(day);
        db.prepare('DELETE FROM dives WHERE day = ?').run(day);
        db.prepare('INSERT INTO editions VALUES (?, ?) ON CONFLICT (day) DO UPDATE SET questions = excluded.questions')
          .run(day, replacement);
        return { changed: true, runs: dives.length };
      });
    },
    dive(day, user) {
      db.prepare('INSERT OR IGNORE INTO dives (day, user) VALUES (?, ?)').run(day, user);
      return readDive(day, user);
    },
    openRound(dive, opensAt, deadline) {
      db.prepare(
        'UPDATE dives SET answer_opens = ?, deadline = ? WHERE day = ? AND user = ? AND round = ? AND deadline IS NULL',
      ).run(opensAt, deadline, dive.day, dive.user, dive.round);
      return readDive(dive.day, dive.user);
    },
    pauseClock(dive, at) {
      const update = db.prepare(
        'UPDATE dives SET check_started = ? WHERE day = ? AND user = ? AND round = ? AND deadline = ? AND check_started IS NULL',
      ).run(at, dive.day, dive.user, dive.round, dive.deadline);
      return { dive: readDive(dive.day, dive.user), changed: update.changes > 0 };
    },
    resumeClock(dive, at) {
      db.prepare(
        'UPDATE dives SET deadline = ? + MAX(0, deadline - check_started), check_started = NULL'
        + ' WHERE day = ? AND user = ? AND round = ? AND deadline = ? AND check_started = ?',
      ).run(at, dive.day, dive.user, dive.round, dive.deadline, dive.check_started);
      return readDive(dive.day, dive.user);
    },
    resumeInterruptedChecks(at) {
      db.prepare(
        'UPDATE dives SET deadline = ? + MAX(0, deadline - check_started), check_started = NULL WHERE check_started IS NOT NULL',
      ).run(at);
    },
    record,
    ruling(question, key) {
      const data = readRuling.get(question, key);
      return data ? JSON.parse(data.result) : null;
    },
    remember(question, key, canonical, result) {
      return transaction(() => {
        const decision = JSON.stringify(result);
        if (canonical && result.tier !== 'miss') {
          writeAcceptedRuling.run(question, canonical, decision);
          const shared = readRuling.get(question, canonical).result;
          writeAcceptedRuling.run(question, key, shared);
        } else {
          writeRuling.run(question, key, decision);
        }
        return JSON.parse(readRuling.get(question, key).result);
      });
    },
    crew: (channel, day) => crew.get(channel, day),
    pendingReport(day, user) {
      return db.prepare('SELECT * FROM dive_reports WHERE day = ? AND user = ?').get(day, user);
    },
    dueReports(at) {
      return db.prepare('SELECT * FROM dive_reports WHERE next_attempt <= ? ORDER BY finished LIMIT 25').all(at);
    },
    deferReport(report, at) {
      db.prepare('UPDATE dive_reports SET next_attempt = ? WHERE day = ? AND user = ? AND finished = ?')
        .run(at, report.day, report.user, report.finished);
    },
    markReported(report) {
      transaction(() => {
        const deleted = db.prepare('DELETE FROM dive_reports WHERE day = ? AND user = ? AND finished = ?')
          .run(report.day, report.user, report.finished);
        if (!deleted.changes) return;
        db.prepare('INSERT OR IGNORE INTO shared VALUES (?, ?)').run(report.day, report.user);
        db.prepare('UPDATE crews SET posted = 1 WHERE channel = ? AND day = ? AND finisher = ?')
          .run(report.channel, report.day, report.user);
      });
    },
    standings(day) {
      return db.prepare(
        'SELECT dives.user, points, streak FROM dives JOIN shared USING (day, user)'
        + ' WHERE day = ? AND finished IS NOT NULL ORDER BY points DESC, finished ASC LIMIT 10',
      ).all(day);
    },
    stats(day, user) {
      const latestStreak = findDive.get(day, user)?.streak ?? findDive.get(previousDay(day), user)?.streak ?? 0;
      return db.prepare(
        'SELECT COUNT(*) AS completed, MAX(points) AS best_points, MAX(streak) AS best_streak, ? AS active_streak'
        + ' FROM dives WHERE user = ? AND finished IS NOT NULL',
      ).get(latestStreak, user);
    },
  };
}
