export const mockCreditSchema: string;
export const FISHPI_MINE_JUDGE_ID: string;
export const FISHPI_LOCAL_GAME_ALIAS: string;
export const FISHPI_LOCAL_GAME_DEFAULT_URL: string;
export const FISHPI_LOCAL_PAGE_IDENTITY_KEYS: string;
export const FISHPI_LOCAL_CLAIM_PRIVATE_JWK: {
  kty: string;
  crv: string;
  x: string;
  y: string;
  d: string;
};
export const FISHPI_LOCAL_CLAIM_PUBLIC_JWK: {
  kty: string;
  crv: string;
  x: string;
  y: string;
};
export function mockNotification(order: {
  merchant: string;
  trade: string;
  amount: number;
}): string;
export function signLocalKd4Voucher(input: {
  hongbao: string;
  openedAt: number;
  userId: number;
  points: number;
  kid?: string;
}): Promise<string>;
export function signLocalKd3Voucher(input: {
  openedAt: number;
  userId: number;
  points: number;
  kid?: string;
}): Promise<string>;
