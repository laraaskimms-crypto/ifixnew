const Database = require('better-sqlite3');
const db = new Database(process.argv[2], { readonly: true });
const profiles = db.prepare("select id, username, full_name, role, is_active, _sync_status, _dirty, _deleted, _last_error from profiles where lower(username) like 'sync_test_%' order by created_at").all();
const outbox = db.prepare("select user_id, operation, username, attempt_count, last_error from _user_outbox order by updated_at").all();
const logs = db.prepare("select table_name, record_id, operation, result, error_reason, attempt_count from _sync_log where table_name='profiles' order by id desc limit 20").all();
console.log(JSON.stringify({ profiles, outbox, logs }, null, 2));
db.close();
