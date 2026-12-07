/**
 * Shared fixed-point financial calculation module for HTCERP.
 *
 * All monetary amounts and FX / fee rates are computed with exact BigInt
 * scaled integers (micros = 10^-6, cents = 10^-2) to eliminate IEEE-754
 * binary floating-point rounding errors across Workers, D1, and Web UI.
 *
 * Null-safety rule: unknown / missing monetary values stay `null` and are
 * never silently coerced to `0` during profit or unit-cost calculations.
 */

export const MICROS_DECIMALS = 6
export const CENTS_DECIMALS = 2
export const RATE_DECIMALS = 6

export const MICROS_SCALE = 1_000_000n
export const CENTS_SCALE = 100n
export const CENTS_TO_MICROS = 10_000n
export const RATE_SCALE = 1_000_000n

export const MAX_SAFE_INT_BIGINT = BigInt(Number.MAX_SAFE_INTEGER)
export const MIN_SAFE_INT_BIGINT = BigInt(Number.MIN_SAFE_INTEGER)
export const MAX_MONTHLY_COST_UNITS = 1_000_000_000n

export type CurrencyCode = 'CNY' | 'USD' | (string & {})

export type FxConversion = {
  fromCurrency: CurrencyCode
  toCurrency: CurrencyCode
  /** Exchange rate scaled by 10^6 (e.g. USD/CNY 6.7 => 6_700_000n). */
  rateMicros: bigint
  /** 'multiply': amount * rate; 'divide': amount / rate */
  direction: 'multiply' | 'divide'
}

const DECIMAL_RE = /^([+-])?(?:(\d+)(?:\.(\d*))?|\.(\d+))$/

function pow10(exp: number): bigint {
  return 10n ** BigInt(exp)
}

/**
 * Convert a finite JS number to a plain non-scientific decimal string without
 * going through floating-point multiplication.
 */
function numberToPlainDecimal(value: number): string | null {
  if (!Number.isFinite(value)) return null
  if (Object.is(value, -0) || value === 0) return '0'
  const text = String(value)
  if (!/[eE]/.test(text)) return text
  const negative = text.startsWith('-')
  const unsigned = negative ? text.slice(1) : text
  const [mantissa, expPart] = unsigned.split(/[eE]/)
  const exp = Number.parseInt(expPart, 10)
  const [whole, frac = ''] = mantissa.split('.')
  const digits = whole + frac
  const decimalPos = whole.length + exp
  let plain: string
  if (decimalPos <= 0) {
    plain = '0.' + '0'.repeat(-decimalPos) + digits
  } else if (decimalPos >= digits.length) {
    plain = digits + '0'.repeat(decimalPos - digits.length)
  } else {
    plain = digits.slice(0, decimalPos) + '.' + digits.slice(decimalPos)
  }
  return negative ? '-' + plain : plain
}

/**
 * Strictly parse a decimal string or finite number into a BigInt scaled by 10^scaleDigits.
 * Rejects extra non-zero fractional digits beyond `scaleDigits`, scientific typos,
 * negative numbers (unless allowed), and values exceeding safe bounds.
 * Returns `null` for null/undefined/blank string; returns `undefined` for invalid input.
 */
