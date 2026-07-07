// Money is stored as i64 centavos. Format to $X.XX in presentation only.
export function formatMoney(centavos: number): string {
  if (centavos == null || isNaN(centavos)) return "$0.00";
  const abs = Math.abs(centavos);
  const sign = centavos < 0 ? "-" : "";
  return `${sign}$${(abs / 100).toFixed(2)}`;
}

export function centsToNumber(centavos: number): number {
  return centavos / 100;
}
