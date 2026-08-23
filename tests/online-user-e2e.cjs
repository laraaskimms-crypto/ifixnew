const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const { createClient } = require('@supabase/supabase-js');
const Database = require('better-sqlite3');

const SUPABASE_URL = 'https://mimhhoccklknmyazzzda.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_i5Oosn1rj4Ojd_9Pk2wZMA_BGc7YdYR';
const dbPath = process.env.E2E_DB_PATH || path.join(os.tmpdir(), 'pes-fresh-e2e', 'pos-local-v2.db');
const adminId = process.env.E2E_LOCAL_ADMIN_ID || '1c50affd-b560-4e3a-970f-7427e3ffc7ab';
const branchId = process.env.E2E_BRANCH_ID || 'ed8c186a-60fa-494e-b7d9-e13bb145fcf7';
const bootstrapEmail = 'e2e_bootstrap_ui_1786776581205@internal.pos';
const bootstrapPassword = 'E2eBootstrapUi2026!';
const bootstrapId = 'f2df3ab8-77c5-4f0b-8c70-7f4cf0659112';
const runId = process.env.E2E_RUN_ID || `sync_test_${Date.now()}`;
const secondRunId = `${runId}_offline2`;
const resultPath = path.join(__dirname, 'online-user-e2e.result.json');

const originalModuleLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return { app: { getPath: () => path.dirname(dbPath) } };
  return originalModuleLoad.call(this, request, parent, isMain);
};

const { SyncEngine } = require('../electron/sync/engine');
const { migrate } = require('../electron/db/localSchema');
const { createLocalUser, localLogin, updateLocalUser, deleteLocalUser } = require('../electron/auth/localAuth');

function client() {
  return createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
}

function count(db, sql, ...params) { return db.prepare(sql).get(...params).c; }
function profileState(db, id) {
  const row = db.prepare('SELECT id, username, full_name, role, is_active, _sync_status, _dirty, _deleted, deleted_at FROM profiles WHERE id=?').get(id);
  return row || null;
}

async function signIn(email, password) {
  const c = client();
  const { data, error } = await c.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return { client: c, session: data.session, user: data.user };
}