export function parseDecimalToScaledBigInt(
  input: string | number | null | undefined,
  scaleDigits: number,
  options: {
    allowNegative?: boolean
    maxWholeUnits?: bigint
    roundExcessDecimals?: boolean
  } = {},
): bigint | null | undefined {
  if (input === null || input === undefined) return null
  let raw: string
  if (typeof input === 'number') {
    const plain = numberToPlainDecimal(input)
    if (plain === null) return undefined
    raw = plain
  } else if (typeof input === 'string') {
    raw = input.trim()
    if (!raw) return null
  } else {
    return undefined
  }

  const match = DECIMAL_RE.exec(raw)
  if (!match) return undefined
  const sign = match[1] === '-' ? -1n : 1n
  if (sign < 0n && !options.allowNegative) return undefined

  const wholePart = match[2] ?? '0'
  const fracPart = match[3] ?? match[4] ?? ''

  const keptFrac = fracPart.slice(0, scaleDigits)
  const extraFrac = fracPart.slice(scaleDigits)

  if (!options.roundExcessDecimals && /[1-9]/.test(extraFrac)) {
    return undefined
  }

  const scale = pow10(scaleDigits)
  let scaled = BigInt(wholePart) * scale + BigInt(keptFrac.padEnd(scaleDigits, '0'))

  if (options.roundExcessDecimals && extraFrac.length > 0) {
    const firstExtra = Number(extraFrac[0])
    if (firstExtra >= 5) {
      scaled += 1n
    }
  }

  if (options.maxWholeUnits !== undefined && scaled > options.maxWholeUnits * scale) {
    return undefined
  }

  const result = scaled === 0n ? 0n : sign * scaled
  if (result < 0n && !options.allowNegative) return undefined
  return result
}

export function assertSafeIntegerBigInt(value: bigint, label = 'amount'): number {
  if (value > MAX_SAFE_INT_BIGINT || value < MIN_SAFE_INT_BIGINT) {
    throw new RangeError(`Financial ${label} exceeds safe integer bounds: ${value.toString()}`)
  }
  return Number(value)
}

/**
 * Parse a decimal amount (string or number) into exact integer micros (10^-6).
 * Returns `null` when input is null/empty; returns `undefined` when invalid or out of range.
 */
export function parseToMicros(
  input: string | number | null | undefined,
  options: { allowNegative?: boolean; maxWholeUnits?: bigint } = {},
): number | null | undefined {
  const scaled = parseDecimalToScaledBigInt(input, MICROS_DECIMALS, {
    allowNegative: options.allowNegative ?? false,
    maxWholeUnits: options.maxWholeUnits ?? MAX_MONTHLY_COST_UNITS,
  })
  if (scaled === null || scaled === undefined) return scaled
  if (scaled > MAX_SAFE_INT_BIGINT || scaled < MIN_SAFE_INT_BIGINT) return undefined
  return Number(scaled)
}

/**
 * Parse a decimal amount (string or number) into exact integer cents (10^-2).
 * Optionally rounds excess decimals using commercial half-up rounding.
 */
export function parseToCents(
  input: string | number | null | undefined,
  options: { allowNegative?: boolean; maxWholeUnits?: bigint; roundExcessDecimals?: boolean } = {},
): number | null | undefined {
  const scaled = parseDecimalToScaledBigInt(input, CENTS_DECIMALS, options)
  if (scaled === null || scaled === undefined) return scaled
  if (scaled > MAX_SAFE_INT_BIGINT || scaled < MIN_SAFE_INT_BIGINT) return undefined
  return Number(scaled)
}

/**
 * Parse an FX rate or percentage rate (e.g. 6.7 or 0.15) into 10^-6 fixed-point BigInt.
 */
export function parseRateToMicros(
  input: string | number | null | undefined,
  options: { allowZero?: boolean; roundExcessDecimals?: boolean } = {},
): bigint | null | undefined {
  const scaled = parseDecimalToScaledBigInt(input, RATE_DECIMALS, {
    allowNegative: false,
    roundExcessDecimals: options.roundExcessDecimals ?? true,
  })
  if (scaled === null || scaled === undefined) return scaled
  if (!options.allowZero && scaled === 0n) return undefined
  return scaled
}

/**
 * Commercial half-up integer division (symmetric away from zero for ties).
 */
export function roundDivHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (denominator === 0n) {
    throw new RangeError('Division by zero in financial calculation')
  }
  const negative = numerator < 0n !== denominator < 0n
  const absNum = numerator < 0n ? -numerator : numerator
  const absDen = denominator < 0n ? -denominator : denominator
  const quotient = (absNum * 2n + absDen) / (absDen * 2n)
  if (quotient === 0n) return 0n
  return negative ? -quotient : quotient
}

