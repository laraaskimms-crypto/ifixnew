const Database = require('better-sqlite3');

const paths = process.argv.slice(2);
for (const dbPath of paths) {
  try {
    const db = new Database(dbPath, { readonly: true, fileMustExist: true });
    const get = (sql) => {
      try { return db.prepare(sql).all(); }
      catch (error) { return [{ error: error.message }]; }
    };
    console.log(JSON.stringify({
      path: dbPath,
      integrity: get('pragma integrity_check'),
      branches: get('select id,name from branches limit 20'),
      products: get('select id,name,branch_id,price from products limit 20'),
      profiles: get('select id,username,full_name,role,branch_id from profiles limit 20'),
      counts: {
        branches: get('select count(*) c from branches')[0]?.c,
        products: get('select count(*) c from products')[0]?.c,
        profiles: get('select count(*) c from profiles')[0]?.c,
        sales: get('select count(*) c from sales')[0]?.c,
        inventory_movements: get('select count(*) c from inventory_movements')[0]?.c
      }
    }, null, 2));
    db.close();
  } catch (error) {
    console.log(JSON.stringify({ path: dbPath, error: error.message }));
  }
}