async function main() {
  if (!bootstrapEmail || !bootstrapPassword || !bootstrapId) throw new Error('missing-bootstrap-env');
  const db = new Database(dbPath);
  migrate(db);
  const statuses = [];
  const engine = new SyncEngine(db, (status) => statuses.push({ state: status.state, online: status.online, pendingCount: status.pendingCount }));

  // This is the same local mutation function wired by main.js users:create-local.
  const first = createLocalUser(db, adminId, {
    fullName: 'Sync E2E One', username: runId, password: 'SyncTestOne2026!', role: 'cashier', branchId
  });
  assert.strictEqual(first.username, runId);
  assert.strictEqual(count(db, 'SELECT COUNT(*) AS c FROM profiles WHERE id=?', first.id), 1);
  assert.strictEqual(count(db, 'SELECT COUNT(*) AS c FROM _user_outbox WHERE user_id=?', first.id), 1);
  assert.strictEqual(localLogin(db, { username: runId, password: 'SyncTestOne2026!' }).id, first.id);

  // Force the real connectivity check to fail against an unreachable endpoint;
  // local login must still succeed without touching the network.
  const onlineSupabase = engine.supabase;
  engine.supabase = createClient('http://127.0.0.1:9', SUPABASE_ANON_KEY, { auth: { persistSession: false } });
  engine.hasSession = true;
  assert.strictEqual(await engine.checkConnectivity(), false);
  assert.strictEqual(localLogin(db, { username: runId, password: 'SyncTestOne2026!' }).id, first.id);

  const bootstrap = await signIn(bootstrapEmail, bootstrapPassword);
  engine.supabase = onlineSupabase;
  await engine.setSession(bootstrap.session);
  const remoteSession = bootstrap.session;

  // Online push, then repeated manual syncs. The first outbox row must clear.
  await engine.forceSync();
  await engine.forceSync();
  await engine.forceSync();
  const targetAuthEmail = `${first.id}@internal.pos`;
  const targetAuth = await signIn(targetAuthEmail, 'SyncTestOne2026!');
  assert.strictEqual(targetAuth.user.id, first.id);
  assert.strictEqual(count(db, 'SELECT COUNT(*) AS c FROM _user_outbox WHERE user_id=?', first.id), 0);
  assert.strictEqual(profileState(db, first.id)._sync_status, 'synced');
  const { data: firstRemote, error: firstRemoteError } = await bootstrap.client.from('profiles').select('id,username,full_name,role,is_active,deleted_at').eq('id', first.id);
  if (firstRemoteError) throw firstRemoteError;
  assert.strictEqual(firstRemote.length, 1);

  // Offline second user + offline edit of the first user's name/role/password.
  const second = createLocalUser(db, adminId, {
    fullName: 'Sync E2E Two', username: secondRunId, password: 'SyncTestTwo2026!', role: 'cashier', branchId
  });
  const updatedFirst = updateLocalUser(db, adminId, first.id, {
    fullName: 'Sync E2E One Offline Edited', role: 'manager', branchId, password: 'SyncTestOneEdited2026!'
  });
  assert.strictEqual(localLogin(db, { username: runId, password: 'SyncTestOneEdited2026!' }).id, first.id);
  assert.throws(() => localLogin(db, { username: runId, password: 'SyncTestOne2026!' }), /invalid-credentials/);
  assert.strictEqual(localLogin(db, { username: secondRunId, password: 'SyncTestTwo2026!' }).id, second.id);
  const offlineOutboxRows = db.prepare('SELECT user_id, operation, username FROM _user_outbox WHERE user_id IN (?,?) ORDER BY user_id').all(first.id, second.id);
  console.log(`offline checkpoint ${JSON.stringify({ runId, firstId: first.id, secondId: second.id, profiles: [profileState(db, first.id), profileState(db, second.id)], outbox: offlineOutboxRows })}`);
  assert.strictEqual(offlineOutboxRows.length, 2);

  // Restart the SQLite connection while offline, then verify both credentials and outbox survive.
  db.close();
  const dbRestarted = new Database(dbPath);
  assert.strictEqual(localLogin(dbRestarted, { username: runId, password: 'SyncTestOneEdited2026!' }).id, first.id);
  assert.strictEqual(localLogin(dbRestarted, { username: secondRunId, password: 'SyncTestTwo2026!' }).id, second.id);
  assert.strictEqual(count(dbRestarted, 'SELECT COUNT(*) AS c FROM _user_outbox WHERE user_id IN (?,?)', first.id, second.id), 2);

  // Reconnect and sync the two users repeatedly.
  const engineRestarted = new SyncEngine(dbRestarted, (status) => statuses.push({ state: status.state, online: status.online, pendingCount: status.pendingCount }));
  await engineRestarted.setSession(remoteSession);
  await engineRestarted.forceSync();
  await engineRestarted.forceSync();
  await engineRestarted.forceSync();
  assert.strictEqual(count(dbRestarted, 'SELECT COUNT(*) AS c FROM _user_outbox WHERE user_id IN (?,?)', first.id, second.id), 0);
  assert.strictEqual(count(dbRestarted, 'SELECT COUNT(*) AS c FROM profiles WHERE id IN (?,?) AND _sync_status=?', first.id, second.id, 'synced'), 2);

  // Cloud edit -> Pull -> SQLite. The admin session is the same session used by the sync engine.
  const remoteFullName = 'Sync E2E Cloud Edited';
  const { error: cloudEditError } = await bootstrap.client.from('profiles').update({ full_name: remoteFullName, role: 'cashier', updated_at: new Date().toISOString() }).eq('id', first.id);
  if (cloudEditError) throw cloudEditError;
  await engineRestarted.forceSync();
  const pulled = profileState(dbRestarted, first.id);
  assert.strictEqual(pulled.full_name, remoteFullName);
  assert.strictEqual(pulled.role, 'cashier');

  // Device delete -> cloud tombstone -> pull into the same DB and a second clean DB.
  deleteLocalUser(dbRestarted, adminId, first.id);
  await engineRestarted.forceSync();
  assert.strictEqual(profileState(dbRestarted, first.id)._deleted, 1);
  await engineRestarted.forceSync();
  assert.strictEqual(profileState(dbRestarted, first.id)._deleted, 1);

  const { error: cloudDeleteError } = await bootstrap.client.rpc('delete_pos_user', { p_user_id: second.id });
  if (cloudDeleteError) throw cloudDeleteError;
  await engineRestarted.forceSync();
  assert.strictEqual(profileState(dbRestarted, second.id)._deleted, 1);
  await engineRestarted.forceSync();
  assert.strictEqual(profileState(dbRestarted, second.id)._deleted, 1);

  const isolatedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-cloud-pull-e2e-'));
  const isolatedDb = new Database(path.join(isolatedDir, 'pos-local.db'));
  migrate(isolatedDb);
  const isolatedEngine = new SyncEngine(isolatedDb);
  await isolatedEngine.setSession(remoteSession);
  await isolatedEngine.forceSync();
  assert.strictEqual(profileState(isolatedDb, first.id)._deleted, 1);
  assert.strictEqual(profileState(isolatedDb, second.id)._deleted, 1);

  const summary = {
    runId, secondRunId, firstId: first.id, secondId: second.id, bootstrapId,
    firstRemoteRowsAfterCreate: firstRemote.length,
    outboxAfterOnlineSync: count(dbRestarted, 'SELECT COUNT(*) AS c FROM _user_outbox WHERE user_id IN (?,?)', first.id, second.id),
    firstAfterCloudPull: profileState(dbRestarted, first.id),
    firstAfterDeviceDelete: profileState(dbRestarted, first.id),
    secondAfterCloudDelete: profileState(dbRestarted, second.id),
    isolatedPullTombstones: [profileState(isolatedDb, first.id), profileState(isolatedDb, second.id)],
    syncSamples: statuses.slice(-12)
  };
  fs.writeFileSync(resultPath, JSON.stringify({ pass: true, summary }, null, 2));
  isolatedDb.close();
  dbRestarted.close();
  console.log(`online-user-e2e: PASS ${JSON.stringify({ runId, firstId: first.id, secondId: second.id, outboxAfterOnlineSync: summary.outboxAfterOnlineSync })}`);
}

main().catch((error) => {
  fs.writeFileSync(resultPath, JSON.stringify({ pass: false, error: error.stack || String(error) }, null, 2));
  console.error(`online-user-e2e: FAIL ${error.stack || error}`);
  process.exitCode = 1;
});
