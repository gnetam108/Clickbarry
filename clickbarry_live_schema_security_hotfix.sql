-- ClickBarry live-schema security hotfix
-- Review first. This migration is intentionally separate from the full marketplace
-- schema bootstrap because the currently connected project reports only three
-- public application tables (products, profiles, product_events).
-- No data is deleted. Run only after taking a database backup and reviewing impact.

BEGIN;

DO $$
BEGIN
  IF to_regclass('public.products') IS NULL
     OR to_regclass('public.profiles') IS NULL
     OR to_regclass('public.product_events') IS NULL THEN
    RAISE EXCEPTION 'Expected ClickBarry base tables are missing; aborting security hotfix.';
  END IF;
END
$$;

-- Remove anonymous table-level access. RLS alone does not neutralize TRUNCATE,
-- and broad grants make future policy mistakes much more dangerous.
REVOKE ALL PRIVILEGES ON TABLE
  public.products,
  public.profiles,
  public.product_events
FROM anon;

-- Keep authenticated CRUD required by the current seller/profile application,
-- but never grant structural privileges to browser clients.
REVOKE TRUNCATE, REFERENCES, TRIGGER ON TABLE
  public.products,
  public.profiles,
  public.product_events
FROM authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.products,
  public.profiles,
  public.product_events
TO authenticated;

-- Products must not be discoverable without login. Remove the known public
-- SELECT policy and any other permissive SELECT policy that grants anon/PUBLIC.
DO $$
DECLARE
  p RECORD;
BEGIN
  FOR p IN
    SELECT policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'products'
      AND cmd = 'SELECT'
      AND (
        'public' = ANY(roles)
        OR 'anon' = ANY(roles)
      )
  LOOP
    EXECUTE format('DROP POLICY %I ON public.products', p.policyname);
  END LOOP;
END
$$;

DROP POLICY IF EXISTS "Authenticated users can view marketplace products" ON public.products;
CREATE POLICY "Authenticated users can view marketplace products"
  ON public.products
  FOR SELECT
  TO authenticated
  USING (
    auth.uid() IS NOT NULL
    AND (status = 'published' OR auth.uid() = seller_id)
  );

-- Anonymous visitors must not write event rows. Authenticated visitors may
-- record limited events only for published products.
DROP POLICY IF EXISTS "Visitors can record product events" ON public.product_events;
DROP POLICY IF EXISTS "Visitors record approved product events" ON public.product_events;
DROP POLICY IF EXISTS "Authenticated users can record product events" ON public.product_events;
CREATE POLICY "Authenticated users can record product events"
  ON public.product_events
  FOR INSERT
  TO authenticated
  WITH CHECK (
    auth.uid() IS NOT NULL
    AND event_type IN ('view', 'shop_click')
    AND EXISTS (
      SELECT 1
      FROM public.products p
      WHERE p.id = product_events.product_id
        AND p.status = 'published'
    )
  );

ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_events ENABLE ROW LEVEL SECURITY;

COMMIT;

-- Tighten future-object defaults for the two roles reported by the live audit.
-- Existing application migrations must explicitly grant only the access they need.
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON TABLES FROM anon;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON SEQUENCES FROM anon;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE EXECUTE ON FUNCTIONS FROM anon;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE TRUNCATE, REFERENCES, TRIGGER ON TABLES FROM authenticated;

ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public
  REVOKE ALL ON TABLES FROM anon;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public
  REVOKE ALL ON SEQUENCES FROM anon;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public
  REVOKE EXECUTE ON FUNCTIONS FROM anon;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public
  REVOKE TRUNCATE, REFERENCES, TRIGGER ON TABLES FROM authenticated;

-- Verification (run separately after the transaction):
-- SELECT tablename, policyname, roles, cmd FROM pg_policies
-- WHERE schemaname='public' AND tablename IN ('products','profiles','product_events');
-- SELECT table_name, grantee, privilege_type
-- FROM information_schema.role_table_grants
-- WHERE table_schema='public' AND grantee='anon';
