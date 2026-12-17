/** Formats an integer amount stored in a currency's smallest unit. */
export function formatCurrency(
  amountInSmallestUnit: number,
  symbol: string,
  decimals = 2
): string {
  const divisor = 10 ** decimals;
  return `${symbol}${(amountInSmallestUnit / divisor).toFixed(decimals)}`;
}
