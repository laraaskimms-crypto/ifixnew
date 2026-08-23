const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const root = path.resolve(__dirname, '..');
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pes-fresh-v19-online-'));
const previousLoad = Module._load;

Module._load = function patchedLoad(request, parent, isMain) {
  if (request === 'electron') {
    return { app: { getPath: () => tempDir } };
  }
  return previousLoad.call(this, request, parent, isMain);
};

async function main() {
  const Database = require('better-sqlite3');
  const { migrate } = require(path.join(root, 'electron/db/localSchema'));
  const { ensureLocalProjectIdentity } = require(path.join(root, 'electron/projectIdentity'));
  const { SyncEngine } = require(path.join(root, 'electron/sync/engine'));
  const { SUPABASE_URL, SUPABASE_ANON_KEY } = require(path.join(root, 'electron/config'));

  const dbPath = path.join(tempDir, 'pos-local.db');
  const db = new Database(dbPath);
  migrate(db);
  ensureLocalProjectIdentity(db);

  const statuses = [];
  const engine = new SyncEngine(db, (status) => statuses.push(status));
  const sessionClient = require('@supabase/supabase-js').createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
  const email = 'e2e_bootstrap_ui_1786776581205@internal.pos';
  const password = 'E2eBootstrapUi2026!';
  const { data: authData, error: authError } = await sessionClient.auth.signInWithPassword({ email, password });
  if (authError) throw authError;
  assert(authData.session, 'Online bootstrap session was not returned');

  await engine.setSession(authData.session);
  await engine.forceSync();

  const identity = db.prepare('SELECT system_id, project_ref, display_name FROM _project_identity WHERE singleton_id = 1').get();
  assert.strictEqual(identity.system_id, 'pes');
  assert.strictEqual(identity.project_ref, 'mimhhoccklknmyazzzda');

  const branches = db.prepare('SELECT name FROM branches ORDER BY name').all();
  const products = db.prepare('SELECT name FROM products ORDER BY name').all();
  assert(branches.length > 0, 'Online pull returned no branches');
  assert(products.length > 0, 'Online pull returned no products');
  assert(!JSON.stringify(branches).toLowerCase().includes('coffee'), 'Unexpected legacy branch data leaked into fresh-project pull');
  assert(!JSON.stringify(products).toLowerCase().includes('coffee'), 'Unexpected legacy product data leaked into fresh-project pull');

  const pending = db.prepare("SELECT COUNT(*) AS count FROM sync_queue WHERE status IN ('pending', 'failed')").get().count;
  assert.strictEqual(pending, 0, 'Online identity pull created pending local writes');

  const result = {
    ok: true,
    tempDir,
    identity,
    branchCount: branches.length,
    productCount: products.length,
    pending,
    lastStatuses: statuses.slice(-5),
  };
  fs.writeFileSync(path.join(tempDir, 'result.json'), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
  db.close();
}

const keepProcessAlive = setInterval(() => {}, 1000);

main()
  .catch((error) => {
    fs.writeFileSync(path.join(tempDir, 'error.txt'), error && error.stack ? error.stack : String(error));
    console.error(error && error.stack ? error.stack : error);
    process.exitCode = 1;
  })
  .finally(() => {
    clearInterval(keepProcessAlive);
    Module._load = previousLoad;
  });
