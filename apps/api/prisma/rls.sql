-- =====================================================================
-- SyncFlow - Configuração Oficial de Row Level Security (RLS) e Isolamento
-- =====================================================================

-- 1. Habilitar RLS em todas as tabelas do esquema (bloqueia PostgREST anon/authenticated e roles não-owner)
ALTER TABLE "Tenant" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "User" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "OrganizerRequest" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Event" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Category" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Batch" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Coupon" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Registration" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Payment" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SystemLog" ENABLE ROW LEVEL SECURITY;

-- 2. Políticas para "Tenant"
DROP POLICY IF EXISTS tenant_isolation_policy ON "Tenant";
CREATE POLICY tenant_isolation_policy ON "Tenant"
  FOR ALL
  USING (
    "deletedAt" IS NULL AND (
      "id" = current_setting('app.current_tenant_id', true)
      OR current_setting('app.current_user_role', true) = 'ADMIN'
    )
  )
  WITH CHECK (
    "id" = current_setting('app.current_tenant_id', true)
    OR current_setting('app.current_user_role', true) = 'ADMIN'
  );

-- 3. Políticas para "User"
DROP POLICY IF EXISTS user_self_or_tenant_policy ON "User";
CREATE POLICY user_self_or_tenant_policy ON "User"
  FOR ALL
  USING (
    "deletedAt" IS NULL AND (
      "id" = current_setting('app.current_user_id', true)
      OR ("tenantId" IS NOT NULL AND "tenantId" = current_setting('app.current_tenant_id', true))
      OR current_setting('app.current_user_role', true) = 'ADMIN'
    )
  )
  WITH CHECK (
    "id" = current_setting('app.current_user_id', true)
    OR current_setting('app.current_user_role', true) = 'ADMIN'
  );

-- 4. Políticas para "OrganizerRequest"
DROP POLICY IF EXISTS organizer_request_policy ON "OrganizerRequest";
CREATE POLICY organizer_request_policy ON "OrganizerRequest"
  FOR ALL
  USING (
    "userId" = current_setting('app.current_user_id', true)
    OR current_setting('app.current_user_role', true) = 'ADMIN'
  )
  WITH CHECK (
    "userId" = current_setting('app.current_user_id', true)
    OR current_setting('app.current_user_role', true) = 'ADMIN'
  );

-- 5. Políticas para "Event"
DROP POLICY IF EXISTS event_public_select_policy ON "Event";
CREATE POLICY event_public_select_policy ON "Event"
  FOR SELECT
  USING ("status" = 'PUBLISHED' AND "deletedAt" IS NULL);

DROP POLICY IF EXISTS event_tenant_policy ON "Event";
CREATE POLICY event_tenant_policy ON "Event"
  FOR ALL
  USING (
    "deletedAt" IS NULL AND (
      "tenantId" = current_setting('app.current_tenant_id', true)
      OR current_setting('app.current_user_role', true) = 'ADMIN'
    )
  )
  WITH CHECK (
    "tenantId" = current_setting('app.current_tenant_id', true)
    OR current_setting('app.current_user_role', true) = 'ADMIN'
  );

-- 6. Políticas para "Category"
DROP POLICY IF EXISTS category_public_select_policy ON "Category";
CREATE POLICY category_public_select_policy ON "Category"
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM "Event"
      WHERE "Event"."id" = "Category"."eventId"
        AND "Event"."status" = 'PUBLISHED'
        AND "Event"."deletedAt" IS NULL
    )
  );

DROP POLICY IF EXISTS category_tenant_policy ON "Category";
CREATE POLICY category_tenant_policy ON "Category"
  FOR ALL
  USING (
    "tenantId" = current_setting('app.current_tenant_id', true)
    OR current_setting('app.current_user_role', true) = 'ADMIN'
  )
  WITH CHECK (
    "tenantId" = current_setting('app.current_tenant_id', true)
    OR current_setting('app.current_user_role', true) = 'ADMIN'
  );

-- 7. Políticas para "Batch"
DROP POLICY IF EXISTS batch_public_select_policy ON "Batch";
CREATE POLICY batch_public_select_policy ON "Batch"
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM "Event"
      WHERE "Event"."id" = "Batch"."eventId"
        AND "Event"."status" = 'PUBLISHED'
        AND "Event"."deletedAt" IS NULL
    )
  );

DROP POLICY IF EXISTS batch_tenant_policy ON "Batch";
CREATE POLICY batch_tenant_policy ON "Batch"
  FOR ALL
  USING (
    "tenantId" = current_setting('app.current_tenant_id', true)
    OR current_setting('app.current_user_role', true) = 'ADMIN'
  )
  WITH CHECK (
    "tenantId" = current_setting('app.current_tenant_id', true)
    OR current_setting('app.current_user_role', true) = 'ADMIN'
  );

-- 8. Políticas para "Coupon"
DROP POLICY IF EXISTS coupon_tenant_policy ON "Coupon";
CREATE POLICY coupon_tenant_policy ON "Coupon"
  FOR ALL
  USING (
    "tenantId" = current_setting('app.current_tenant_id', true)
    OR current_setting('app.current_user_role', true) = 'ADMIN'
  )
  WITH CHECK (
    "tenantId" = current_setting('app.current_tenant_id', true)
    OR current_setting('app.current_user_role', true) = 'ADMIN'
  );

-- 9. Políticas para "Registration"
DROP POLICY IF EXISTS registration_participant_policy ON "Registration";
CREATE POLICY registration_participant_policy ON "Registration"
  FOR SELECT
  USING (
    "deletedAt" IS NULL
    AND "userId" = current_setting('app.current_user_id', true)
  );

DROP POLICY IF EXISTS registration_tenant_policy ON "Registration";
CREATE POLICY registration_tenant_policy ON "Registration"
  FOR ALL
  USING (
    "deletedAt" IS NULL AND (
      "tenantId" = current_setting('app.current_tenant_id', true)
      OR current_setting('app.current_user_role', true) = 'ADMIN'
    )
  )
  WITH CHECK (
    "tenantId" = current_setting('app.current_tenant_id', true)
    OR current_setting('app.current_user_role', true) = 'ADMIN'
  );

-- 10. Políticas para "Payment"
DROP POLICY IF EXISTS payment_participant_policy ON "Payment";
CREATE POLICY payment_participant_policy ON "Payment"
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM "Registration"
      WHERE "Registration"."id" = "Payment"."registrationId"
        AND "Registration"."userId" = current_setting('app.current_user_id', true)
        AND "Registration"."deletedAt" IS NULL
    )
  );

DROP POLICY IF EXISTS payment_tenant_policy ON "Payment";
CREATE POLICY payment_tenant_policy ON "Payment"
  FOR ALL
  USING (
    "tenantId" = current_setting('app.current_tenant_id', true)
    OR current_setting('app.current_user_role', true) = 'ADMIN'
  )
  WITH CHECK (
    "tenantId" = current_setting('app.current_tenant_id', true)
    OR current_setting('app.current_user_role', true) = 'ADMIN'
  );

-- 11. Políticas para "SystemLog" (Escrita controlada pela aplicação e leitura restrita a ADMIN)
DROP POLICY IF EXISTS system_log_admin_select_policy ON "SystemLog";
CREATE POLICY system_log_admin_select_policy ON "SystemLog"
  FOR SELECT
  USING (current_setting('app.current_user_role', true) = 'ADMIN');

DROP POLICY IF EXISTS system_log_insert_policy ON "SystemLog";
CREATE POLICY system_log_insert_policy ON "SystemLog"
  FOR INSERT
  WITH CHECK (true);
