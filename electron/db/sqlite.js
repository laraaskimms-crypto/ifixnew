const path = require('path');
const { app } = require('electron');
const Database = require('better-sqlite3');
const { migrate } = require('./localSchema');
const { QueryEngine } = require('./queryEngine');
const { ensureLocalProjectIdentity } = require('../projectIdentity');
const { DB_FILE } = require('../config');

let db;
let engine;

function getDb() {
  if (db) return db;
  const dbPath = path.join(app.getPath('userData'), DB_FILE);
  const instance = new Database(dbPath);
  try {
    migrate(instance);
    ensureLocalProjectIdentity(instance);
  } catch (err) {
    // Don't cache a half-migrated connection — every future getDb() call
    // (including the very next IPC request) would otherwise keep returning
    // it as if nothing were wrong, permanently skipping migrate() since
    // `if (db) return db;` above would short-circuit forever. Leaving `db`
    // unset means the next call retries the migration from scratch instead.
    try { instance.close(); } catch { /* best effort */ }
    console.error('[db] initialization failed, will retry on next access:', err.message);
    throw err;
  }
  db = instance;
  return db;
}

function getEngine() {
  if (engine) return engine;
  engine = new QueryEngine(getDb());
  return engine;
}

module.exports = { getDb, getEngine };
