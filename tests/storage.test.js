const test = require('node:test');
const assert = require('node:assert/strict');
const { createStorage, __private } = require('../services/storage');
const analytics = require('../services/analytics');

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function createMemoryAdapter(initialValue = null) {
  let persisted = initialValue ? clone(initialValue) : null;
  let writes = 0;
  return {
    readRawStats: async () => (persisted ? clone(persisted) : null),
    writeRawStats: async (next) => {
      persisted = clone(next);
      writes += 1;
      return true;
    },
    getState: () => (persisted ? clone(persisted) : null),
    getWrites: () => writes
  };
}

function createClock(startIso) {
  let now = new Date(startIso);
  return {
    now: () => new Date(now.getTime()),
    set: (nextIso) => {
      now = new Date(nextIso);
    }
  };
}

function makeSession(id, startIso, endIso, durationSeconds) {
  return {
    id,
    startTime: startIso,
    endTime: endIso,
    durationSeconds
  };
}

test('migration preserves legacy history and date-key totals', async () => {
  const legacyState = {
    schemaVersion: 1,
    sessionHistory: [
      makeSession('legacy-1', '2026-01-26T23:30:00', '2026-01-27T00:30:00', 3600)
    ],
    activityByDay: {
      '2026-01-26': 2400,
      '2026-01-27': 300
    },
    waterBreaksTaken: 5,
    lastStatsDate: '2026-01-27'
  };
  const adapter = createMemoryAdapter(legacyState);
  const clock = createClock('2026-01-27T09:00:00');
  const storage = createStorage({
    readRawStats: adapter.readRawStats,
    writeRawStats: adapter.writeRawStats,
    now: clock.now
  });

  const migrated = await storage.migrateIfNeeded();
  const migratedRaw = adapter.getState();

  assert.equal(migrated.schemaVersion, 3);
  assert.equal(migratedRaw.schemaVersion, 3);
  assert.equal(migratedRaw.dailyRecords['2026-01-26'].totalFocusSeconds, 2400);
  assert.equal(migratedRaw.dailyRecords['2026-01-27'].totalFocusSeconds, 1800);
  assert.equal(migratedRaw.sessionHistory.length, 1);
  assert.equal(migratedRaw.migrationSourceVersion, 1);
});

test('rollover creates a new local-day record and keeps history intact', async () => {
  const adapter = createMemoryAdapter();
  const clock = createClock('2026-02-04T23:58:00');
  const storage = createStorage({
    readRawStats: adapter.readRawStats,
    writeRawStats: adapter.writeRawStats,
    now: clock.now
  });

  await storage.migrateIfNeeded();
  await storage.recordCompletedSession(
    makeSession('s-1', '2026-02-04T21:00:00', '2026-02-04T21:30:00', 1800)
  );

  clock.set('2026-02-05T00:02:00');
  const changed = await storage.rolloverIfNeeded(clock.now());
  const dailyPrev = await storage.getDaily('2026-02-04');
  const dailyNew = await storage.getDaily('2026-02-05');
  const aggregates = await storage.loadAggregates(clock.now());

  assert.equal(changed, true);
  assert.equal(dailyPrev.totalFocusSeconds, 1800);
  assert.equal(dailyNew.totalFocusSeconds, 0);
  assert.equal(aggregates.totalFocusTimeSeconds, 0);
  assert.equal(aggregates.sessionsCompleted, 0);
  assert.equal(aggregates.lastStatsDate, '2026-02-05');
});

test('recordCompletedSession is idempotent across app restarts', async () => {
  const adapter = createMemoryAdapter();
  const clock = createClock('2026-02-05T10:00:00');

  const storageA = createStorage({
    readRawStats: adapter.readRawStats,
    writeRawStats: adapter.writeRawStats,
    now: clock.now
  });

  const session = makeSession('stable-id', '2026-02-05T10:00:00', '2026-02-05T10:25:00', 1500);
  await storageA.recordCompletedSession(session);
  await storageA.recordCompletedSession(session);

  const storageB = createStorage({
    readRawStats: adapter.readRawStats,
    writeRawStats: adapter.writeRawStats,
    now: clock.now
  });

  const sessions = await storageB.loadSessions();
  const day = await storageB.getDaily('2026-02-05');

  assert.equal(sessions.length, 1);
  assert.equal(day.totalFocusSeconds, 1500);
  assert.equal(day.sessionsCount, 1);
});

