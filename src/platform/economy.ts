// Pure economy rules shared between server and client: 30% market fee, RAP, resale validation, countdowns.

export const MARKET_FEE_RATE = 0.30;
export const MIN_RESALE_PRICE_BUX = 2;
export const MIN_TRADE_BUX = 2;
export const MAX_RESALE_PRICE_BUX = 1_000_000;
export const MAX_TRADE_ITEMS_PER_SIDE = 4;
export const TRADE_EXPIRY_MS = 7 * 86_400_000;
export const RAP_WINDOW = 10;

export function computeSellerPayout(grossBux: number): { net: number; fee: number } {
  const gross = Math.max(0, Math.floor(Number(grossBux) || 0));
  if (gross <= 0) return { net: 0, fee: 0 };
  const net = Math.floor(gross * (1 - MARKET_FEE_RATE));
  return { net, fee: gross - net };
}

export function computeRap(recentSales: readonly number[]): number | null {
  if (!recentSales || recentSales.length === 0) return null;
  const slice = recentSales.slice(-RAP_WINDOW);
  const sum = slice.reduce((acc, n) => acc + n, 0);
  return Math.round(sum / slice.length);
}

export function validateResalePrice(raw: unknown): { ok: true; price: number } | { ok: false; error: string } {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < MIN_RESALE_PRICE_BUX || n > MAX_RESALE_PRICE_BUX) {
    return {
      ok: false,
      error: `Resale price must be a whole number between ${MIN_RESALE_PRICE_BUX} and ${MAX_RESALE_PRICE_BUX.toLocaleString('en-US')} R$.`,
    };
  }
  return { ok: true, price: n };
}

export function formatCountdown(msRemaining: number): string {
  const totalSec = Math.max(0, Math.floor(msRemaining / 1000));
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}
