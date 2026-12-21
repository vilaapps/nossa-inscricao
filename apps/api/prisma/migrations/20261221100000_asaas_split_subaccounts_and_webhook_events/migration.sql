-- AlterTable: Tenant (Subconta Não-BaaS / Wallet Externa Asaas)
ALTER TABLE "Tenant"
  ADD COLUMN IF NOT EXISTS "asaasAccountId" TEXT,
  ADD COLUMN IF NOT EXISTS "asaasWalletId" TEXT,
  ADD COLUMN IF NOT EXISTS "asaasAccountMode" TEXT NOT NULL DEFAULT 'NONE',
  ADD COLUMN IF NOT EXISTS "asaasAccountStatus" TEXT NOT NULL DEFAULT 'NOT_CONFIGURED',
  ADD COLUMN IF NOT EXISTS "asaasCommercialInfoStatus" TEXT,
  ADD COLUMN IF NOT EXISTS "asaasDocumentationStatus" TEXT,
  ADD COLUMN IF NOT EXISTS "asaasBankAccountStatus" TEXT,
  ADD COLUMN IF NOT EXISTS "asaasCommercialInfoExpiring" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "asaasCommercialInfoExpired" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "asaasCpfCnpj" TEXT,
  ADD COLUMN IF NOT EXISTS "asaasEmail" TEXT,
  ADD COLUMN IF NOT EXISTS "asaasAccountNumber" JSONB,
  ADD COLUMN IF NOT EXISTS "asaasActivationResentAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "asaasConfiguredAt" TIMESTAMP(3);

-- AlterTable: Payment (Breakdown financeiro & auditoria de Split Asaas)
ALTER TABLE "Payment"
  ADD COLUMN IF NOT EXISTS "netAmount" DECIMAL(10, 2),
  ADD COLUMN IF NOT EXISTS "subtotalAmount" DECIMAL(10, 2),
  ADD COLUMN IF NOT EXISTS "participantFeeAmount" DECIMAL(10, 2),
  ADD COLUMN IF NOT EXISTS "tenantCommissionAmount" DECIMAL(10, 2),
  ADD COLUMN IF NOT EXISTS "organizerGrossAmount" DECIMAL(10, 2),
  ADD COLUMN IF NOT EXISTS "platformGrossAmount" DECIMAL(10, 2),
  ADD COLUMN IF NOT EXISTS "splitWalletId" TEXT,
  ADD COLUMN IF NOT EXISTS "splitPercentualValue" DECIMAL(7, 4),
  ADD COLUMN IF NOT EXISTS "asaasSplitId" TEXT,
  ADD COLUMN IF NOT EXISTS "splitStatus" TEXT NOT NULL DEFAULT 'NOT_APPLICABLE',
  ADD COLUMN IF NOT EXISTS "splitActualValue" DECIMAL(10, 2),
  ADD COLUMN IF NOT EXISTS "splitCancellationReason" TEXT,
  ADD COLUMN IF NOT EXISTS "splitSettledAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "splitBlockedAt" TIMESTAMP(3);

-- CreateTable: WebhookEvent (Idempotência de webhooks Asaas)
CREATE TABLE IF NOT EXISTS "WebhookEvent" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'asaas',
    "externalEventId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "asaasAccountId" TEXT,
    "tenantId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "payload" JSONB NOT NULL,
    "errorMessage" TEXT,
    "processedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WebhookEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "Tenant_asaasAccountId_key" ON "Tenant"("asaasAccountId");
CREATE UNIQUE INDEX IF NOT EXISTS "Tenant_asaasWalletId_key" ON "Tenant"("asaasWalletId");
CREATE INDEX IF NOT EXISTS "Tenant_asaasAccountStatus_idx" ON "Tenant"("asaasAccountStatus");

CREATE INDEX IF NOT EXISTS "Payment_splitStatus_idx" ON "Payment"("splitStatus");
CREATE INDEX IF NOT EXISTS "Payment_asaasSplitId_idx" ON "Payment"("asaasSplitId");

CREATE UNIQUE INDEX IF NOT EXISTS "WebhookEvent_externalEventId_key" ON "WebhookEvent"("externalEventId");
CREATE INDEX IF NOT EXISTS "WebhookEvent_eventType_idx" ON "WebhookEvent"("eventType");
CREATE INDEX IF NOT EXISTS "WebhookEvent_status_idx" ON "WebhookEvent"("status");
CREATE INDEX IF NOT EXISTS "WebhookEvent_asaasAccountId_idx" ON "WebhookEvent"("asaasAccountId");
CREATE INDEX IF NOT EXISTS "WebhookEvent_tenantId_idx" ON "WebhookEvent"("tenantId");

-- =====================================================================
-- Row Level Security (RLS) com Identificadores Quotados — WebhookEvent
-- =====================================================================
ALTER TABLE "WebhookEvent" ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS webhook_event_admin_policy ON "WebhookEvent";
CREATE POLICY webhook_event_admin_policy ON "WebhookEvent"
  FOR ALL
  USING (current_setting('app.current_user_role', true) = 'ADMIN')
  WITH CHECK (current_setting('app.current_user_role', true) = 'ADMIN');
