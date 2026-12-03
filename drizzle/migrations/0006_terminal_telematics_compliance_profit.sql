-- 0006: terminal operations, telematics API connections, HOS, compliance, per-load profitability.
-- All tables are company-scoped (company_id = current_company_id()) with RLS.
-- Reads: any staff. Writes: dispatcher/admin (money tables also allow billing).

-- ---------------------------------------------------------------------------
-- Helper: standard company RLS + triggers for a table.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._apply_company_rls(p_table text, p_money boolean DEFAULT false)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE write_check text;
BEGIN
  write_check := CASE WHEN p_money
    THEN '(public.is_dispatcher_or_admin() OR public.current_user_has_any_role(ARRAY[''billing'']::public.app_role[]))'
    ELSE 'public.is_dispatcher_or_admin()' END;
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO authenticated', p_table);
  EXECUTE format('GRANT ALL ON public.%I TO service_role', p_table);
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', p_table);
  EXECUTE format('DROP POLICY IF EXISTS "company read" ON public.%I', p_table);
  EXECUTE format('CREATE POLICY "company read" ON public.%I FOR SELECT TO authenticated USING (company_id = public.current_company_id() AND public.is_staff())', p_table);
  EXECUTE format('DROP POLICY IF EXISTS "company write" ON public.%I', p_table);
  EXECUTE format('CREATE POLICY "company write" ON public.%I FOR ALL TO authenticated USING (company_id = public.current_company_id() AND %s) WITH CHECK (company_id = public.current_company_id() AND %s)', p_table, write_check, write_check);
  EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', p_table || '_prevent_company_change', p_table);
  EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.prevent_company_change()', p_table || '_prevent_company_change', p_table);
END; $$;
REVOKE ALL ON FUNCTION public._apply_company_rls(text, boolean) FROM PUBLIC, anon, authenticated;

-- ===========================================================================
-- 1. TERMINALS
-- ===========================================================================
CREATE TABLE IF NOT EXISTS public.terminals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL DEFAULT public.current_company_id() REFERENCES public.companies(id) ON DELETE CASCADE,
  code text NOT NULL, name text NOT NULL, port text,
  address_line text, city text, region text, postal_code text,
  latitude double precision, longitude double precision,
  gate_hours text,
  appointment_required boolean NOT NULL DEFAULT true,
  provider text NOT NULL DEFAULT 'manual',          -- manual | webhook | emodal | navis | tideworks | other
  active boolean NOT NULL DEFAULT true,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, code)
);
SELECT public._apply_company_rls('terminals');
DROP TRIGGER IF EXISTS terminals_updated ON public.terminals;
CREATE TRIGGER terminals_updated BEFORE UPDATE ON public.terminals FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.terminal_appointments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL DEFAULT public.current_company_id() REFERENCES public.companies(id) ON DELETE CASCADE,
  terminal_id uuid NOT NULL REFERENCES public.terminals(id) ON DELETE RESTRICT,
  container_id uuid, container_number text NOT NULL,
  move_type text NOT NULL CHECK (move_type IN ('PICKUP_FULL','RETURN_EMPTY','PICKUP_EMPTY','DROP_FULL')),
  window_start timestamptz NOT NULL, window_end timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'REQUESTED' CHECK (status IN ('REQUESTED','CONFIRMED','COMPLETED','CANCELLED','MISSED','RESCHEDULED')),
  confirmation_number text, driver_id uuid, tractor_id uuid, truck_plate text,
  rescheduled_from_id uuid REFERENCES public.terminal_appointments(id),
  notes text, source text NOT NULL DEFAULT 'manual',
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (window_end > window_start)
);
CREATE INDEX IF NOT EXISTS terminal_appt_idx ON public.terminal_appointments(company_id, window_start);
CREATE INDEX IF NOT EXISTS terminal_appt_container_idx ON public.terminal_appointments(company_id, container_number);
SELECT public._apply_company_rls('terminal_appointments');
DROP TRIGGER IF EXISTS terminal_appt_updated ON public.terminal_appointments;
CREATE TRIGGER terminal_appt_updated BEFORE UPDATE ON public.terminal_appointments FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- One live row per container: vessel, discharge, availability, holds, LFD, empty return.
CREATE TABLE IF NOT EXISTS public.container_availability (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL DEFAULT public.current_company_id() REFERENCES public.companies(id) ON DELETE CASCADE,
  container_id uuid, container_number text NOT NULL,
  terminal_id uuid REFERENCES public.terminals(id) ON DELETE SET NULL,
  steamship_line text, size text,
  vessel_name text, voyage text,
  vessel_eta timestamptz, vessel_arrived_at timestamptz, discharged_at timestamptz,
  available boolean NOT NULL DEFAULT false,
  available_at timestamptz,
  holds jsonb NOT NULL DEFAULT '[]'::jsonb,         -- [{type:'CUSTOMS',active:true,note:''}]
  last_free_day date, lfd_source text,              -- 'terminal' | 'manual' | 'computed'
  per_diem_start_date date,
  empty_return_location_id uuid,
  return_instructions text,
  last_synced_at timestamptz, source text NOT NULL DEFAULT 'manual',
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, container_number)
);
SELECT public._apply_company_rls('container_availability');
DROP TRIGGER IF EXISTS container_availability_updated ON public.container_availability;
CREATE TRIGGER container_availability_updated BEFORE UPDATE ON public.container_availability FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Append-only history of availability/vessel/LFD changes (what changed, when, from where).
CREATE TABLE IF NOT EXISTS public.container_availability_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL DEFAULT public.current_company_id() REFERENCES public.companies(id) ON DELETE CASCADE,
  container_number text NOT NULL,
  event_type text NOT NULL,   -- VESSEL_ARRIVED | DISCHARGED | AVAILABLE | UNAVAILABLE | HOLD_ADDED | HOLD_RELEASED | LFD_CHANGED
  old_value text, new_value text, source text NOT NULL DEFAULT 'manual',
  occurred_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS cae_idx ON public.container_availability_events(company_id, container_number, occurred_at DESC);
