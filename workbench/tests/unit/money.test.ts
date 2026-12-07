import { describe, expect, it } from 'vitest'
import {
  addNullableMicros,
  centsToMicros,
  computeOrderProfitMicros,
  convertCurrencyMicros,
  costMicrosToCny,
  microsToCents,
  microsToCentsNumber,
  microsToDecimalString,
  microsToNumber,
  parseRateToMicros,
  parseToCents,
  parseToMicros,
  ratioPercent,
  roundDivHalfUp,
} from '../../packages/contracts/money'

describe('fixed-point financial module (money.ts)', () => {
  it('eliminates IEEE-754 decimal parsing & addition drift', () => {
    // Classic JS float traps: 0.1 + 0.2, 19.99 * 100, 1.005 * 100, 3.123456 * 1e6
    const a = parseToMicros('0.1')!
    const b = parseToMicros('0.2')!
    expect(a).toBe(100_000)
    expect(b).toBe(200_000)
    expect(microsToDecimalString(addNullableMicros(a, b))).toBe('0.3')
    expect(microsToNumber(addNullableMicros(a, b))).toBe(0.3)

    expect(parseToCents('19.99')).toBe(1999)
    expect(parseToCents(19.99)).toBe(1999)
    expect(parseToCents('1.005', { roundExcessDecimals: true })).toBe(101)
    expect(parseToCents('1.005', { roundExcessDecimals: false })).toBeUndefined()
    expect(parseToMicros(3.123456)).toBe(3_123_456)
    expect(parseToMicros('3.1234567')).toBeUndefined()
    expect(parseToMicros(-0.01)).toBeUndefined()
    expect(parseToMicros(0)).toBe(0)
    expect(parseToMicros('0.000000')).toBe(0)
    expect(parseToMicros(1e-6)).toBe(1)
  })

  it('keeps unknown monetary values strictly null and never coerces to 0', () => {
    expect(parseToMicros(null)).toBeNull()
    expect(parseToMicros('')).toBeNull()
    expect(parseToMicros('   ')).toBeNull()
    expect(addNullableMicros(1_000_000, null)).toBeNull()
    expect(addNullableMicros(null, 0)).toBeNull()
    expect(microsToCents(null)).toBeNull()
    expect(costMicrosToCny(null, 'CNY', 6_700_000n)).toBeNull()

    const missingPurchase = computeOrderProfitMicros({
      revenueUsdCents: 10_000,
      settledUnits: 10,
      totalUnits: 10,
      referralFeeRateMicros: 150_000n,
      totalFulfillmentFeeUsdCents: 500,
      usdToCnyMicros: 6_700_000n,
      purchaseUnitMicros: null,
      freightUnitMicros: 5_000_000,
      costCurrency: 'CNY',
    })
    expect(missingPurchase.costStatus).toBe('partial')
    expect(missingPurchase.grossProfitCnyMicros).toBeNull()

    const missingBoth = computeOrderProfitMicros({
      revenueUsdCents: 10_000,
      settledUnits: 10,
      totalUnits: 10,
      referralFeeRateMicros: 150_000n,
      totalFulfillmentFeeUsdCents: 500,
      usdToCnyMicros: 6_700_000n,
      purchaseUnitMicros: null,
      freightUnitMicros: null,
      costCurrency: 'CNY',
    })
    expect(missingBoth.costStatus).toBe('missing')
    expect(missingBoth.grossProfitCnyMicros).toBeNull()
  })

  it('handles symmetric half-up rounding and currency conversion accurately', () => {
    expect(roundDivHalfUp(5n, 2n)).toBe(3n)
    expect(roundDivHalfUp(-5n, 2n)).toBe(-3n)
    expect(roundDivHalfUp(4n, 2n)).toBe(2n)
    expect(roundDivHalfUp(1n, 3n)).toBe(0n)
    expect(roundDivHalfUp(2n, 3n)).toBe(1n)

    const fxRate = parseRateToMicros(6.7)!
    expect(fxRate).toBe(6_700_000n)

    const usd100 = centsToMicros(10_000)!
    const cny = convertCurrencyMicros(usd100, {
      fromCurrency: 'USD',
      toCurrency: 'CNY',
      rateMicros: fxRate,
      direction: 'multiply',
    })
    expect(cny).toBe(670_000_000n)
    expect(microsToCentsNumber(cny)).toBe(670)

    const backToUsd = convertCurrencyMicros(cny!, {
      fromCurrency: 'CNY',
      toCurrency: 'USD',
      rateMicros: fxRate,
      direction: 'divide',
    })
    expect(backToUsd).toBe(100_000_000n)

    // USD cost converts to CNY during profit calculation
    const usdCostProfit = computeOrderProfitMicros({
      revenueUsdCents: 2000, // $20.00
      settledUnits: 2,
      totalUnits: 2,
      referralFeeRateMicros: 150_000n, // $3.00 referral
      totalFulfillmentFeeUsdCents: 100, // $1.00 fulfillment -> net $16.00 = ¥107.20 at 6.7
      usdToCnyMicros: 6_700_000n,
      purchaseUnitMicros: 2_000_000, // $2.00/unit * 2 = $4.00 = ¥26.80
      freightUnitMicros: 500_000, // $0.50/unit * 2 = $1.00 = ¥6.70
      costCurrency: 'USD',
    })
    // Net ¥107.20 - ¥26.80 - ¥6.70 = ¥73.70
    expect(usdCostProfit.costStatus).toBe('complete')
    expect(microsToCentsNumber(usdCostProfit.grossProfitCnyMicros)).toBe(73.7)
  })

  it('rejects out-of-range safe integers and computes exact percentages', () => {
    expect(parseToMicros('1000000001')).toBeUndefined()
    expect(ratioPercent(0n, 0n)).toBeNull()
    expect(ratioPercent(289_100_000n, 670_000_000n, 2)).toBe(43.15)
  })
})
