import {
  acquireExecutionLock,
  renewExecutionLock,
  releaseExecutionLock
} from "./ctrader-d1-store.js";
import { readCTraderEngineConfig } from "./ctrader-engine-config-store.js";
import { readCTraderEngineStatus } from "./ctrader-engine-status-store.js";
import { loadUsableCTraderToken } from "./ctrader-token-service.js";
import { CTraderDemoSession } from "./ctrader-demo-session.js";
import {
  appendCTraderEngineEvent,
  readCTraderActivePosition,
  readUnresolvedCTraderOrderIntents
} from "./ctrader-execution-recovery-store.js";
import {
  assertNoUnresolvedCTraderOrderIntents,
  reconcileCTraderPositionState
} from "./ctrader-execution-reconciliation.js";
import { resolvePersistedCTraderFilledIntent } from "./ctrader-order-intent-recovery.js";
import { resolveCTraderIntentFromOrderHistory } from "./ctrader-historical-order-recovery.js";
import { evaluateCTraderDemoSession } from "./ctrader-session-guard.js";

const DEFAULT_SERVICES = {
  readConfig: readCTraderEngineConfig,
  readStatus: readCTraderEngineStatus,
  loadToken: loadUsableCTraderToken,
  acquireLock: acquireExecutionLock,
  renewLock: renewExecutionLock,
  releaseLock: releaseExecutionLock,
  readPosition: readCTraderActivePosition,
  readIntents: readUnresolvedCTraderOrderIntents,
  appendEvent: appendCTraderEngineEvent,
  reconcilePosition: reconcileCTraderPositionState,
  assertNoUnresolved: assertNoUnresolvedCTraderOrderIntents,
  resolvePersistedFilledIntent: resolvePersistedCTraderFilledIntent,
  resolveHistoricalOrderIntent: resolveCTraderIntentFromOrderHistory,
  evaluateSession: evaluateCTraderDemoSession
};

/**
 * Establish a short-lived, authenticated demo session and reconcile all durable
 * recovery state before a future strategy cycle is allowed to evaluate an entry.
 * This function intentionally DOES NOT place, amend, or close broker orders.
 */
