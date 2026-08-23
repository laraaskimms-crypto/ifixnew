const Database = require('better-sqlite3');
const os = require('os');
const path = require('path');
const db = new Database(process.argv[2] || path.join(os.tmpdir(), 'pes-fresh', 'pos-local-v2.db'), { readonly: true });
const result = {
  suppliers: db.prepare('select id,name,balance from suppliers where _deleted=0').all(),
  purchases: db.prepare("select supplier_id,sum(total) purchases from purchases where _deleted=0 and status<>'cancelled' group by supplier_id").all(),
  payments: db.prepare('select supplier_id,sum(amount) payments from supplier_payments where _deleted=0 group by supplier_id').all(),
  paymentRows: db.prepare('select id,supplier_id,amount,method,note,txn_date,created_at from supplier_payments where _deleted=0 order by created_at').all()
};
console.log(JSON.stringify(result, null, 2));
db.close();
