export interface RegistrationJobData {
  registrationId: string;
  userId: string;
  eventId: string;
  categoryId: string;
  batchId: string;
  tenantId: string;
  couponCode?: string;
  complementaryData?: Record<string, unknown>;
}

export interface PaymentFinancialBreakdown {
  subtotal: number;
  participantFeeRate: number;
  participantFee: number;
  tenantCommissionRate: number;
  tenantCommissionAmount: number;
  organizerGrossShare: number;
  platformGrossShare: number;
  organizerSplitPercent: number;
}

export interface PaymentSplitInstruction {
  walletId: string;
  percentualValue: number;
  externalReference: string;
  description?: string;
}

export interface PaymentJobData {
  registrationId: string;
  orderId: string;
  userId: string;
  tenantId: string;
  amount: number;
  method: 'PIX' | 'CREDIT_CARD';
  customerEmail: string;
  customerName: string;
  customerCpf: string;
  asaasCustomerId?: string;
  creditCardToken?: string;
  creditCardBrand?: string | null;
  creditCardLast4?: string | null;
  financialBreakdown?: PaymentFinancialBreakdown;
  splitConfig?: PaymentSplitInstruction | null;
}

export interface WebhookJobData {
  provider: 'asaas';
  event: string;
  payload: Record<string, unknown>;
  signature: string;
  receivedAt: string;
  webhookEventId?: string;
  externalEventId?: string;
}

export interface EmailAttachmentData {
  filename: string;
  content: string; // Base64 encoded string
}

export interface EmailJobData {
  to: string;
  subject: string;
  templateId: string;
  tenantId: string;
  variables: Record<string, string>;
  attachments?: EmailAttachmentData[];
}

export interface ApiResponse<T = unknown> {
  success: boolean;
  data?: T;
  error?: {
    code: string;
    message: string;
    details?: Record<string, unknown>;
  };
  meta?: {
    page?: number;
    limit?: number;
    total?: number;
  };
}

export interface PaginationParams {
  page: number;
  limit: number;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
}

export interface TenantContext {
  tenantId: string;
  userId: string;
  role: 'ADMIN' | 'ORGANIZER' | 'PARTICIPANT';
}
