import { describe, it, expect } from 'vitest';
import {
  calcOrder,
  resolveParticipantFeeRate,
  resolveTenantCommissionRate,
} from './pricing';

describe('resolveParticipantFeeRate', () => {
  it('returns 0 when event or adminFeeRate is null, undefined, blank, negative or invalid', () => {
    expect(resolveParticipantFeeRate(null)).toBe(0);
    expect(resolveParticipantFeeRate(undefined)).toBe(0);
    expect(resolveParticipantFeeRate({ adminFeeRate: null })).toBe(0);
    expect(resolveParticipantFeeRate({ adminFeeRate: '   ' })).toBe(0);
    expect(resolveParticipantFeeRate({ adminFeeRate: -5 })).toBe(0);
    expect(resolveParticipantFeeRate({ adminFeeRate: 'invalid' })).toBe(0);
    expect(resolveParticipantFeeRate({ adminFeeRate: 0 })).toBe(0);
  });

  it('returns parsed numeric rate clamped to 100', () => {
    expect(resolveParticipantFeeRate({ adminFeeRate: 5 })).toBe(5);
    expect(resolveParticipantFeeRate({ adminFeeRate: '7.5' })).toBe(7.5);
    expect(resolveParticipantFeeRate({ adminFeeRate: 150 })).toBe(100);
  });
});

describe('resolveTenantCommissionRate', () => {
  it('returns 0 when tenant or commissionRate is missing or invalid', () => {
    expect(resolveTenantCommissionRate(null)).toBe(0);
    expect(resolveTenantCommissionRate({ commissionRate: null })).toBe(0);
    expect(resolveTenantCommissionRate({ commissionRate: '' })).toBe(0);
    expect(resolveTenantCommissionRate({ commissionRate: -2 })).toBe(0);
    expect(resolveTenantCommissionRate({ commissionRate: 'NaN' })).toBe(0);
  });

  it('returns parsed commission rate clamped to 100', () => {
    expect(resolveTenantCommissionRate({ commissionRate: 10 })).toBe(10);
    expect(resolveTenantCommissionRate({ commissionRate: '12.5' })).toBe(12.5);
    expect(resolveTenantCommissionRate({ commissionRate: 120 })).toBe(100);
  });
});

