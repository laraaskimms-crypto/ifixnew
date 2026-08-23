const {
  SYSTEM_ID,
  SUPABASE_PROJECT_REF,
  USER_DATA_DIR,
  DISPLAY_NAME
} = require('./config');

function ensureIdentityTable(db) {
  db.exec(`
    create table if not exists _project_identity (
      singleton_id integer primary key check (singleton_id = 1),
      system_id text not null,
      project_ref text not null,
      user_data_dir text not null,
      display_name text not null,
      initialized_at text not null
    )
  `);
  // Additive column for the V36 reset-generation mechanism. SQLite's
  // ADD COLUMN has no IF NOT EXISTS on older bundled versions, so guard
  // with a pragma check instead of relying on that syntax.
  const cols = db.prepare('PRAGMA table_info(_project_identity)').all().map((c) => c.name);
  if (!cols.includes('reset_generation')) {
    db.exec('ALTER TABLE _project_identity ADD COLUMN reset_generation INTEGER NOT NULL DEFAULT 1');
  }
}

// Reads this device's last-known reset generation. A brand-new/never-set
// database is generation 1, matching the default on public.system_identity.
function getLocalResetGeneration(db) {
  ensureIdentityTable(db);
  const row = db.prepare('select reset_generation from _project_identity where singleton_id = 1').get();
  return Number(row?.reset_generation || 1);
}

function setLocalResetGeneration(db, generation) {
  ensureIdentityTable(db);
  db.prepare('update _project_identity set reset_generation = ? where singleton_id = 1').run(Number(generation));
}

function localBusinessRowCount(db) {
  return ['branches', 'categories', 'products', 'customers', 'sales', 'sale_items', 'inventory_movements', 'transactions']
    .reduce((total, table) => total + Number(db.prepare(`select count(*) as c from ${table}`).get()?.c || 0), 0);
}

function ensureLocalProjectIdentity(db) {
  ensureIdentityTable(db);
  let row = db.prepare('select * from _project_identity where singleton_id = 1').get();
  if (!row) {
    const profiles = Number(db.prepare('select count(*) as c from profiles').get()?.c || 0);
    const businessRows = localBusinessRowCount(db);
    // An untagged database containing business rows is not trusted. It must
    // never be auto-attached to this project because its ownership is unknown.
    if (businessRows > 0 || profiles > 1) {
      throw new Error('PROJECT_IDENTITY_MISSING_DB_NOT_TRUSTED');
    }
    const now = new Date().toISOString();
    db.prepare(`
      insert into _project_identity
        (singleton_id, system_id, project_ref, user_data_dir, display_name, initialized_at)
      values (1, ?, ?, ?, ?, ?)
    `).run(SYSTEM_ID, SUPABASE_PROJECT_REF, USER_DATA_DIR, DISPLAY_NAME, now);
    row = db.prepare('select * from _project_identity where singleton_id = 1').get();
  }
  assertIdentity(row);
  return row;
}

function getLocalProjectIdentity(db) {
  ensureIdentityTable(db);
  const row = db.prepare('select * from _project_identity where singleton_id = 1').get();
  if (!row) throw new Error('PROJECT_IDENTITY_MISSING');
  assertIdentity(row);
  return row;
}

function assertIdentity(row) {
  if (row.system_id !== SYSTEM_ID || row.project_ref !== SUPABASE_PROJECT_REF || row.user_data_dir !== USER_DATA_DIR) {
    throw new Error(`PROJECT_IDENTITY_MISMATCH local=${row.system_id}/${row.project_ref}/${row.user_data_dir} expected=${SYSTEM_ID}/${SUPABASE_PROJECT_REF}/${USER_DATA_DIR}`);
  }
}

module.exports = {
  ensureLocalProjectIdentity,
  getLocalProjectIdentity,
  assertIdentity,
  getLocalResetGeneration,
  setLocalResetGeneration
};
