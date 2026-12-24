export const SIKA_PRICING_CONFIG = {
  showFeeCalculator: process.env.NEXT_PUBLIC_SHOW_FEE_CALCULATOR === 'true',
  rateLabel: '[YOUR RATE]',
  /** Set to integer basis points (e.g. 150 = 1.50%) when pricing is finalized; null keeps [YOUR RATE] placeholder. */
  feeBps: null as number | null,
  minFeeMinor: 0,
  maxFeeMinor: null as number | null,
};

export function computeCalculatorPesewas(amountMinor: number): {
  amountMinor: number;
  feeMinor: number | null;
  receiveMinor: number | null;
  rateLabel: string;
} {
  const safeAmount = Math.max(0, Math.trunc(amountMinor));
  if (SIKA_PRICING_CONFIG.feeBps === null) {
    return {
      amountMinor: safeAmount,
      feeMinor: null,
      receiveMinor: null,
      rateLabel: SIKA_PRICING_CONFIG.rateLabel,
    };
  }
  // Round half up in integer pesewas: (amount * bps + 5000) / 10000
  let fee = Math.floor((safeAmount * SIKA_PRICING_CONFIG.feeBps + 5000) / 10000);
  if (fee < SIKA_PRICING_CONFIG.minFeeMinor) fee = SIKA_PRICING_CONFIG.minFeeMinor;
  if (SIKA_PRICING_CONFIG.maxFeeMinor !== null && fee > SIKA_PRICING_CONFIG.maxFeeMinor) {
    fee = SIKA_PRICING_CONFIG.maxFeeMinor;
  }
  return {
    amountMinor: safeAmount,
    feeMinor: fee,
    receiveMinor: Math.max(0, safeAmount - fee),
    rateLabel: SIKA_PRICING_CONFIG.rateLabel,
  };
}
