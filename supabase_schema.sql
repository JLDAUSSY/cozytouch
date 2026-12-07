-- Exécuter ce script dans l'éditeur SQL de votre projet Supabase (SQL Editor > New query)

-- 1. Tableau historique des températures (une ligne par relevé à 23h)
CREATE TABLE IF NOT EXISTS public.temperature_logs (
    id BIGSERIAL PRIMARY KEY,
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ch_a_la_mee DOUBLE PRECISION,
    ch_legende_hirondelles DOUBLE PRECISION,
    rdc_ch_verger DOUBLE PRECISION,
    rdc_cuisine DOUBLE PRECISION,
    tempo_color TEXT,
    action_taken TEXT
);

CREATE INDEX IF NOT EXISTS idx_temperature_logs_recorded_at
    ON public.temperature_logs (recorded_at DESC);

-- 2. Sauvegarde de la configuration et de l'état (survit aux redémarrages Render)
CREATE TABLE IF NOT EXISTS public.app_state (
    id INTEGER PRIMARY KEY,
    data JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