test('range and weekly/monthly/yearly aggregations are consistent', async () => {
  const adapter = createMemoryAdapter();
  const clock = createClock('2026-02-15T12:00:00');
  const storage = createStorage({
    readRawStats: adapter.readRawStats,
    writeRawStats: adapter.writeRawStats,
    now: clock.now
  });

  await storage.recordCompletedSession(
    makeSession('w-1', '2026-01-26T09:00:00', '2026-01-26T09:30:00', 1800)
  );
  await storage.recordCompletedSession(
    makeSession('w-2', '2026-01-27T09:00:00', '2026-01-27T10:00:00', 3600)
  );
  await storage.recordCompletedSession(
    makeSession('m-1', '2026-02-03T09:00:00', '2026-02-03T09:30:00', 1800)
  );
  await storage.recordCompletedSession(
    makeSession('m-2', '2026-02-15T09:00:00', '2026-02-15T11:00:00', 7200)
  );
  await storage.recordCompletedSession(
    makeSession('y-1', '2025-12-31T09:00:00', '2025-12-31T09:30:00', 1800)
  );

  const range = await storage.getRange('2026-01-26', '2026-01-28');
  const weeklyAverage = await storage.getWeeklyAverage('2026-01-26');
  const januaryTotal = await storage.getMonthlyTotals(2026, 1);
  const yearTotal = await storage.getYearlyTotals(2026);

  assert.deepEqual(
    range.map((day) => day.totalFocusSeconds),
    [1800, 3600, 0]
  );
  assert.equal(weeklyAverage, 771);
  assert.equal(januaryTotal, 5400);
  assert.equal(yearTotal, 14400);
});

test('paused/multi-day session does not inflate daily totals beyond focused time', async () => {
  const adapter = createMemoryAdapter();
  const clock = createClock('2026-07-02T12:00:00');
  const storage = createStorage({
    readRawStats: adapter.readRawStats,
    writeRawStats: adapter.writeRawStats,
    now: clock.now
  });

  // Wall-clock span covers ~5 days (paused / app left open), but only 1h was focused.
  await storage.recordCompletedSession(
    makeSession('paused-1', '2026-06-27T21:00:00', '2026-07-02T00:30:00', 3600)
  );

  const range = await storage.getRange('2026-06-27', '2026-07-02');
  const total = range.reduce((sum, day) => sum + day.totalFocusSeconds, 0);
  assert.equal(total, 3600);
  range.forEach((day) => assert.ok(day.totalFocusSeconds <= 3600));
});

test('v2 -> v3 migration repairs focus totals inflated by the wall-clock bug', async () => {
  const inflatedV2 = {
    schemaVersion: 2,
    sessionHistory: [
      makeSession('paused-1', '2026-06-27T21:00:00', '2026-07-02T00:30:00', 3600)
    ],
    dailyRecords: {
      '2026-06-27': { totalFocusSeconds: 10800, sessionsCount: 1, waterBreaksTaken: 2, lastUpdatedAt: null },
      '2026-06-28': { totalFocusSeconds: 86400, sessionsCount: 0, waterBreaksTaken: 0, lastUpdatedAt: null },
      '2026-06-29': { totalFocusSeconds: 86400, sessionsCount: 0, waterBreaksTaken: 0, lastUpdatedAt: null },
      '2026-06-30': { totalFocusSeconds: 86400, sessionsCount: 0, waterBreaksTaken: 1, lastUpdatedAt: null },
      '2026-07-01': { totalFocusSeconds: 86400, sessionsCount: 0, waterBreaksTaken: 0, lastUpdatedAt: null },
      '2026-07-02': { totalFocusSeconds: 1800, sessionsCount: 0, waterBreaksTaken: 0, lastUpdatedAt: null }
    },
    lastActiveDateKey: '2026-07-02'
  };
  const adapter = createMemoryAdapter(inflatedV2);
  const clock = createClock('2026-07-02T12:00:00');
  const storage = createStorage({
    readRawStats: adapter.readRawStats,
    writeRawStats: adapter.writeRawStats,
    now: clock.now
  });

  const migrated = await storage.migrateIfNeeded();
  assert.equal(migrated.schemaVersion, 3);

  const range = await storage.getRange('2026-06-27', '2026-07-02');
  const total = range.reduce((sum, day) => sum + day.totalFocusSeconds, 0);
  assert.equal(total, 3600);
  range.forEach((day) => assert.ok(day.totalFocusSeconds <= 3600));

  // The single session is counted once, on its start day.
  const day27 = await storage.getDaily('2026-06-27');
  assert.equal(day27.sessionsCount, 1);
  // Water breaks are not derivable from history, so they survive the repair.
  const day30 = await storage.getDaily('2026-06-30');
  assert.equal(day30.waterBreaksTaken, 1);
});

