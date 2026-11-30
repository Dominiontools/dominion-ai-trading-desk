import { getCloudflareContext } from "@opennextjs/cloudflare";

export type CTraderRuntimeEnv = {
  CTRADER_DB?: any;
  CRYPTO_PHONE_BRIDGE_SECRET?: string;
  CTRADER_CLIENT_ID?: string;
  CTRADER_CLIENT_SECRET?: string;
  CTRADER_REDIRECT_URI?: string;
  CTRADER_TOKEN_ENCRYPTION_KEY?: string;
  DOMINION_ADMIN_PASSWORD?: string;
  DOMINION_SESSION_SECRET?: string;
};

export function getCTraderRuntimeEnv(): CTraderRuntimeEnv {
  return getCloudflareContext().env as unknown as CTraderRuntimeEnv;
}