export async function reconcileCTraderDemoCycle({
  db,
  env,
  nowMs = Date.now(),
  sessionFactory = () => new CTraderDemoSession(),
  services = {},
  runCycle = null,
  clock = Date.now
}) {
  const api = { ...DEFAULT_SERVICES, ...services };
  if (!db || typeof db.prepare !== "function" ||
      !env || typeof env.CTRADER_TOKEN_ENCRYPTION_KEY !== "string" ||
      typeof env.CTRADER_CLIENT_ID !== "string" ||
      typeof env.CTRADER_CLIENT_SECRET !== "string" ||
      !Number.isSafeInteger(nowMs) || nowMs <= 0 || typeof clock !== "function") {
    return { safe: false, status: "BLOCKED", reason: "CYCLE_CONFIGURATION_INCOMPLETE" };
  }

  let lock = null;
  let session = null;
  let failureStage = "INITIALIZATION";
  try {
    failureStage = "LOAD_CONFIGURATION_AND_STATUS";
    const [savedConfig, savedStatus] = await Promise.all([
      api.readConfig(db), api.readStatus(db)
    ]);
    const config = savedConfig?.config;
    if (!config || config.environment !== "demo" || config.enabled !== true ||
        config.maxRiskPerTradePct !== 0.5 || config.maxDailyLossPct !== 2 ||
        config.maxOpenPositions !== 1) {
      return { safe: false, status: "PAUSED", reason: "DEMO_AUTOMATION_NOT_ENABLED_OR_CONFIG_INVALID" };
    }
    if (!savedStatus?.connected || savedStatus.environment !== "demo" ||
        savedStatus.isLive !== false || savedStatus.access !== "trading" ||
        savedStatus.permissionScope !== 1 || savedStatus.liveTradingEnabled !== false) {
      return { safe: false, status: "BLOCKED", reason: "VERIFIED_DEMO_TRADING_AUTHORIZATION_REQUIRED" };
    }

    failureStage = "LOAD_DEMO_TRADING_TOKEN";
    const token = await api.loadToken({
      db,
      tokenKind: "trading",
      encryptionKey: env.CTRADER_TOKEN_ENCRYPTION_KEY,
      clientId: env.CTRADER_CLIENT_ID,
      clientSecret: env.CTRADER_CLIENT_SECRET,
      nowMs
    });
    if (!token || token.environment !== "demo" || token.access !== "trading" ||
        String(token.accountId ?? "") === "" ||
        !Number.isSafeInteger(token.expiresAt) || token.expiresAt <= nowMs) {
      return { safe: false, status: "BLOCKED", reason: "DEMO_TRADING_TOKEN_UNAVAILABLE" };
    }

    failureStage = "ACQUIRE_EXECUTION_LEASE";
    const lockId = crypto.randomUUID();
    const lockName = `ctrader-demo-${token.accountId}`;
    const leaseNowMs = clock();
    if (!Number.isSafeInteger(leaseNowMs) || leaseNowMs <= 0) {
      throw new Error("Invalid execution lease clock.");
    }
    lock = await api.acquireLock(db, lockName, lockId, leaseNowMs, 300_000);
    if (!lock) return { safe: false, status: "BLOCKED", reason: "EXECUTION_LOCKED" };

    failureStage = "CONNECT_AND_AUTHORIZE_DEMO_SESSION";
    session = sessionFactory();
    await session.connect();
    await session.authorize(
      token.accessToken, token.accountId, env.CTRADER_CLIENT_ID, env.CTRADER_CLIENT_SECRET
    );
    failureStage = "RECONCILE_BROKER_STATE";
    const brokerState = await session.reconcile();
    if (!brokerState || !Array.isArray(brokerState.positions) || !Array.isArray(brokerState.orders)) {
      throw new Error("Broker reconciliation response is incomplete.");
    }

    failureStage = "LOAD_AND_RECOVER_DURABLE_EXECUTION_STATE";
    let [storedPosition, loadedIntents] = await Promise.all([
      api.readPosition(db, token.accountId),
      api.readIntents(db, token.accountId)
    ]);
    let unresolvedIntents = loadedIntents;
    // Repair the narrow crash window before comparing broker and D1 position
    // snapshots. A previously saved, exact-clientOrderId broker-confirmed
    // position is the only evidence this recovery helper may use.
    let intentState = api.assertNoUnresolved(unresolvedIntents);
    if (!intentState.safe) {
      const recovered = await api.resolvePersistedFilledIntent({
        db,
        accountId: token.accountId,
        unresolvedIntents,
        storedPosition,
        brokerPositions: brokerState.positions,
        nowMs
      });
      if (recovered.safe && recovered.resolved > 0) {
        await api.appendEvent(db, {
          accountId: token.accountId,
          eventType: "ORDER_INTENT_RECOVERED_FROM_DURABLE_POSITION",
          event: { clientOrderId: recovered.clientOrderId, positionId: recovered.positionId },
          nowMs
        });
        unresolvedIntents = await api.readIntents(db, token.accountId);
        intentState = api.assertNoUnresolved(unresolvedIntents);
      }

      // If the exact durable-position crash-window repair cannot resolve the
      // intent, consult broker history. Only exact clientOrderId + complete
      // deals + one protected open position can transition it to FILLED.
      if (!intentState.safe && unresolvedIntents.length === 1) {
        const historical = await api.resolveHistoricalOrderIntent({
          db, session, accountId: token.accountId,
          intentRecord: unresolvedIntents[0],
          brokerPositions: brokerState.positions,
          nowMs
        });
        if (historical.safe && historical.resolved > 0) {
          await api.appendEvent(db, {
            accountId: token.accountId,
            eventType: "ORDER_INTENT_RECOVERED_FROM_HISTORICAL_ORDER",
            event: { clientOrderId: historical.clientOrderId, positionId: historical.positionId },
            nowMs
          });
          unresolvedIntents = await api.readIntents(db, token.accountId);
          intentState = api.assertNoUnresolved(unresolvedIntents);
          // The historical resolver may have just persisted the broker
          // position. Refresh D1 before comparing snapshots; using the earlier
          // null/stale snapshot would incorrectly block a correctly recovered fill.
          storedPosition = await api.readPosition(db, token.accountId);
        }
      }
    }

    // Only after exact-ID recovery attempts do we enforce the normal
    // broker-versus-D1 position consistency gate.
    failureStage = "RECONCILE_BROKER_AND_D1_POSITIONS";
    const positionState = api.reconcilePosition({
      brokerPositions: brokerState.positions,
      storedPosition
    });
    if (!positionState.safe) {
      await api.appendEvent(db, {
        accountId: token.accountId,
        eventType: "BROKER_D1_MISMATCH",
        event: { reason: positionState.reason, mismatches: positionState.mismatches ?? [] },
        nowMs
      });
      return {
        safe: false, status: "BLOCKED",
        reason: positionState.reason,
        brokerPositionCount: brokerState.positions.length
      };
    }
    if (!intentState.safe) {
      await api.appendEvent(db, {
        accountId: token.accountId,
        eventType: "UNRESOLVED_ORDER_INTENT",
        event: { count: unresolvedIntents.length },
        nowMs
      });
      return { safe: false, status: "BLOCKED", reason: "UNRESOLVED_ORDER_INTENT" };
    }
    if (brokerState.orders.length > 0) {
      await api.appendEvent(db, {
        accountId: token.accountId,
        eventType: "PENDING_BROKER_ORDER",
        event: { count: brokerState.orders.length },
        nowMs
      });
      return { safe: false, status: "BLOCKED", reason: "PENDING_BROKER_ORDER" };
    }

    failureStage = "VALIDATE_DEMO_SESSION_FRESHNESS";
    const sessionGate = api.evaluateSession({
      liveTradingEnabled: false,
      automationEnabled: true,
      connected: true,
      authenticated: true,
      environment: "demo",
      isLive: false,
      permissionScope: 1,
      lastHeartbeatAt: session.lastMessageAt
    }, nowMs);
    if (!sessionGate.allowed) {
      return { safe: false, status: "BLOCKED", reason: "DEMO_SESSION_GUARD_REJECTED" };
    }

    failureStage = "RECORD_PREFLIGHT_RECONCILIATION";
    await api.appendEvent(db, {
      accountId: token.accountId,
      eventType: "CYCLE_PREFLIGHT_RECONCILED",
      event: { state: positionState.state, brokerPositionCount: brokerState.positions.length },
      nowMs
    });
    if (runCycle !== null) {
      if (typeof runCycle !== "function") throw new Error("Invalid cTrader cycle callback.");
      // Broker authentication and restart recovery can consume meaningful time.
      // Renew the account lease immediately before any strategy/management
      // callback can submit, amend, or close a broker order.
      failureStage = "RENEW_EXECUTION_LEASE";
      const renewalNowMs = clock();
      if (!Number.isSafeInteger(renewalNowMs) || renewalNowMs <= 0) {
        throw new Error("Invalid execution lease clock.");
      }
      const renewedLock = await api.renewLock(
        db, lock.lockName, lock.lockId, renewalNowMs, 300_000
      );
      if (!renewedLock) {
        return { safe: false, status: "BLOCKED", reason: "EXECUTION_LOCK_LEASE_LOST" };
      }
      lock = renewedLock;
      failureStage = "RUN_STRATEGY_OR_POSITION_MANAGEMENT_CALLBACK";
      const cycleResult = await runCycle({
        db, env, session, accountId: token.accountId, config,
        position: positionState, storedPosition, brokerState, nowMs
      });
      if (!cycleResult || typeof cycleResult !== "object" || Array.isArray(cycleResult)) {
        throw new Error("cTrader cycle callback must return a result object.");
      }
      return {
        ...cycleResult,
        preflight: {
          status: "RECONCILED",
          accountId: token.accountId,
          state: positionState.state
        }
      };
    }
    return {
      safe: true,
      status: "RECONCILED",
      state: positionState.state,
      accountId: token.accountId,
      config,
      position: positionState
    };
  } catch {
    return {
      safe: false,
      status: "BLOCKED",
      reason: "DEMO_CYCLE_PREFLIGHT_FAILED",
      failureStage
    };
  } finally {
    if (session) {
      try { await session.close(); } catch { /* close is best-effort; no order is submitted here */ }
    }
    if (lock) {
      try { await api.releaseLock(db, lock.lockName, lock.lockId); } catch { /* lease expires safely */ }
    }
  }
}
