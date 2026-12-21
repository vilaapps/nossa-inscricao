export interface CouponInput {
  code?: string;
  discountType: 'PERCENTAGE' | 'FIXED';
  discountValue: number;
}

export interface CalcOrderParams {
  basePrice: number;
  coupon?: CouponInput | null;
  /** Taxa administrativa cobrada do participante no checkout (Event.adminFeeRate) */
  participantFeeRate?: number | null;
  /** Taxa administrativa da organização retida no Split (Tenant.commissionRate) */
  tenantCommissionRate?: number | null;
}

export interface OrderCalculation {
  basePrice: number;
  discount: number;
  subtotal: number;
  participantFeeRate: number;
  participantFee: number;
  /** Alias semântico mantido para compatibilidade com UI de checkout */
  adminFee: number;
  /** Alias semântico mantido para compatibilidade com UI de checkout */
  feeRate: number;
  total: number;
  tenantCommissionRate: number;
  tenantCommissionAmount: number;
  organizerGrossShare: number;
  platformGrossShare: number;
  /** Percentual sobre o netValue (até 4 casas decimais) destinado ao organizador no Split Asaas */
  organizerSplitPercent: number;
  isFree: boolean;
}

function parsePercentage(raw: unknown): number {
  if (raw === null || raw === undefined) {
    return 0;
  }
  if (typeof raw === 'string' && raw.trim() === '') {
    return 0;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return 0;
  }
  return Math.min(100, parsed);
}

/**
 * Resolve a taxa administrativa opcional cobrada diretamente do participante final (Event.adminFeeRate).
 * Independente da taxa do Tenant: quando ausente ou nula, retorna 0%.
 */
export function resolveParticipantFeeRate(
  event?: { adminFeeRate?: number | string | unknown } | null,
): number {
  return parsePercentage(event?.adminFeeRate);
}

/**
 * Resolve a taxa administrativa da Organização retida no Split Asaas (Tenant.commissionRate).
 * Independente da taxa do participante: incide sobre o valor líquido do lote pós-cupom.
 */
export function resolveTenantCommissionRate(
  tenant?: { commissionRate?: number | string | unknown } | null,
): number {
  return parsePercentage(tenant?.commissionRate);
}

function roundToTwo(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function roundToFour(value: number): number {
  return Math.round((value + Number.EPSILON) * 10000) / 10000;
}

/**
 * Calcula todos os valores financeiros do pedido com duas taxas independentes:
 * 1) participantFeeRate (Event.adminFeeRate): acrescida ao total pago pelo participante.
 * 2) tenantCommissionRate (Tenant.commissionRate): retida do repasse do organizador sobre o subtotal.
 *
 * O Split Asaas utiliza `percentualValue` (até 4 casas decimais) sobre o `netValue`,
 * rateando proporcionalmente a tarifa do gateway entre plataforma e organizador.
 */
export function calcOrder(params: CalcOrderParams): OrderCalculation {
  const basePrice = Math.max(0, roundToTwo(params.basePrice));
  const participantFeeRate = parsePercentage(params.participantFeeRate);
  const tenantCommissionRate = parsePercentage(params.tenantCommissionRate);

  let discount = 0;
  if (params.coupon && basePrice > 0) {
    if (params.coupon.discountType === 'PERCENTAGE') {
      const pct = Math.max(0, Math.min(100, params.coupon.discountValue));
      discount = roundToTwo((basePrice * pct) / 100);
    } else if (params.coupon.discountType === 'FIXED') {
      discount = roundToTwo(Math.max(0, params.coupon.discountValue));
    }
  }

  if (discount > basePrice) {
    discount = basePrice;
  }

  const subtotal = roundToTwo(basePrice - discount);
  const participantFee =
    subtotal > 0 && participantFeeRate > 0
      ? roundToTwo((subtotal * participantFeeRate) / 100)
      : 0;
  const total = roundToTwo(subtotal + participantFee);
  const isFree = total === 0;

  const tenantCommissionAmount =
    subtotal > 0 && tenantCommissionRate > 0
      ? roundToTwo((subtotal * tenantCommissionRate) / 100)
      : 0;
  const organizerGrossShare = isFree
    ? 0
    : roundToTwo(Math.max(0, subtotal - tenantCommissionAmount));
  const platformGrossShare = isFree
    ? 0
    : roundToTwo(participantFee + tenantCommissionAmount);

  const rawSplitPercent =
    !isFree && organizerGrossShare > 0
      ? (organizerGrossShare / total) * 100
      : 0;
  const organizerSplitPercent = Math.max(
    0,
    Math.min(100, roundToFour(rawSplitPercent)),
  );

  return {
    basePrice,
    discount,
    subtotal,
    participantFeeRate,
    participantFee,
    adminFee: participantFee,
    feeRate: participantFeeRate,
    total,
    tenantCommissionRate,
    tenantCommissionAmount,
    organizerGrossShare,
    platformGrossShare,
    organizerSplitPercent,
    isFree,
  };
}
