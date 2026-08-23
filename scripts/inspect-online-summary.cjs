const Database = require('better-sqlite3');
const db = new Database(process.argv[2], { readonly: true });
const result = {
  integrity: db.prepare('pragma integrity_check').get(),
  runtimeProfile: db.prepare("select id,username,role,branch_id,is_active,_sync_status,_dirty,_deleted from profiles where username='sync_runtime_20260815_110800'").get() || null,
  branchCount: db.prepare('select count(*) as c from branches where _deleted=0').get().c,
  productCount: db.prepare('select count(*) as c from products where _deleted=0').get().c,
  saleCount: db.prepare('select count(*) as c from sales where _deleted=0').get().c,
  movementCount: db.prepare('select count(*) as c from inventory_movements where _deleted=0').get().c,
  pending: db.prepare("select count(*) as c from profiles where _sync_status in ('pending','failed','conflict') or _dirty=1").get().c,
  outbox: db.prepare('select count(*) as c from _user_outbox').get().c,
  conflicts: db.prepare('select count(*) as c from _sync_conflicts').get().c,
  coffeeBranches: db.prepare("select count(*) as c from branches where lower(name) like '%coffee%'").get().c,
  coffeeProducts: db.prepare("select count(*) as c from products where lower(name) like '%coffee%'").get().c
};
console.log(JSON.stringify(result, null, 2));
db.close();