SELECT public._apply_company_rls('container_availability_events');

CREATE TABLE IF NOT EXISTS public.terminal_gate_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL DEFAULT public.current_company_id() REFERENCES public.companies(id) ON DELETE CASCADE,
  terminal_id uuid REFERENCES public.terminals(id) ON DELETE SET NULL,
  container_number text NOT NULL, container_id uuid,
  event_type text NOT NULL CHECK (event_type IN ('INGATE','OUTGATE')),
  occurred_at timestamptz NOT NULL,
  truck_plate text, chassis_number text, driver_id uuid, appointment_id uuid,
  source text NOT NULL DEFAULT 'manual', dedupe_key text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS gate_events_dedupe ON public.terminal_gate_events(company_id, dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS gate_events_idx ON public.terminal_gate_events(company_id, container_number, occurred_at DESC);
SELECT public._apply_company_rls('terminal_gate_events');

CREATE TABLE IF NOT EXISTS public.empty_return_locations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL DEFAULT public.current_company_id() REFERENCES public.companies(id) ON DELETE CASCADE,
  steamship_line text, terminal_id uuid REFERENCES public.terminals(id) ON DELETE SET NULL,
  name text NOT NULL, address text, latitude double precision, longitude double precision,
  hours text, instructions text, requires_appointment boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
SELECT public._apply_company_rls('empty_return_locations');
DROP TRIGGER IF EXISTS empty_return_updated ON public.empty_return_locations;
CREATE TRIGGER empty_return_updated BEFORE UPDATE ON public.empty_return_locations FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Equipment Interchange Receipts.
CREATE TABLE IF NOT EXISTS public.eir_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL DEFAULT public.current_company_id() REFERENCES public.companies(id) ON DELETE CASCADE,
  terminal_id uuid REFERENCES public.terminals(id) ON DELETE SET NULL,
  container_number text NOT NULL, container_id uuid, load_id uuid,
  interchange_type text NOT NULL CHECK (interchange_type IN ('OUT','IN')),
  eir_number text, issued_at timestamptz NOT NULL DEFAULT now(),
  seal_number text, chassis_number text, truck_plate text, driver_id uuid,
  condition text NOT NULL DEFAULT 'OK' CHECK (condition IN ('OK','DAMAGED')),
  damage_notes text,
  document_path text,                                  -- storage path in the load-documents bucket
  captured_by uuid DEFAULT auth.uid(), source text NOT NULL DEFAULT 'manual',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS eir_idx ON public.eir_records(company_id, container_number, issued_at DESC);
SELECT public._apply_company_rls('eir_records');

CREATE TABLE IF NOT EXISTS public.terminal_restrictions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL DEFAULT public.current_company_id() REFERENCES public.companies(id) ON DELETE CASCADE,
  terminal_id uuid REFERENCES public.terminals(id) ON DELETE CASCADE,   -- NULL = every terminal
  kind text NOT NULL CHECK (kind IN ('CLOSURE','HOLIDAY','WEATHER','GATE_RESTRICTION','EQUIPMENT_RESTRICTION','OTHER')),
  title text NOT NULL, details text,
  starts_at timestamptz NOT NULL, ends_at timestamptz,
  affects text[] NOT NULL DEFAULT ARRAY['PICKUP','RETURN']::text[],
  severity text NOT NULL DEFAULT 'WARNING' CHECK (severity IN ('INFO','WARNING','BLOCKING')),
  source text NOT NULL DEFAULT 'manual',
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS term_restr_idx ON public.terminal_restrictions(company_id, starts_at);
SELECT public._apply_company_rls('terminal_restrictions');
DROP TRIGGER IF EXISTS term_restr_updated ON public.terminal_restrictions;
CREATE TRIGGER term_restr_updated BEFORE UPDATE ON public.terminal_restrictions FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Demurrage (terminal) and per-diem (steamship line) tariffs. Tiers: [{"from_day":1,"to_day":4,"rate":150}, ...]
CREATE TABLE IF NOT EXISTS public.demurrage_tariffs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL DEFAULT public.current_company_id() REFERENCES public.companies(id) ON DELETE CASCADE,
  charge_type text NOT NULL CHECK (charge_type IN ('DEMURRAGE','PER_DIEM')),
  steamship_line text, terminal_id uuid REFERENCES public.terminals(id) ON DELETE CASCADE,
  free_days integer NOT NULL DEFAULT 0,
  day_basis text NOT NULL DEFAULT 'CALENDAR' CHECK (day_basis IN ('CALENDAR','WORKING')),
  tiers jsonb NOT NULL DEFAULT '[]'::jsonb,
  bill_to_customer boolean NOT NULL DEFAULT true,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
SELECT public._apply_company_rls('demurrage_tariffs', true);
DROP TRIGGER IF EXISTS demurrage_tariffs_updated ON public.demurrage_tariffs;
CREATE TRIGGER demurrage_tariffs_updated BEFORE UPDATE ON public.demurrage_tariffs FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.container_alert_state (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL DEFAULT public.current_company_id() REFERENCES public.companies(id) ON DELETE CASCADE,
  container_number text NOT NULL, alert_key text NOT NULL,
  raised_at timestamptz NOT NULL DEFAULT now(), resolved_at timestamptz,
  UNIQUE (company_id, container_number, alert_key)
);
SELECT public._apply_company_rls('container_alert_state');

-- ===========================================================================
-- 2. TELEMATICS (Motive / Samsara / Geotab)
-- ===========================================================================
CREATE TABLE IF NOT EXISTS public.telematics_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL DEFAULT public.current_company_id() REFERENCES public.companies(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('motive','samsara','geotab')),
  label text, status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','CONNECTED','ERROR','DISABLED')),
  geotab_database text, geotab_server text,          -- Geotab only (non-secret)
  account_name text,
  sync_locations boolean NOT NULL DEFAULT true, sync_hos boolean NOT NULL DEFAULT true,
  last_synced_at timestamptz, last_error text,
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, provider)
);
SELECT public._apply_company_rls('telematics_connections');
DROP TRIGGER IF EXISTS telematics_conn_updated ON public.telematics_connections;
CREATE TRIGGER telematics_conn_updated BEFORE UPDATE ON public.telematics_connections FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Secrets live in their own table with NO client grants. Values are AES-GCM encrypted by the server
-- (TELEMATICS_ENC_KEY) before they are written; only the service role can read the table.
CREATE TABLE IF NOT EXISTS public.telematics_credentials (
  connection_id uuid PRIMARY KEY REFERENCES public.telematics_connections(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  secret_encrypted text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.telematics_credentials ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.telematics_credentials FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.telematics_credentials TO service_role;

-- Live position cache + mapping to our own drivers / tractors / trailers.
CREATE TABLE IF NOT EXISTS public.telematics_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL DEFAULT public.current_company_id() REFERENCES public.companies(id) ON DELETE CASCADE,
  connection_id uuid NOT NULL REFERENCES public.telematics_connections(id) ON DELETE CASCADE,
  provider text NOT NULL, kind text NOT NULL CHECK (kind IN ('tractor','trailer','driver')),
  external_id text NOT NULL, name text,
  driver_id uuid, tractor_id uuid, trailer_number text,
  last_latitude double precision, last_longitude double precision,
  last_speed_mph numeric, last_heading_deg numeric, last_odometer_miles numeric,
  last_located_at timestamptz, last_address text,
  paired_driver_external_id text,                    -- tractor -> currently logged-in driver
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (connection_id, kind, external_id)
);
CREATE INDEX IF NOT EXISTS telematics_assets_company_idx ON public.telematics_assets(company_id, kind);
SELECT public._apply_company_rls('telematics_assets');
DROP TRIGGER IF EXISTS telematics_assets_updated ON public.telematics_assets;
CREATE TRIGGER telematics_assets_updated BEFORE UPDATE ON public.telematics_assets FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Latest HOS clocks per driver (provider-reported or computed from duty events).
CREATE TABLE IF NOT EXISTS public.driver_hos_status (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL DEFAULT public.current_company_id() REFERENCES public.companies(id) ON DELETE CASCADE,
  driver_id uuid NOT NULL, connection_id uuid REFERENCES public.telematics_connections(id) ON DELETE SET NULL,
  duty_status text NOT NULL DEFAULT 'OFF_DUTY' CHECK (duty_status IN ('OFF_DUTY','SLEEPER','DRIVING','ON_DUTY','PERSONAL_CONVEYANCE','YARD_MOVE')),
  drive_remaining_min integer, shift_remaining_min integer, cycle_remaining_min integer,
  break_due_in_min integer, time_in_current_status_min integer,
  violations jsonb NOT NULL DEFAULT '[]'::jsonb,
  source text NOT NULL DEFAULT 'provider' CHECK (source IN ('provider','computed','manual')),
  as_of timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, driver_id)
);
SELECT public._apply_company_rls('driver_hos_status');

