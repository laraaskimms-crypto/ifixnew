global.WebSocket = require('ws');
const { createClient } = require('@supabase/supabase-js');
const c = createClient('https://mimhhoccklknmyazzzda.supabase.co', 'sb_publishable_i5Oosn1rj4Ojd_9Pk2wZMA_BGc7YdYR', { auth: { persistSession: false } });
c.auth.signInWithPassword({ email: 'e2e_bootstrap_ui_1786776581205@internal.pos', password: 'E2eBootstrapUi2026!' })
  .then(({ data, error }) => console.log(JSON.stringify({ ok: !!data.session, userId: data.user?.id || null, error: error?.message || null })))
  .catch((error) => console.error(error.stack || error));
