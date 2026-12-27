-- =============================================================================
-- OpenTerminal Supabase Schema: User Accounts, Encrypted Cross-Device Sync &
-- Owner-Only Forced Updates (Paste & Run Once in Supabase Dashboard -> SQL Editor)
-- =============================================================================

-- 1. User Profiles + Encrypted API Key Vault + Layouts + Portfolio Cloud Sync
CREATE TABLE IF NOT EXISTS public.user_profiles (
    user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    email text NOT NULL,
    first_name text NOT NULL DEFAULT '',
    last_name text NOT NULL DEFAULT '',
    avatar_url text,
    is_admin boolean NOT NULL DEFAULT false,
    -- Client-side AES-256-GCM encrypted API keys (zero plaintext secrets stored in cloud)
    encrypted_keys_blob jsonb,
    -- Synced UI layouts, watchlists, ticker tape, custom panels, ratios & recent searches
    preferences jsonb NOT NULL DEFAULT '{}'::jsonb,
    -- Synced portfolio ledger ({ initialized, transactions: [...] })
    portfolio jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

-- 2. Singleton Global Release Policy (Powers $0 Forced Updates & Remote Required Keys)
CREATE TABLE IF NOT EXISTS public.app_releases (
    id text PRIMARY KEY DEFAULT 'production',
    min_required_version text NOT NULL DEFAULT '2.16.0',
    latest_version text NOT NULL DEFAULT '2.16.0',
    download_url text NOT NULL DEFAULT 'https://github.com/DamianAI1234/OpenTerminal/releases/latest/download/OpenTerminal-arm64.dmg',
    release_notes text NOT NULL DEFAULT 'OpenTerminal v2.16.0',
    required_keys jsonb NOT NULL DEFAULT jsonb_build_array(
        'FRED_API_KEY',
        'FINNHUB_API_KEY',
        'FMP_API_KEY',
        'ALPHA_VANTAGE_API_KEY',
        'MASSIVE_API_KEY',
        'NOAA_API_KEY',
        'SEC_USER_AGENT'
    ),
    required_ai_any_of jsonb NOT NULL DEFAULT jsonb_build_array(
        'GEMINI_API_KEY',
        'GROQ_API_KEY',
        'OPENAI_API_KEY',
        'ANTHROPIC_API_KEY',
        'OLLAMA_MODEL'
    ),
    updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.app_releases (id, min_required_version, latest_version)
VALUES ('production', '2.16.0', '2.16.0')
ON CONFLICT (id) DO NOTHING;

-- 3. Enable Strict Row Level Security (RLS)
ALTER TABLE public.user_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_releases ENABLE ROW LEVEL SECURITY;

-- 4. Prevent any client from self-promoting is_admin = true
CREATE OR REPLACE FUNCTION public.prevent_admin_self_escalation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    -- Allow postgres/supabase_admin/service_role (SQL Editor) to set is_admin freely
    IF current_user IN ('postgres', 'supabase_admin', 'service_role') THEN
        RETURN NEW;
    END IF;
    IF TG_OP = 'INSERT' THEN
        NEW.is_admin := false;
    ELSIF TG_OP = 'UPDATE' THEN
        NEW.is_admin := OLD.is_admin;
    END IF;
    NEW.updated_at := now();
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_admin_self_escalation ON public.user_profiles;
CREATE TRIGGER trg_prevent_admin_self_escalation
    BEFORE INSERT OR UPDATE ON public.user_profiles
    FOR EACH ROW EXECUTE FUNCTION public.prevent_admin_self_escalation();

-- 5. Auto-create a user_profiles row whenever a new user signs up via Supabase Auth
CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    INSERT INTO public.user_profiles (user_id, email, first_name, last_name)
    VALUES (
        NEW.id,
        COALESCE(NEW.email, ''),
        COALESCE(NEW.raw_user_meta_data->>'first_name', ''),
        COALESCE(NEW.raw_user_meta_data->>'last_name', '')
    )
    ON CONFLICT (user_id) DO NOTHING;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
    AFTER INSERT ON auth.users
    FOR EACH ROW EXECUTE FUNCTION public.handle_new_auth_user();

-- 6. Strict Per-User RLS Policies on user_profiles (Users can ONLY access their own row)
DROP POLICY IF EXISTS "Users read own profile" ON public.user_profiles;
CREATE POLICY "Users read own profile"
    ON public.user_profiles FOR SELECT
    TO authenticated
    USING ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "Users insert own profile" ON public.user_profiles;
CREATE POLICY "Users insert own profile"
    ON public.user_profiles FOR INSERT
    TO authenticated
    WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "Users update own profile" ON public.user_profiles;
CREATE POLICY "Users update own profile"
    ON public.user_profiles FOR UPDATE
    TO authenticated
    USING ((SELECT auth.uid()) = user_id)
    WITH CHECK ((SELECT auth.uid()) = user_id);

-- 7. Strict RLS Policies on app_releases (Everyone can READ version gate; ONLY Admin can WRITE)
DROP POLICY IF EXISTS "Public read release policy" ON public.app_releases;
CREATE POLICY "Public read release policy"
    ON public.app_releases FOR SELECT
    TO anon, authenticated
    USING (true);

DROP POLICY IF EXISTS "Admin update release policy" ON public.app_releases;
CREATE POLICY "Admin update release policy"
    ON public.app_releases FOR UPDATE
    TO authenticated
    USING (
        EXISTS (
            SELECT 1 FROM public.user_profiles p
            WHERE p.user_id = (SELECT auth.uid()) AND p.is_admin = true
        )
    )
    WITH CHECK (
        EXISTS (
            SELECT 1 FROM public.user_profiles p
            WHERE p.user_id = (SELECT auth.uid()) AND p.is_admin = true
        )
    );

DROP POLICY IF EXISTS "Admin insert release policy" ON public.app_releases;
CREATE POLICY "Admin insert release policy"
    ON public.app_releases FOR INSERT
    TO authenticated
    WITH CHECK (
        EXISTS (
            SELECT 1 FROM public.user_profiles p
            WHERE p.user_id = (SELECT auth.uid()) AND p.is_admin = true
        )
    );

-- Explicit table privileges for PostgREST roles
GRANT USAGE ON SCHEMA public TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.user_profiles TO authenticated;
GRANT SELECT ON public.app_releases TO anon, authenticated;
GRANT INSERT, UPDATE ON public.app_releases TO authenticated;
REVOKE ALL ON FUNCTION public.handle_new_auth_user() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.prevent_admin_self_escalation() FROM PUBLIC, anon, authenticated;

-- 8. Shared Public SEC 10-K / 10-Q Footnote Intelligence Cache
-- SEC filings are public and immutable once filed, so the first user who generates
-- a filing's AI summary shares it instantaneously ($0 repeat cost) with all users.
CREATE TABLE IF NOT EXISTS public.sec_footnote_cache (
    cache_key text PRIMARY KEY,
    symbol text NOT NULL,
    cik text NOT NULL,
    accession_number text NOT NULL,
    form_type text NOT NULL,
    filing_date text NOT NULL DEFAULT '',
    report_date text NOT NULL DEFAULT '',
    schema_version integer NOT NULL DEFAULT 1,
    provider text NOT NULL DEFAULT 'AI',
    model text NOT NULL DEFAULT '',
    payload jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sec_footnote_cache_symbol ON public.sec_footnote_cache (symbol);
CREATE INDEX IF NOT EXISTS idx_sec_footnote_cache_cik_acc ON public.sec_footnote_cache (cik, accession_number);

ALTER TABLE public.sec_footnote_cache ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public read sec footnote cache" ON public.sec_footnote_cache;
CREATE POLICY "Public read sec footnote cache"
    ON public.sec_footnote_cache FOR SELECT
    TO anon, authenticated
    USING (true);

DROP POLICY IF EXISTS "Authenticated insert sec footnote cache" ON public.sec_footnote_cache;
CREATE POLICY "Authenticated insert sec footnote cache"
    ON public.sec_footnote_cache FOR INSERT
    TO authenticated
    WITH CHECK (
        schema_version >= 1
        AND char_length(accession_number) >= 6
        AND char_length(symbol) BETWEEN 1 AND 16
        AND jsonb_typeof(payload) = 'object'
    );

DROP POLICY IF EXISTS "Authenticated update sec footnote cache" ON public.sec_footnote_cache;
CREATE POLICY "Authenticated update sec footnote cache"
    ON public.sec_footnote_cache FOR UPDATE
    TO authenticated
    USING (true)
    WITH CHECK (
        schema_version >= 1
        AND char_length(accession_number) >= 6
        AND char_length(symbol) BETWEEN 1 AND 16
        AND jsonb_typeof(payload) = 'object'
    );

GRANT SELECT ON public.sec_footnote_cache TO anon, authenticated;
GRANT INSERT, UPDATE ON public.sec_footnote_cache TO authenticated;

-- =============================================================================
-- AFTER you sign up in OpenTerminal with your own email, run this ONE line in
-- Supabase SQL Editor to unlock your private Owner Dev Mode:
--
--   UPDATE public.user_profiles SET is_admin = true WHERE email = 'YOUR_EMAIL_HERE';
-- =============================================================================
