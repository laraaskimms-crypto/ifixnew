const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const root = path.resolve(__dirname, '..');
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pes-fresh-v19-identity-'));
const previousLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
  if (request === 'electron') return { app: { getPath: () => tempDir } };
  return previousLoad.call(this, request, parent, isMain);
};

async function main() {
  const Database = require('better-sqlite3');
  const { migrate } = require(path.join(root, 'electron/db/localSchema'));
  const { ensureLocalProjectIdentity } = require(path.join(root, 'electron/projectIdentity'));
  const { SyncEngine } = require(path.join(root, 'electron/sync/engine'));
  const db = new Database(path.join(tempDir, 'pos-local.db'));
  migrate(db);
  ensureLocalProjectIdentity(db);

  let networkCalls = 0;
  const statuses = [];
  const engine = new SyncEngine(db, (status) => statuses.push(status));
  engine.hasSession = true;
  engine.supabase = {
    from() {
      networkCalls += 1;
      return {
        select() {
          return {
            eq() {
              return {
                maybeSingle: async () => ({ data: { system_id: 'legacy-test-system', project_ref: 'legacy-test-project-ref' }, error: null })
              };
            }
          };
        }
      };
    }
  };

  await engine.forceSync();
  assert.strictEqual(networkCalls, 1, 'Identity gate should be the only Cloud call');
  assert.strictEqual(engine.online, false, 'Mismatched identity must remain offline');
  assert(String(engine.lastError).includes('PROJECT_IDENTITY_MISMATCH_CLOUD'), 'Mismatch error was not recorded');
  assert(statuses.at(-1).syncPaused === true && statuses.at(-1).critical === true, 'Critical sync-stop status was not emitted');

  const result = { ok: true, networkCalls, online: engine.online, lastError: engine.lastError, status: statuses.at(-1) };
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