export function centsToMicros(cents: number | bigint | null | undefined): bigint | null {
  if (cents === null || cents === undefined) return null
  const value = typeof cents === 'bigint' ? cents : BigInt(Math.trunc(cents))
  return value * CENTS_TO_MICROS
}

export function microsToCents(micros: bigint | number | null | undefined): number | null {
  if (micros === null || micros === undefined) return null
  const big = typeof micros === 'bigint' ? micros : BigInt(Math.trunc(micros))
  const cents = roundDivHalfUp(big, CENTS_TO_MICROS)
  return assertSafeIntegerBigInt(cents, 'cents')
}

export function formatScaledInt(
  value: bigint | number | null | undefined,
  scaleDigits: number,
  options: { minFractionDigits?: number; trimTrailingZeros?: boolean } = {},
): string | null {
  if (value === null || value === undefined) return null
  const big = typeof value === 'bigint' ? value : BigInt(Math.trunc(value))
  const negative = big < 0n
  const abs = negative ? -big : big
  const scale = pow10(scaleDigits)
  const whole = abs / scale
  let frac = (abs % scale).toString().padStart(scaleDigits, '0')
  const minFrac = Math.min(scaleDigits, Math.max(0, options.minFractionDigits ?? 0))
  if (options.trimTrailingZeros ?? true) {
    while (frac.length > minFrac && frac.endsWith('0')) {
      frac = frac.slice(0, -1)
    }
  }
  const sign = negative && abs > 0n ? '-' : ''
  return frac.length > 0 ? `${sign}${whole.toString()}.${frac}` : `${sign}${whole.toString()}`
}

export function microsToDecimalString(
  micros: bigint | number | null | undefined,
  minFractionDigits = 0,
): string | null {
  return formatScaledInt(micros, MICROS_DECIMALS, {
    minFractionDigits,
    trimTrailingZeros: true,
  })
}

export function microsToNumber(micros: bigint | number | null | undefined): number | null {
  const str = microsToDecimalString(micros, 0)
  return str === null ? null : Number(str)
}

export function centsToNumber(cents: bigint | number | null | undefined): number | null {
  const str = formatScaledInt(cents, CENTS_DECIMALS, { minFractionDigits: 0, trimTrailingZeros: true })
  return str === null ? null : Number(str)
}

export function microsToCentsNumber(micros: bigint | number | null | undefined): number | null {
  const cents = microsToCents(micros)
  return cents === null ? null : centsToNumber(cents)
}

/**
 * Add two nullable micro amounts. Preserves null whenever either operand is null
 * so missing costs are never silently treated as zero.
 */
export function addNullableMicros(
  a: number | bigint | null | undefined,
  b: number | bigint | null | undefined,
): bigint | null {
  if (a === null || a === undefined || b === null || b === undefined) return null
  const left = typeof a === 'bigint' ? a : BigInt(Math.trunc(a))
  const right = typeof b === 'bigint' ? b : BigInt(Math.trunc(b))
  return left + right
}

export function multiplyMicrosByInt(
  unitMicros: number | bigint | null | undefined,
  qty: number | bigint,
): bigint | null {
  if (unitMicros === null || unitMicros === undefined) return null
  const unit = typeof unitMicros === 'bigint' ? unitMicros : BigInt(Math.trunc(unitMicros))
  const count = typeof qty === 'bigint' ? qty : BigInt(Math.trunc(qty))
  return unit * count
}

export function applyRateMicros(amountMicros: bigint, rateMicros: bigint): bigint {
  return roundDivHalfUp(amountMicros * rateMicros, RATE_SCALE)
}

