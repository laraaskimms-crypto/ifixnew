const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const root = path.resolve(__dirname, '..');
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pes-fresh-auth-log-'));
const previousLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
  if (request === 'electron') return { app: { getPath: () => tempDir } };
  return previousLoad.call(this, request, parent, isMain);
};

try {
  const Database = require('better-sqlite3');
  const { migrate } = require(path.join(root, 'electron/db/localSchema'));
  const { ensureLocalProjectIdentity } = require(path.join(root, 'electron/projectIdentity'));
  const { SyncEngine } = require(path.join(root, 'electron/sync/engine'));
  const db = new Database(path.join(tempDir, 'pos-local.db'));
  migrate(db);
  ensureLocalProjectIdentity(db);
  const engine = new SyncEngine(db, () => {});
  engine.reportAuthError({ endpoint: '/auth/v1/token?grant_type=password', httpCode: 400, errorCode: 'invalid_credentials', message: 'Invalid login credentials', userId: 'user-1', username: 'manager' });
  const row = db.prepare("select table_name, record_id, operation, result, error_reason from _sync_log where table_name='auth' order by id desc limit 1").get();
  assert.deepStrictEqual(row, {
    table_name: 'auth', record_id: 'user-1', operation: 'LOGIN', result: 'error',
    error_reason: '/auth/v1/token?grant_type=password | HTTP 400 | invalid_credentials | Invalid login credentials'
  });
  console.log('auth-error-log: PASS');
  db.close();
} finally {
  Module._load = previousLoad;
}