describe('calcOrder (2 independent fees + Asaas split percentage)', () => {
  it('calculates tenant commission retained on split with 0% participant fee', () => {
    const result = calcOrder({
      basePrice: 100,
      participantFeeRate: 0,
      tenantCommissionRate: 10,
    });

    expect(result).toEqual({
      basePrice: 100,
      discount: 0,
      subtotal: 100,
      participantFeeRate: 0,
      participantFee: 0,
      adminFee: 0,
      feeRate: 0,
      total: 100,
      tenantCommissionRate: 10,
      tenantCommissionAmount: 10,
      organizerGrossShare: 90,
      platformGrossShare: 10,
      organizerSplitPercent: 90,
      isFree: false,
    });
  });

  it('calculates both independent fees simultaneously and rounds split percent to 4 decimals', () => {
    const result = calcOrder({
      basePrice: 100,
      participantFeeRate: 5,
      tenantCommissionRate: 10,
    });

    // subtotal=100, participantFee=5, total=105
    // tenantCommission=10, organizerGross=90, platformGross=15
    // split = (90 / 105) * 100 = 85.714285... -> 85.7143
    expect(result).toEqual({
      basePrice: 100,
      discount: 0,
      subtotal: 100,
      participantFeeRate: 5,
      participantFee: 5,
      adminFee: 5,
      feeRate: 5,
      total: 105,
      tenantCommissionRate: 10,
      tenantCommissionAmount: 10,
      organizerGrossShare: 90,
      platformGrossShare: 15,
      organizerSplitPercent: 85.7143,
      isFree: false,
    });
  });

  it('calculates 100% split when both participant fee and tenant commission are 0%', () => {
    const result = calcOrder({
      basePrice: 150,
      participantFeeRate: 0,
      tenantCommissionRate: 0,
    });

    expect(result.total).toBe(150);
    expect(result.organizerGrossShare).toBe(150);
    expect(result.platformGrossShare).toBe(0);
    expect(result.organizerSplitPercent).toBe(100);
  });

  it('calculates 0% organizer split when tenant commission is 100%', () => {
    const result = calcOrder({
      basePrice: 100,
      participantFeeRate: 5,
      tenantCommissionRate: 100,
    });

    expect(result.organizerGrossShare).toBe(0);
    expect(result.platformGrossShare).toBe(105);
    expect(result.organizerSplitPercent).toBe(0);
  });

  it('applies percentage coupon before both fees', () => {
    const result = calcOrder({
      basePrice: 100,
      coupon: {
        code: 'PROMO20',
        discountType: 'PERCENTAGE',
        discountValue: 20,
      },
      participantFeeRate: 5,
      tenantCommissionRate: 10,
    });

    // subtotal=80, participantFee=4, total=84
    // tenantCommission=8, organizerGross=72, platformGross=12
    // split = (72 / 84) * 100 = 85.7143
    expect(result.discount).toBe(20);
    expect(result.subtotal).toBe(80);
    expect(result.participantFee).toBe(4);
    expect(result.total).toBe(84);
    expect(result.tenantCommissionAmount).toBe(8);
    expect(result.organizerGrossShare).toBe(72);
    expect(result.platformGrossShare).toBe(12);
    expect(result.organizerSplitPercent).toBe(85.7143);
  });

  it('applies fixed coupon and caps discount at basePrice', () => {
    const partial = calcOrder({
      basePrice: 100,
      coupon: {
        code: 'VALE20',
        discountType: 'FIXED',
        discountValue: 20,
      },
      participantFeeRate: 10,
      tenantCommissionRate: 5,
    });

    expect(partial.discount).toBe(20);
    expect(partial.subtotal).toBe(80);
    expect(partial.participantFee).toBe(8);
    expect(partial.total).toBe(88);
    expect(partial.tenantCommissionAmount).toBe(4);
    expect(partial.organizerGrossShare).toBe(76);

    const capped = calcOrder({
      basePrice: 50,
      coupon: {
        code: 'VALE100',
        discountType: 'FIXED',
        discountValue: 100,
      },
      participantFeeRate: 10,
      tenantCommissionRate: 10,
    });

    expect(capped.discount).toBe(50);
    expect(capped.subtotal).toBe(0);
    expect(capped.total).toBe(0);
    expect(capped.organizerGrossShare).toBe(0);
    expect(capped.platformGrossShare).toBe(0);
    expect(capped.organizerSplitPercent).toBe(0);
    expect(capped.isFree).toBe(true);
  });

  it('treats 100% percentage coupon and basePrice=0 as free with zero split', () => {
    const couponFree = calcOrder({
      basePrice: 120,
      coupon: {
        code: 'FREE100',
        discountType: 'PERCENTAGE',
        discountValue: 100,
      },
      participantFeeRate: 10,
      tenantCommissionRate: 10,
    });

    expect(couponFree.isFree).toBe(true);
    expect(couponFree.total).toBe(0);
    expect(couponFree.organizerSplitPercent).toBe(0);

    const zeroBase = calcOrder({
      basePrice: 0,
      participantFeeRate: 10,
      tenantCommissionRate: 10,
    });

    expect(zeroBase.isFree).toBe(true);
    expect(zeroBase.total).toBe(0);
    expect(zeroBase.organizerSplitPercent).toBe(0);
  });

  it('avoids floating point errors on rounding and defaults missing rates to 0', () => {
    const rounded = calcOrder({
      basePrice: 33.33,
      participantFeeRate: 7.5,
      tenantCommissionRate: 10,
    });
    expect(rounded.participantFee).toBe(2.5);
    expect(rounded.total).toBe(35.83);
    expect(rounded.tenantCommissionAmount).toBe(3.33);
    expect(rounded.organizerGrossShare).toBe(30);
    expect(rounded.platformGrossShare).toBe(5.83);
    expect(rounded.organizerSplitPercent).toBe(83.7287);

    const defaults = calcOrder({ basePrice: 80 });
    expect(defaults.participantFeeRate).toBe(0);
    expect(defaults.tenantCommissionRate).toBe(0);
    expect(defaults.total).toBe(80);
    expect(defaults.organizerSplitPercent).toBe(100);
  });
});
