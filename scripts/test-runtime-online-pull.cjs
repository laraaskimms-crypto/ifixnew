const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const root = path.resolve(__dirname, '..');
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pes-fresh-runtime-online-'));
let token = process.env.PES_ACCESS_TOKEN;
if (!token) {
  try { token = fs.readFileSync(0, 'utf8').trim(); } catch { token = ''; }
}
if (!token) throw new Error('missing-runtime-access-token');
const previousLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
  if (request === 'electron') return { app: { getPath: () => tempDir } };
  return previousLoad.call(this, request, parent, isMain);
};

async function main() {
  const Database = require('better-sqlite3');
  const { createClient } = require('@supabase/supabase-js');
  const { migrate } = require(path.join(root, 'electron/db/localSchema'));
  const { ensureLocalProjectIdentity } = require(path.join(root, 'electron/projectIdentity'));
  const { SyncEngine } = require(path.join(root, 'electron/sync/engine'));
  const { SUPABASE_URL, SUPABASE_ANON_KEY } = require(path.join(root, 'electron/config'));

  const db = new Database(path.join(tempDir, 'pos-local.db'));
  migrate(db);
  ensureLocalProjectIdentity(db);
  const statuses = [];
  const engine = new SyncEngine(db, (status) => statuses.push(status));
  engine.supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } }
  });
  engine.hasSession = true;
  await engine.forceSync();

  const identity = db.prepare('SELECT system_id, project_ref FROM _project_identity WHERE singleton_id=1').get();
  const branches = db.prepare('SELECT id, name FROM branches WHERE _deleted=0 ORDER BY name').all();
  const products = db.prepare('SELECT id, name, branch_id FROM products WHERE _deleted=0 ORDER BY name').all();
  const profile = db.prepare("SELECT id, username, role, branch_id, is_active FROM profiles WHERE username='sync_runtime_20260815_110800'").get();
  const pending = engine.countPending();
  const finalStatus = statuses.at(-1) || {};
  assert.deepStrictEqual(identity, { system_id: 'pes', project_ref: 'mimhhoccklknmyazzzda' });
  assert(branches.some((branch) => branch.id === 'ed8c186a-60fa-494e-b7d9-e13bb145fcf7'), 'Assigned branch was not pulled');
  assert(products.length > 0, 'Assigned branch products were not pulled');
  assert(profile && profile.branch_id === 'ed8c186a-60fa-494e-b7d9-e13bb145fcf7', 'Runtime user branch was not pulled');
  assert(!JSON.stringify(branches).toLowerCase().includes('coffee'), 'Unexpected legacy branch data leaked into online pull');
  assert(!JSON.stringify(products).toLowerCase().includes('coffee'), 'Unexpected legacy product data leaked into online pull');
  assert.strictEqual(pending, 0, 'Read-only online pull left local pending writes');
  assert.strictEqual(finalStatus.online, true, 'Online pull did not finish online');
  assert.notStrictEqual(finalStatus.state, 'paused', 'Online pull was unexpectedly paused');

  const result = {
    ok: true,
    tempDir,
    identity,
    branchCount: branches.length,
    productCount: products.length,
    profile,
    pending,
    finalStatus
  };
  fs.writeFileSync(path.join(tempDir, 'result.json'), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
  db.close();
}

const keepProcessAlive = setInterval(() => {}, 1000);
main().catch((error) => {
  fs.writeFileSync(path.join(tempDir, 'error.txt'), error && error.stack ? error.stack : String(error));
  console.error(error && error.stack ? error.stack : error);
  process.exitCode = 1;
}).finally(() => {
  clearInterval(keepProcessAlive);
  Module._load = previousLoad;
});
