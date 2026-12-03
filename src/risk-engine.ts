export interface RiskRuleSet {
  paperTradingOnly: true;
  trackedWalletMinimumBuyUsd: number;
  standardPositionPercent: number;
  strongSignalPositionPercent: number;
  aggressivePositionPercent: number;
  aggressivePositionEnabled: false;
  stopLossPercent: number;
  btcHourlyDropTriggerPercent: number;
  minimumLiquidityUsd: number | null;
  maximumTop10HolderPercent: number | null;
  maximumMarketCapUsd: number | null;
}

export const RISK_RULES: RiskRuleSet = {
  paperTradingOnly: true,
  trackedWalletMinimumBuyUsd: 100,
  standardPositionPercent: 5,
  strongSignalPositionPercent: 8,
  aggressivePositionPercent: 40,
  aggressivePositionEnabled: false,
  stopLossPercent: 20,
  btcHourlyDropTriggerPercent: 2.5,
  // Do not invent the missing thresholds from the source demonstration.
  minimumLiquidityUsd: null,
  maximumTop10HolderPercent: null,
  maximumMarketCapUsd: null
};

export interface EntryRiskInput {
  priceUsd: number | null;
  liquidityUsd: number | null;
  marketCapUsd: number | null;
  top10HolderPercent: number | null;
  mintAuthorityRevoked: boolean | null;
  freezeAuthorityRevoked: boolean | null;
  btcHourlyChangePercent: number | null;
  trendPass: boolean | null;
  marketDataFresh: boolean;
}

export interface EntryRiskResult {
  approved: boolean;
  positionTiersAllowed: number[];
  reasons: string[];
  missingEvidence: string[];
}

export function validatePaperEntry(input: EntryRiskInput): EntryRiskResult {
  const reasons: string[] = [];
  const missingEvidence: string[] = [];

  if (!input.marketDataFresh) reasons.push("Market data is stale.");
  if (input.priceUsd === null || !Number.isFinite(input.priceUsd) || input.priceUsd <= 0) {
    missingEvidence.push("A valid current token price is required.");
  }

  if (RISK_RULES.minimumLiquidityUsd === null) {
    missingEvidence.push("Minimum liquidity threshold has not been configured.");
  } else if (input.liquidityUsd === null) {
    missingEvidence.push("Token liquidity data is unavailable.");
  } else if (input.liquidityUsd < RISK_RULES.minimumLiquidityUsd) {
    reasons.push("Token liquidity is below the configured minimum.");
  }

  if (RISK_RULES.maximumTop10HolderPercent === null) {
    missingEvidence.push("Maximum top-10 holder concentration threshold has not been configured.");
  } else if (input.top10HolderPercent === null) {
    missingEvidence.push("Holder distribution data is unavailable.");
  } else if (input.top10HolderPercent > RISK_RULES.maximumTop10HolderPercent) {
    reasons.push("Top-10 holder concentration exceeds the configured maximum.");
  }

  if (input.mintAuthorityRevoked !== true) {
    if (input.mintAuthorityRevoked === null) missingEvidence.push("Mint-authority status is unavailable.");
    else reasons.push("Mint authority has not been revoked.");
  }
  if (input.freezeAuthorityRevoked !== true) {
    if (input.freezeAuthorityRevoked === null) missingEvidence.push("Freeze-authority status is unavailable.");
    else reasons.push("Freeze authority has not been revoked.");
  }

  if (RISK_RULES.maximumMarketCapUsd !== null) {
    if (input.marketCapUsd === null) missingEvidence.push("Market-cap data is unavailable.");
    else if (input.marketCapUsd > RISK_RULES.maximumMarketCapUsd) {
      reasons.push("Market cap exceeds the configured maximum.");
    }
  }

  if (input.btcHourlyChangePercent === null) {
    missingEvidence.push("BTC one-hour change is unavailable.");
  } else if (input.btcHourlyChangePercent <= -RISK_RULES.btcHourlyDropTriggerPercent) {
    reasons.push("BTC has crossed the hourly risk-off threshold.");
  }

  if (input.trendPass === null) missingEvidence.push("Trend confirmation is unavailable.");
  else if (!input.trendPass) reasons.push("Trend confirmation failed.");

  const approved = reasons.length === 0 && missingEvidence.length === 0;
  return {
    approved,
    positionTiersAllowed: approved
      ? [RISK_RULES.standardPositionPercent, RISK_RULES.strongSignalPositionPercent]
      : [],
    reasons,
    missingEvidence
  };
}