-- Duty-status segments (from provider logs, or entered manually) used to compute clocks ourselves.
CREATE TABLE IF NOT EXISTS public.hos_duty_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL DEFAULT public.current_company_id() REFERENCES public.companies(id) ON DELETE CASCADE,
  driver_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('OFF_DUTY','SLEEPER','DRIVING','ON_DUTY','PERSONAL_CONVEYANCE','YARD_MOVE')),
  started_at timestamptz NOT NULL, ended_at timestamptz,
  source text NOT NULL DEFAULT 'manual', external_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS hos_events_ext ON public.hos_duty_events(company_id, source, external_id) WHERE external_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS hos_events_driver ON public.hos_duty_events(company_id, driver_id, started_at DESC);
SELECT public._apply_company_rls('hos_duty_events');

-- Geofence arrival/departure visits (drives automatic detention timing).
CREATE TABLE IF NOT EXISTS public.geofence_visits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL DEFAULT public.current_company_id() REFERENCES public.companies(id) ON DELETE CASCADE,
  geofence_id uuid NOT NULL REFERENCES public.geofences(id) ON DELETE CASCADE,
  load_id uuid, external_id text NOT NULL, asset_kind text,
  arrived_at timestamptz NOT NULL, departed_at timestamptz,
  dwell_minutes integer GENERATED ALWAYS AS (
    CASE WHEN departed_at IS NULL THEN NULL ELSE (EXTRACT(EPOCH FROM (departed_at - arrived_at)) / 60)::integer END) STORED,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS geofence_visits_open ON public.geofence_visits(company_id, external_id) WHERE departed_at IS NULL;