test('session left open when the app closed does not leak into the next launch', async () => {
  const adapter = createMemoryAdapter();
  const clock = createClock('2026-02-05T10:00:00');
  const options = {
    readRawStats: adapter.readRawStats,
    writeRawStats: adapter.writeRawStats,
    now: clock.now
  };

  const beforeQuit = createStorage(options);
  await beforeQuit.recordCompletedSession(
    makeSession('done', '2026-02-05T09:00:00', '2026-02-05T09:25:00', 1500)
  );
  await beforeQuit.saveRuntimeState({
    currentSessionStartTime: clock.now().getTime(),
    currentSessionInitialTime: 1500,
    pausedAt: null,
    accumulatedPauseTime: 0
  });

  clock.set('2026-02-05T13:00:00');
  const afterRelaunch = createStorage(options);
  await afterRelaunch.discardInterruptedSession();

  const aggregates = await afterRelaunch.loadAggregates();
  assert.equal(aggregates.currentSessionStartTime, null);
  assert.equal(aggregates.currentSessionInitialTime, 0);
  assert.equal(adapter.getState().runtime.currentSessionStartTime, null);
  // Finished sessions are untouched.
  assert.equal(aggregates.totalFocusTimeSeconds, 1500);
  assert.equal(aggregates.sessionsCompleted, 1);
});

test('a session running past 11 pm on a clock-change day is split without hanging', () => {
  const previousZone = process.env.TZ;
  process.env.TZ = 'America/Chicago';
  try {
    // Clocks go back on 2026-11-01, so that day is 25 hours long.
    const session = makeSession('dst', '2026-11-02T04:50:00Z', '2026-11-02T06:20:00Z', 5400);
    const expected = [
      { dayKey: '2026-11-01', seconds: 4200 },
      { dayKey: '2026-11-02', seconds: 1200 }
    ];
    assert.deepEqual(__private.splitSessionByDay(session), expected);
    assert.deepEqual(analytics.splitSessionByDay(session), expected);
  } finally {
    if (previousZone === undefined) delete process.env.TZ;
    else process.env.TZ = previousZone;
  }
});

test('v2 -> v3 migration keeps days that only have stored totals', async () => {
  const adapter = createMemoryAdapter({
    schemaVersion: 2,
    sessionHistory: [makeSession('s', '2026-02-05T10:00:00', '2026-02-05T10:25:00', 1500)],
    dailyRecords: {
      '2026-02-04': { totalFocusSeconds: 3600, sessionsCount: 2, waterBreaksTaken: 1 },
      '2026-02-05': { totalFocusSeconds: 9000, sessionsCount: 1, waterBreaksTaken: 0 }
    },
    lastActiveDateKey: '2026-02-05'
  });
  const storage = createStorage({
    readRawStats: adapter.readRawStats,
    writeRawStats: adapter.writeRawStats,
    now: createClock('2026-02-06T09:00:00').now
  });

  await storage.migrateIfNeeded();
  const carriedOver = await storage.getDaily('2026-02-04');
  const rebuilt = await storage.getDaily('2026-02-05');
  assert.equal(carriedOver.totalFocusSeconds, 3600);
  assert.equal(carriedOver.sessionsCount, 2);
  assert.equal(carriedOver.waterBreaksTaken, 1);
  assert.equal(rebuilt.totalFocusSeconds, 1500);
});