export function convertCurrencyMicros(
  amountMicros: bigint | null | undefined,
  fx: FxConversion,
): bigint | null {
  if (amountMicros === null || amountMicros === undefined) return null
  if (fx.fromCurrency.toUpperCase() === fx.toCurrency.toUpperCase()) return amountMicros
  if (fx.rateMicros <= 0n) {
    throw new RangeError('FX rate must be positive')
  }
  return fx.direction === 'multiply'
    ? roundDivHalfUp(amountMicros * fx.rateMicros, RATE_SCALE)
    : roundDivHalfUp(amountMicros * RATE_SCALE, fx.rateMicros)
}

/**
 * Convert an arbitrary cost currency into CNY micros using the USD/CNY exchange rate.
 * Supported: CNY (identity) and USD (multiplied by usdToCnyMicros).
 * Returns `null` if currency is unsupported or amount is null.
 */
export function costMicrosToCny(
  amountMicros: number | bigint | null | undefined,
  currency: string | null | undefined,
  usdToCnyMicros: bigint,
): bigint | null {
  if (amountMicros === null || amountMicros === undefined) return null
  const big = typeof amountMicros === 'bigint' ? amountMicros : BigInt(Math.trunc(amountMicros))
  const code = (currency || 'CNY').trim().toUpperCase()
  if (code === 'CNY') return big
  if (code === 'USD') {
    return convertCurrencyMicros(big, {
      fromCurrency: 'USD',
      toCurrency: 'CNY',
      rateMicros: usdToCnyMicros,
      direction: 'multiply',
    })
  }
  return null
}

/**
 * Compute ratio percentage (e.g. gross margin % or JIT share %) rounded to `fractionDigits`.
 * Returns `null` when denominator is 0.
 */
export function ratioPercent(
  numerator: bigint | number,
  denominator: bigint | number,
  fractionDigits = 2,
): number | null {
  const num = typeof numerator === 'bigint' ? numerator : BigInt(Math.trunc(numerator))
  const den = typeof denominator === 'bigint' ? denominator : BigInt(Math.trunc(denominator))
  if (den === 0n) return null
  const scale = pow10(fractionDigits)
  const scaledPct = roundDivHalfUp(num * 100n * scale, den)
  const formatted = formatScaledInt(scaledPct, fractionDigits, {
    minFractionDigits: 0,
    trimTrailingZeros: true,
  })
  return formatted === null ? null : Number(formatted)
}

export type OrderProfitInput = {
  /** Settled revenue in USD cents (null or <= 0 means unpriced / no settled revenue). */
  revenueUsdCents: number | null
  /** Priced/settled quantity that corresponds to revenueUsdCents. */
  settledUnits: number
  /** Total line quantity (used to prorate fees/costs when partially settled). */
  totalUnits: number
  /** Amazon referral fee rate scaled by 10^6 (e.g. 0.15 => 150_000n). */
  referralFeeRateMicros: bigint
  /** Total fulfillment fee across totalUnits in USD cents. */
  totalFulfillmentFeeUsdCents: number
  /** USD/CNY exchange rate scaled by 10^6 (e.g. 6.7 => 6_700_000n). */
  usdToCnyMicros: bigint
  /** Per-unit purchase cost in costCurrency micros (null = unknown). */
  purchaseUnitMicros: number | null
  /** Per-unit first-leg freight in costCurrency micros (null = unknown). */
  freightUnitMicros: number | null
  /** Currency of purchase & freight costs (default 'CNY'). */
  costCurrency?: string | null
}

export type OrderProfitMicrosResult = {
  revenueUsdMicros: bigint | null
  referralFeeUsdMicros: bigint | null
  fulfillmentFeeUsdMicros: bigint
  purchaseCostCnyMicros: bigint | null
  freightCostCnyMicros: bigint | null
  grossProfitCnyMicros: bigint | null
  costStatus: 'complete' | 'partial' | 'missing'
}