SELECT public._apply_company_rls('geofence_visits');

-- ===========================================================================
-- 3. COMPLIANCE & MAINTENANCE
-- ===========================================================================
ALTER TABLE public.tractors ADD COLUMN IF NOT EXISTS odometer_miles numeric;
ALTER TABLE public.tractors ADD COLUMN IF NOT EXISTS odometer_at timestamptz;

CREATE TABLE IF NOT EXISTS public.compliance_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL DEFAULT public.current_company_id() REFERENCES public.companies(id) ON DELETE CASCADE,
  subject_type text NOT NULL CHECK (subject_type IN ('driver','tractor','trailer','company')),
  subject_id uuid,                                    -- NULL only for subject_type = 'company'
  doc_type text NOT NULL CHECK (doc_type IN (
    'DQ_APPLICATION','MVR','PSP','ROAD_TEST','DRUG_TEST','ANNUAL_REVIEW','CDL','MEDICAL_CERT','TWIC',
    'REGISTRATION','INSURANCE','ANNUAL_INSPECTION','IFTA','IRP','LEASE','OTHER')),
  doc_number text, issuer text, issued_at date, expires_at date,
  remind_days_before integer NOT NULL DEFAULT 30,
  storage_path text, notes text,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((subject_type = 'company') OR subject_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS compliance_docs_idx ON public.compliance_documents(company_id, subject_type, subject_id);
CREATE INDEX IF NOT EXISTS compliance_docs_exp_idx ON public.compliance_documents(company_id, expires_at);
SELECT public._apply_company_rls('compliance_documents');
DROP TRIGGER IF EXISTS compliance_docs_updated ON public.compliance_documents;
CREATE TRIGGER compliance_docs_updated BEFORE UPDATE ON public.compliance_documents FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.maintenance_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL DEFAULT public.current_company_id() REFERENCES public.companies(id) ON DELETE CASCADE,
  asset_type text NOT NULL CHECK (asset_type IN ('tractor','trailer')),
  asset_id uuid NOT NULL,
  task text NOT NULL,
  interval_days integer, interval_miles integer,
  last_done_at date, last_done_miles numeric,
  remind_days_before integer NOT NULL DEFAULT 14, remind_miles_before integer NOT NULL DEFAULT 1000,
  active boolean NOT NULL DEFAULT true, notes text,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (interval_days IS NOT NULL OR interval_miles IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS maint_sched_idx ON public.maintenance_schedules(company_id, asset_type, asset_id);
SELECT public._apply_company_rls('maintenance_schedules');
DROP TRIGGER IF EXISTS maint_sched_updated ON public.maintenance_schedules;
CREATE TRIGGER maint_sched_updated BEFORE UPDATE ON public.maintenance_schedules FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.maintenance_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL DEFAULT public.current_company_id() REFERENCES public.companies(id) ON DELETE CASCADE,
  schedule_id uuid REFERENCES public.maintenance_schedules(id) ON DELETE SET NULL,
  asset_type text NOT NULL, asset_id uuid NOT NULL,
  performed_at date NOT NULL DEFAULT current_date, odometer_miles numeric,
  vendor text, cost numeric(12,2), notes text,
  created_at timestamptz NOT NULL DEFAULT now()
);
SELECT public._apply_company_rls('maintenance_records', true);

-- Completing a task rolls the schedule forward.
CREATE OR REPLACE FUNCTION public.maintenance_record_roll_forward()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NEW.schedule_id IS NOT NULL THEN
    UPDATE public.maintenance_schedules
       SET last_done_at = NEW.performed_at, last_done_miles = COALESCE(NEW.odometer_miles, last_done_miles)
     WHERE id = NEW.schedule_id AND company_id = NEW.company_id;
  END IF;
  RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION public.maintenance_record_roll_forward() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS maintenance_records_roll ON public.maintenance_records;
CREATE TRIGGER maintenance_records_roll AFTER INSERT ON public.maintenance_records
  FOR EACH ROW EXECUTE FUNCTION public.maintenance_record_roll_forward();

-- ===========================================================================
-- 4. PER-LOAD FINANCIALS
-- ===========================================================================
-- One ledger row per charge on a load. cost_amount = what WE pay; bill_amount = what we charge the customer.
CREATE TABLE IF NOT EXISTS public.load_charges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL DEFAULT public.current_company_id() REFERENCES public.companies(id) ON DELETE CASCADE,
  load_id uuid NOT NULL REFERENCES public.trailer_loads(id) ON DELETE CASCADE,
  charge_type text NOT NULL CHECK (charge_type IN
    ('CHASSIS','DETENTION','DEMURRAGE','PER_DIEM','LAYOVER','BOBTAIL','STORAGE','FUEL','TOLL','DRIVER_PAY','OTHER')),
  description text,
  quantity numeric(12,3), unit text,                  -- e.g. 3.5 HOUR
  unit_cost numeric(12,4), unit_bill numeric(12,4),
  cost_amount numeric(12,2) NOT NULL DEFAULT 0,
  bill_amount numeric(12,2) NOT NULL DEFAULT 0,
  billed boolean NOT NULL DEFAULT false, invoice_id uuid,
  source text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','auto')),
  auto_key text,                                      -- idempotency key for auto-generated rows
  period_start timestamptz, period_end timestamptz, notes text,
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (cost_amount >= 0 AND bill_amount >= 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS load_charges_auto_key ON public.load_charges(company_id, auto_key) WHERE auto_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS load_charges_load_idx ON public.load_charges(company_id, load_id);
SELECT public._apply_company_rls('load_charges', true);
DROP TRIGGER IF EXISTS load_charges_updated ON public.load_charges;
CREATE TRIGGER load_charges_updated BEFORE UPDATE ON public.load_charges FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Customer accessorial tariff: how each charge type is priced (optionally per customer).
CREATE TABLE IF NOT EXISTS public.accessorial_rate_cards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL DEFAULT public.current_company_id() REFERENCES public.companies(id) ON DELETE CASCADE,
  client_id uuid,                                     -- NULL = default for all customers
  charge_type text NOT NULL CHECK (charge_type IN ('CHASSIS','DETENTION','LAYOVER','BOBTAIL','STORAGE')),
  unit text NOT NULL CHECK (unit IN ('HOUR','DAY','FLAT')),
  free_minutes integer NOT NULL DEFAULT 0,            -- detention free time; storage free days = free_minutes/1440
  bill_rate numeric(12,2) NOT NULL DEFAULT 0, cost_rate numeric(12,2) NOT NULL DEFAULT 0,
  min_charge numeric(12,2) NOT NULL DEFAULT 0, max_charge numeric(12,2),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (company_id, client_id, charge_type)
);
SELECT public._apply_company_rls('accessorial_rate_cards', true);
DROP TRIGGER IF EXISTS acc_rate_cards_updated ON public.accessorial_rate_cards;
CREATE TRIGGER acc_rate_cards_updated BEFORE UPDATE ON public.accessorial_rate_cards FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.trailer_loads ADD COLUMN IF NOT EXISTS miles numeric;

-- Per-load P&L. security_invoker so the caller's RLS applies to the underlying tables.
CREATE OR REPLACE VIEW public.load_profitability_v WITH (security_invoker = true) AS
SELECT
  l.id AS load_id, l.company_id, l.client_id, l.status,
  COALESCE(l.customer_rate, 0)::numeric(12,2)           AS customer_rate,
  COALESCE(l.fuel_surcharge_amount, 0)::numeric(12,2)   AS fuel_surcharge,
  COALESCE(l.carrier_pay, 0)::numeric(12,2)             AS carrier_cost,
  COALESCE(SUM(c.bill_amount), 0)::numeric(12,2)        AS accessorial_revenue,
  COALESCE(SUM(c.cost_amount), 0)::numeric(12,2)        AS accessorial_cost,
  COALESCE(SUM(c.bill_amount) FILTER (WHERE NOT c.billed AND c.bill_amount > 0), 0)::numeric(12,2) AS unbilled_amount,
  COUNT(*) FILTER (WHERE NOT c.billed AND c.bill_amount > 0) AS unbilled_count
FROM public.trailer_loads l
LEFT JOIN public.load_charges c ON c.load_id = l.id AND c.company_id = l.company_id
GROUP BY l.id;
GRANT SELECT ON public.load_profitability_v TO authenticated, service_role;

-- Realtime for the live screens.
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['terminal_appointments','container_availability','terminal_gate_events','telematics_assets','driver_hos_status','load_charges'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname='supabase_realtime' AND schemaname='public' AND tablename=t) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', t);
    END IF;
  END LOOP;
END $$;