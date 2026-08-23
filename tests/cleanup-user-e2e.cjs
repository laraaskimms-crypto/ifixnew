const path = require('path');
const os = require('os');
const Database = require('better-sqlite3');

const dbPath = process.env.E2E_DB_PATH || path.join(os.tmpdir(), 'pes-fresh-e2e', 'pos-local-v2.db');
const ids = [
  '8be738bf-44d0-4fcf-acf1-e0953e47d846',
  '80929e96-5cb7-4b3f-90a8-72447a05f8b6',
  'd8e3cb08-c8e4-450a-93a2-5e242857e194',
  '88a4c95b-f3b7-4470-8275-883b2a070ab8',
  '349f4479-b402-4c23-bcaa-8ae70e60ce20',
  '07da96c3-940b-4b9e-8741-57752c17ddad',
  '5bb937d9-6eeb-48a2-9d09-046e0550baa9',
  '59e7b5f3-0d9c-4a08-a386-655e4384ff2a',
  'daca74c4-006f-49cc-a288-3faff56c4cc9',
  '48ec7145-649c-4ee6-9bff-afde3e46f91a',
  'a5843b9d-07ef-4738-9e3d-5c77ff0a9a75',
  '131634ab-dc68-4d20-9ffb-ddadf1544620',
  'd10a8f0e-8bdd-471d-872a-c512cf1a515a',
  '00880278-d128-4008-b72f-169239274233',
  '7bf277c8-8c52-4b90-9705-c8ea8792bebe',
  '01d24ae3-862d-44f0-87ac-3ca594a06fc3',
  '2bd6ea10-e683-4b50-a8d0-afcd21ce2b86',
  'f31f8658-5549-44e9-a736-59a0314c32d4',
  '5be74a37-8411-48ed-8288-1e34f8464d5e',
  'f2df3ab8-77c5-4f0b-8c70-7f4cf0659112',
  'ab247d65-ba52-4bce-96e9-6fe8b7cce664',
  'a9e26eb0-f3a7-46e3-8b85-fb2cb0221ce2'
];

const db = new Database(dbPath);
const marks = ids.map(() => '?').join(',');
const before = {
  profiles: db.prepare(`SELECT COUNT(*) AS c FROM profiles WHERE id IN (${marks})`).get(...ids).c,
  outbox: db.prepare(`SELECT COUNT(*) AS c FROM _user_outbox WHERE user_id IN (${marks})`).get(...ids).c,
  conflicts: db.prepare(`SELECT COUNT(*) AS c FROM _sync_conflicts WHERE record_id IN (${marks})`).get(...ids).c
};
db.transaction(() => {
  db.prepare(`DELETE FROM _user_outbox WHERE user_id IN (${marks})`).run(...ids);
  db.prepare(`DELETE FROM _sync_conflicts WHERE record_id IN (${marks})`).run(...ids);
  db.prepare(`DELETE FROM profiles WHERE id IN (${marks})`).run(...ids);
})();
const after = {
  profiles: db.prepare(`SELECT COUNT(*) AS c FROM profiles WHERE id IN (${marks})`).get(...ids).c,
  outbox: db.prepare(`SELECT COUNT(*) AS c FROM _user_outbox WHERE user_id IN (${marks})`).get(...ids).c,
  conflicts: db.prepare(`SELECT COUNT(*) AS c FROM _sync_conflicts WHERE record_id IN (${marks})`).get(...ids).c
};
console.log(JSON.stringify({ ids, before, after, logsRetained: db.prepare(`SELECT COUNT(*) AS c FROM _sync_log WHERE record_id IN (${marks})`).get(...ids).c }, null, 2));
db.close();