/**
 * Exact fixed-point profit calculation in micros.
 *
 * Formula (when revenue is known and both purchase & freight costs are known):
 *   netUsdMicros = revenueUsdMicros - referralFeeUsdMicros - fulfillmentFeeUsdMicros
 *   grossProfitCnyMicros = convertUsdToCny(netUsdMicros) - purchaseCostCnyMicros - freightCostCnyMicros
 *
 * Unknown costs stay `null` and yield `grossProfitCnyMicros = null` (never coerced to 0).
 */
export function computeOrderProfitMicros(input: OrderProfitInput): OrderProfitMicrosResult {
  const hasPurchase = input.purchaseUnitMicros !== null
  const hasFreight = input.freightUnitMicros !== null
  const costStatus: OrderProfitMicrosResult['costStatus'] =
    hasPurchase && hasFreight ? 'complete' : hasPurchase || hasFreight ? 'partial' : 'missing'

  const settledUnits = Math.max(0, Math.trunc(input.settledUnits))
  const totalUnits = Math.max(0, Math.trunc(input.totalUnits))
  const effectiveUnits = totalUnits > 0 ? Math.min(totalUnits, settledUnits) : 0

  const rawFulfillmentMicros = BigInt(Math.trunc(input.totalFulfillmentFeeUsdCents)) * CENTS_TO_MICROS
  const fulfillmentFeeUsdMicros =
    totalUnits > 0 && effectiveUnits > 0 && effectiveUnits < totalUnits
      ? roundDivHalfUp(rawFulfillmentMicros * BigInt(effectiveUnits), BigInt(totalUnits))
      : rawFulfillmentMicros

  const revenueUsdMicros =
    input.revenueUsdCents !== null ? BigInt(Math.trunc(input.revenueUsdCents)) * CENTS_TO_MICROS : null
  const referralFeeUsdMicros =
    revenueUsdMicros !== null ? applyRateMicros(revenueUsdMicros, input.referralFeeRateMicros) : null

  const purchaseUnitCny = costMicrosToCny(
    input.purchaseUnitMicros,
    input.costCurrency,
    input.usdToCnyMicros,
  )
  const freightUnitCny = costMicrosToCny(
    input.freightUnitMicros,
    input.costCurrency,
    input.usdToCnyMicros,
  )

  const costUnits = effectiveUnits > 0 ? effectiveUnits : totalUnits
  const purchaseCostCnyMicros =
    purchaseUnitCny !== null ? multiplyMicrosByInt(purchaseUnitCny, costUnits) : null
  const freightCostCnyMicros =
    freightUnitCny !== null ? multiplyMicrosByInt(freightUnitCny, costUnits) : null

  if (
    revenueUsdMicros === null ||
    revenueUsdMicros <= 0n ||
    referralFeeUsdMicros === null ||
    effectiveUnits <= 0 ||
    purchaseCostCnyMicros === null ||
    freightCostCnyMicros === null
  ) {
    return {
      revenueUsdMicros,
      referralFeeUsdMicros,
      fulfillmentFeeUsdMicros,
      purchaseCostCnyMicros,
      freightCostCnyMicros,
      grossProfitCnyMicros: null,
      costStatus,
    }
  }

  const netUsdMicros = revenueUsdMicros - referralFeeUsdMicros - fulfillmentFeeUsdMicros
  const netCnyMicros = convertCurrencyMicros(netUsdMicros, {
    fromCurrency: 'USD',
    toCurrency: 'CNY',
    rateMicros: input.usdToCnyMicros,
    direction: 'multiply',
  })!
  const grossProfitCnyMicros = netCnyMicros - purchaseCostCnyMicros - freightCostCnyMicros

  return {
    revenueUsdMicros,
    referralFeeUsdMicros,
    fulfillmentFeeUsdMicros,
    purchaseCostCnyMicros,
    freightCostCnyMicros,
    grossProfitCnyMicros,
    costStatus,
  }
}
