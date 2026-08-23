const SUPABASE_URL = 'https://mimhhoccklknmyazzzda.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_i5Oosn1rj4Ojd_9Pk2wZMA_BGc7YdYR';
const SUPABASE_PROJECT_REF = new URL(SUPABASE_URL).hostname.split('.')[0];

// Project identity is fixed to this application and the configured Supabase project.
const SYSTEM_ID = 'pes';
const DISPLAY_NAME = 'الراشد للأنظمة';
const USER_DATA_DIR='pes-mimhhoccklknmyazzzda';
const APP_ID = 'com.rashed.systems.pos';
const DB_FILE = 'pos-local-v2.db';

module.exports = {
  SUPABASE_URL,
  SUPABASE_ANON_KEY,
  SUPABASE_PROJECT_REF,
  SYSTEM_ID,
  DISPLAY_NAME,
  USER_DATA_DIR,
  DB_FILE,
  APP_ID
};
