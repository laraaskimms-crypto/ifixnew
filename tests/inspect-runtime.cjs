const path = require('path');
console.log('INSPECT_START', process.argv);
const fs = require('fs');
fs.writeFileSync(path.join(__dirname, 'inspect-marker.txt'), `started ${new Date().toISOString()} argv=${JSON.stringify(process.argv)}`);
const Database = require('better-sqlite3');
const dbPath = process.argv[2];
const db = new Database(dbPath, { readonly: true });
for (const table of ['profiles','branches','products','sales','sale_items','inventory_movements','_user_outbox','_sync_conflicts','_sync_log']) {
  try {
    const count = db.prepare(`select count(*) as c from ${table}`).get().c;
    const rows = db.prepare(`select * from ${table} limit 20`).all().map((row) => {
      const safe = { ...row };
      delete safe.password_hash;
      delete safe.password_encrypted;
      return safe;
    });
    console.log(`TABLE ${table} COUNT=${count}`);
    console.log(JSON.stringify(rows));
  } catch (error) {
    console.log(`TABLE ${table} ERROR=${error.message}`);
  }
}
db.close();
console.log('INSPECT_DONE');
