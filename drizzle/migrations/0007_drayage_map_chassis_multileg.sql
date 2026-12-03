ALTER TABLE public.chassis
  ADD COLUMN IF NOT EXISTS in_house_number text,
  ADD COLUMN IF NOT EXISTS plate_number text,
  ADD COLUMN IF NOT EXISTS size text,
  ADD COLUMN IF NOT EXISTS owner_name text,
  ADD COLUMN IF NOT EXISTS ownership text NOT NULL DEFAULT 'LEASED',
  ADD COLUMN IF NOT EXISTS daily_cost numeric(10,2),
  ADD COLUMN IF NOT EXISTS rent_start_date date,
  ADD COLUMN IF NOT EXISTS rent_end_date date,
  ADD COLUMN IF NOT EXISTS registration_expiry date,
  ADD COLUMN IF NOT EXISTS inspection_expiry date,
  ADD COLUMN IF NOT EXISTS location_text text,
  ADD COLUMN IF NOT EXISTS latitude double precision,
  ADD COLUMN IF NOT EXISTS longitude double precision,
  ADD COLUMN IF NOT EXISTS location_updated_at timestamptz,
  ADD COLUMN IF NOT EXISTS defects text,
  ADD COLUMN IF NOT EXISTS notes text,
  ADD COLUMN IF NOT EXISTS current_container_id uuid REFERENCES public.containers(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS chassis_current_container_idx ON public.chassis (current_container_id);

ALTER TABLE public.containers
  ADD COLUMN IF NOT EXISTS move_type text NOT NULL DEFAULT 'IMPORT',
  ADD COLUMN IF NOT EXISTS return_location text,
  ADD COLUMN IF NOT EXISTS pickup_lat double precision,
  ADD COLUMN IF NOT EXISTS pickup_lng double precision,
  ADD COLUMN IF NOT EXISTS delivery_lat double precision,
  ADD COLUMN IF NOT EXISTS delivery_lng double precision,
  ADD COLUMN IF NOT EXISTS return_lat double precision,
  ADD COLUMN IF NOT EXISTS return_lng double precision;

CREATE TABLE public.container_legs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT public.current_tenant_id() REFERENCES public.tenants(id) ON DELETE CASCADE,
  container_id uuid NOT NULL REFERENCES public.containers(id) ON DELETE CASCADE,
  sequence integer NOT NULL DEFAULT 1,
  leg_type text NOT NULL DEFAULT 'DELIVERY'
    CHECK (leg_type IN ('PREPULL','PICKUP','DELIVERY','EMPTY_RETURN','EXPORT_RETURN','STREET_TURN','YARD_MOVE')),
  status text NOT NULL DEFAULT 'PLANNED'
    CHECK (status IN ('PLANNED','DISPATCHED','IN_PROGRESS','COMPLETED','CANCELLED')),
  unload_type text CHECK (unload_type IN ('LIVE','DROP')),
  from_location text,
  to_location text,
  from_lat double precision,
  from_lng double precision,
  to_lat double precision,
  to_lng double precision,
  driver_id uuid REFERENCES public.drivers(id) ON DELETE SET NULL,
  chassis_id uuid REFERENCES public.chassis(id) ON DELETE SET NULL,
  scheduled_at timestamptz,
  started_at timestamptz,
  completed_at timestamptz,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX container_legs_tenant_idx ON public.container_legs (tenant_id);
CREATE INDEX container_legs_container_idx ON public.container_legs (container_id, sequence);
CREATE INDEX container_legs_driver_idx ON public.container_legs (driver_id);
CREATE INDEX container_legs_chassis_idx ON public.container_legs (chassis_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.container_legs TO authenticated;
GRANT ALL ON public.container_legs TO service_role;
ALTER TABLE public.container_legs ENABLE ROW LEVEL SECURITY;

CREATE POLICY "tenant reads container legs" ON public.container_legs
  FOR SELECT TO authenticated
  USING (tenant_id = (select public.current_tenant_id()) AND public.tenant_has_product('drayage'::public.product_key));
CREATE POLICY "dispatchers add container legs" ON public.container_legs
  FOR INSERT TO authenticated
  WITH CHECK (tenant_id = (select public.current_tenant_id()) AND public.tenant_has_product('drayage'::public.product_key)
    AND public.current_user_has_any_role(ARRAY['owner','admin','dispatcher']::public.app_role[]));
CREATE POLICY "dispatchers update container legs" ON public.container_legs
  FOR UPDATE TO authenticated
  USING (tenant_id = (select public.current_tenant_id()) AND public.current_user_has_any_role(ARRAY['owner','admin','dispatcher']::public.app_role[]))
  WITH CHECK (tenant_id = (select public.current_tenant_id()));
CREATE POLICY "dispatchers delete container legs" ON public.container_legs
  FOR DELETE TO authenticated
  USING (tenant_id = (select public.current_tenant_id()) AND public.current_user_has_any_role(ARRAY['owner','admin','dispatcher']::public.app_role[]));

-- Same-tenant guard: a leg's container, driver and chassis must belong to the leg's tenant.
CREATE OR REPLACE FUNCTION public.container_legs_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.containers c WHERE c.id = NEW.container_id AND c.tenant_id = NEW.tenant_id) THEN
    RAISE EXCEPTION 'Container belongs to another company';
  END IF;
  IF NEW.driver_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.drivers d WHERE d.id = NEW.driver_id AND d.tenant_id = NEW.tenant_id) THEN
    RAISE EXCEPTION 'Driver belongs to another company';
  END IF;
  IF NEW.chassis_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.chassis x WHERE x.id = NEW.chassis_id AND x.tenant_id = NEW.tenant_id) THEN
    RAISE EXCEPTION 'Chassis belongs to another company';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.tenant_id <> OLD.tenant_id THEN
    RAISE EXCEPTION 'Cannot move a leg to another company';
  END IF;
  IF NEW.status = 'IN_PROGRESS' AND NEW.started_at IS NULL THEN NEW.started_at := now(); END IF;
  IF NEW.status = 'COMPLETED' AND NEW.completed_at IS NULL THEN NEW.completed_at := now(); END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION public.container_legs_guard() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER container_legs_guard_trg
  BEFORE INSERT OR UPDATE ON public.container_legs
  FOR EACH ROW EXECUTE FUNCTION public.container_legs_guard();

ALTER PUBLICATION supabase_realtime ADD TABLE public.container_legs;