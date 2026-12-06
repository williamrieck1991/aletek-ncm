// Cloud sync project (Supabase, shared with the Compliance tool; this app uses its own table and bucket).
// The publishable key is meant to be public: access is controlled by the user's sign-in, row-level security
// (docs/supabase-setup.sql) and sign-ups being switched off. Never put a service_role / secret key here.
export const CLOUD = {
  url: 'https://kelykmqzfajgzfogtkua.supabase.co',
  anonKey: 'sb_publishable_pkBX2jjs4tNWPzApAYIRBw_WBufmRaN',
};
