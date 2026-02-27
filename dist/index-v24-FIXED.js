"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
const client_1 = require("./client");
const market_1 = require("./market");
const websocket_1 = require("./websocket");
const trade_1 = require("./trade");
const discovery_1 = require("./discovery");
const oracle_1 = require("./oracle");
const clob_client_1 = require("@polymarket/clob-client");
const fs = __importStar(require("fs"));
const util = __importStar(require("util"));
// --- GLOBAL LOGGER SETUP ---
const logFileName = `bot-run-${new Date().toISOString().replace(/T/, '_').replace(/:/g, '-').split('.')[0]}.log`;
const logFile = fs.createWriteStream(logFileName, { flags: 'a' });
const logStdout = process.stdout;
const logStderr = process.stderr;
console.log = function (...args) {
    const output = util.format.apply(null, args) + '\n';
    logFile.write(output);
    logStdout.write(output);
};
console.error = function (...args) {
    const output = util.format.apply(null, args) + '\n';
    logFile.write(output);
    logStderr.write(output);
};
// ---------------------------
// === V24 RISK MANAGEMENT CONFIG ===
const ACCOUNT_BALANCE = 5.0; // Update this manually or fetch from wallet
const RISK_PERCENT = 0.5; // 5% risk per trade
const MAX_USD = 1.10; // $0.75
// === V24 TP/SL CONFIG (1:1 Risk/Reward) ===
const TP_MULTIPLIER = 1.12; // +12% profit
const SL_MULTIPLIER = 0.88; // -12% loss
const EMERGENCY_SL_MULTIPLIER = 0.65; // -35% HARD KILL SWITCH
// === V24 SIGNAL CONFIRMATION CONFIG ===
const DELTA_THRESHOLD = 30; // Minimum $30 delta (filter noise)
const DELTA_MAX = 60; // Maximum $60 delta (avoid exhausted moves)
const CONFIRMATION_COUNT = 3; // Need 3 consecutive signals (was 1)
// State management
let currentMarketTokenId = null;
let currentSubscription = null;
let client;
let baselineBtcPrice = null;
let simulationInterval = null;
let lockedPriceToBeat = null;
let lastLockedMinute = -1;
let lastIntervalBaseline = null;
const runBotLoop = async () => {
    try {
        // 1. Dynamic Market Discovery
        const marketTokens = await (0, discovery_1.findActiveMarket)();
        if (!marketTokens) {
            console.log('No active market found. Retrying in next interval.');
            return;
        }
        const { upTokenId, downTokenId } = marketTokens;
        // 2. Check if we need to rotate
        if (upTokenId !== currentMarketTokenId) {
            console.log(`\n>>> MARKET ROTATION DETECTED <<<`);
            console.log(`Old Token ID: ${currentMarketTokenId || 'None'}`);
            console.log(`New Token ID (UP): ${upTokenId}\n`);
            // Clean up old connection
            if (currentSubscription) {
                console.log('Closing existing WebSocket connection...');
                currentSubscription.close();
                currentSubscription = null;
                if (simulationInterval)
                    clearInterval(simulationInterval);
                simulationInterval = null;
            }
            // Update state
            currentMarketTokenId = upTokenId;
            baselineBtcPrice = null;
            let currentPosition = 'NONE';
            // V24 Trade Memory State
            let heldTokenId = null;
            let heldEntryPrice = 0;
            let heldShares = 0;
            let trailingHighBid = 0; // Track peak price for trailing stop
            // V24 Signal Confirmation State
            let consecutiveBullishDeltas = 0;
            let consecutiveBearishDeltas = 0;
            // Independent Price States
            let latestBestAskUp = null;
            let latestBestBidUp = null;
            let latestBestAskDown = null;
            let latestBestBidDown = null;
            console.log(`[V24.2 CONTRARIAN Strategy] New market detected. Resetting state. Waiting for Oracle...`);
            console.log(`[V24.2 Config] Max Risk: $${MAX_USD.toFixed(2)} (${(RISK_PERCENT * 100)}% of $${ACCOUNT_BALANCE})`);
            console.log(`[V24.2 Config] TP: +${((TP_MULTIPLIER - 1) * 100).toFixed(0)}% | SL: -${((1 - SL_MULTIPLIER) * 100).toFixed(0)}% | Emergency SL: -${((1 - EMERGENCY_SL_MULTIPLIER) * 100).toFixed(0)}%`);
            console.log(`[V24.2 Config] Delta Range: $${DELTA_THRESHOLD}-${DELTA_MAX} | Confirmation: ${CONFIRMATION_COUNT}x signals`);
            console.log(`[V24.2 Config] ⚠️ CONTRARIAN MODE: Fade overbought/oversold (signal reversed)\n`);
            // Strategy: Use Locked Price as Baseline
            const currentSeconds = new Date().getSeconds();
            if (currentSeconds < 10) {
                baselineBtcPrice = null;
                console.log(`[Strategy] Market rotated. Waiting for the official 00:03 Clock Sync to lock the new baseline...`);
            }
            else if (lockedPriceToBeat !== null) {
                baselineBtcPrice = lockedPriceToBeat;
                console.log(`[Strategy] Joined mid-interval. Baseline set to existing Locked Price: $${baselineBtcPrice}`);
            }
            else {
                baselineBtcPrice = null;
                console.warn(`[Strategy] Warning: No locked price available. Trading skipped for this cycle.`);
            }
            // === V24 MAIN TRADING LOOP ===
            if (simulationInterval)
                clearInterval(simulationInterval);
            simulationInterval = setInterval(async () => {
                const currentBtcPrice = (0, oracle_1.getCurrentBtcPrice)();
                const binancePrice = (0, oracle_1.getBinanceBtcPrice)();
                const now = new Date();
                const minutes = now.getMinutes();
                const seconds = now.getSeconds();
                const secondsRemaining = (5 - (minutes % 5)) * 60 - seconds;
                // Only operate if we have baseline
                if (baselineBtcPrice === null || currentBtcPrice === null)
                    return;
                // === PART A: EMERGENCY KILL SWITCH (HIGHEST PRIORITY) ===
                if (currentPosition === 'DONE' && heldTokenId) {
                    const isUp = heldTokenId === upTokenId;
                    const currentBid = isUp ? latestBestBidUp : latestBestBidDown;
                    if (currentBid !== null) {
                        // IMMEDIATE HARD CUT at -35%
                        if (currentBid <= heldEntryPrice * EMERGENCY_SL_MULTIPLIER) {
                            console.log(`\n🚨🚨🚨 EMERGENCY KILL SWITCH TRIGGERED 🚨🚨🚨`);
                            console.log(`>>> Entry: $${heldEntryPrice} | Current: $${currentBid} | Loss: ${(((currentBid - heldEntryPrice) / heldEntryPrice) * 100).toFixed(1)}%`);
                            console.log(`>>> FORCE SELLING ${heldShares} shares at ANY PRICE <<<\n`);
                            currentPosition = 'EXITING';
                            const safeSellShares = Math.floor(heldShares * 0.98 * 100) / 100; // 98% to avoid rounding issues
                            try {
                                const res = await (0, trade_1.placeLimitOrder)(client, heldTokenId, clob_client_1.Side.SELL, currentBid, safeSellShares);
                                if (res && res.errorMsg === '') {
                                    console.log(`>>> [EMERGENCY EXIT SUCCESS] Dumped position. <<<\n`);
                                    await (0, trade_1.cancelAllOrders)(client);
                                    currentPosition = 'NONE';
                                    heldTokenId = null;
                                    trailingHighBid = 0;
                                }
                                else {
                                    console.log(`>>> [EMERGENCY EXIT FAILED] ${res?.errorMsg}. Keeping DONE state to retry. <<<\n`);
                                    await (0, trade_1.cancelAllOrders)(client);
                                    currentPosition = 'DONE'; // DO NOT FORGET
                                }
                            }
                            catch (e) {
                                console.error('[EMERGENCY EXIT ERROR]', e);
                                console.log(`>>> [AMNESIA FIX] Exception in emergency sell. Staying DONE. <<<`);
                                await (0, trade_1.cancelAllOrders)(client);
                                currentPosition = 'DONE'; // DO NOT FORGET
                            }
                            return; // Exit immediately
                        }
                    }
                }
                // === PART B: ACTIVE TRADE MANAGEMENT (TP/SL/TRAILING) ===
                if (currentPosition === 'DONE' && heldTokenId) {
                    const isUp = heldTokenId === upTokenId;
                    const currentBid = isUp ? latestBestBidUp : latestBestBidDown;
                    if (currentBid !== null) {
                        // Update trailing high
                        if (currentBid > trailingHighBid) {
                            trailingHighBid = currentBid;
                        }
                        const tpTarget = (heldEntryPrice * TP_MULTIPLIER).toFixed(4);
                        const slTarget = (heldEntryPrice * SL_MULTIPLIER).toFixed(4);
                        const pnlPercent = (((currentBid - heldEntryPrice) / heldEntryPrice) * 100).toFixed(1);
                        const peakPnl = (((trailingHighBid - heldEntryPrice) / heldEntryPrice) * 100).toFixed(1);
                        console.log(`[RADAR] Holding ${isUp ? 'UP' : 'DOWN'} | Entry: $${heldEntryPrice.toFixed(4)} | Live: $${currentBid.toFixed(4)} (PnL: ${pnlPercent}%) | Peak: ${peakPnl}% | TP: $${tpTarget} | SL: $${slTarget} | Time: ${secondsRemaining}s`);
                        let shouldSell = false;
                        let sellReason = "";
                        // 1. Take Profit: +12%
                        if (currentBid >= heldEntryPrice * TP_MULTIPLIER) {
                            shouldSell = true;
                            sellReason = `TAKE PROFIT (+${((TP_MULTIPLIER - 1) * 100).toFixed(0)}%) 🎯`;
                        }
                        // 2. Stop Loss: -12%
                        else if (currentBid <= heldEntryPrice * SL_MULTIPLIER) {
                            shouldSell = true;
                            sellReason = `STOP LOSS (-${((1 - SL_MULTIPLIER) * 100).toFixed(0)}%) ✂️`;
                        }
                        // 3. Trailing Stop: Lock profit if price drops 5% from peak (and we're +5% from entry)
                        else if (trailingHighBid > heldEntryPrice * 1.05 && currentBid < trailingHighBid * 0.95) {
                            shouldSell = true;
                            sellReason = `TRAILING STOP (Lock +${((trailingHighBid / heldEntryPrice - 1) * 100).toFixed(1)}% profit) 🔒`;
                        }
                        // 4. Time-based: 15s left and losing
                        else if (secondsRemaining <= 15 && currentBid < heldEntryPrice * 0.98) {
                            shouldSell = true;
                            sellReason = `TIME EXPIRED CUT LOSS ⏰`;
                        }
                        if (shouldSell) {
                            const safeSellShares = Math.floor(heldShares * 0.98 * 100) / 100;
                            console.log(`\n>>> [V24 EXIT] ${sellReason}. Selling ${safeSellShares} shares at $${currentBid}. <<<`);
                            currentPosition = 'EXITING';
                            (0, trade_1.placeLimitOrder)(client, heldTokenId, clob_client_1.Side.SELL, currentBid, safeSellShares).then(async (res) => {
                                if (res && res.errorMsg === '') {
                                    const profit = ((currentBid - heldEntryPrice) * safeSellShares).toFixed(2);
                                    console.log(`>>> [EXIT SUCCESS] Sold ${safeSellShares} shares. P&L: $${profit} <<<\n`);
                                    // ✅ FIX #1: Only reset state on successful sell
                                    await (0, trade_1.cancelAllOrders)(client);
                                    currentPosition = 'NONE';
                                    heldTokenId = null;
                                    trailingHighBid = 0;
                                }
                                else {
                                    console.log(`>>> [EXIT FAILED] ${res?.errorMsg || 'Unknown error'} <<<\n`);
                                    // ❌ DO NOT RESET STATE - Keep trying to sell
                                    console.log(`>>> [AMNESIA FIX] Keeping position DONE. Will retry sell on next loop. <<<`);
                                    await (0, trade_1.cancelAllOrders)(client);
                                    currentPosition = 'DONE'; // Stay in DONE state
                                }
                            }).catch(async (e) => {
                                console.error('[EXIT ERROR]', e);
                                // ❌ DO NOT RESET STATE - Keep position memory
                                console.log(`>>> [AMNESIA FIX] Exception caught. Keeping position DONE. Will retry. <<<`);
                                await (0, trade_1.cancelAllOrders)(client);
                                currentPosition = 'DONE'; // Stay in DONE state
                            });
                        }
                    }
                }
                // === PART C: ENTRY LOGIC (V24.2 CONTRARIAN - EMERGENCY FIX) ===
                // Time Window: Tighter window 180s-120s (avoid late/early entries)
                if (currentPosition === 'NONE' && secondsRemaining <= 180 && secondsRemaining >= 120) {
                    if (binancePrice !== null && currentBtcPrice !== null) {
                        const futureSightDelta = binancePrice - currentBtcPrice;
                        // ⚠️ CONTRARIAN STRATEGY: FADE THE MOVE (reverse signal)
                        // When Binance leads big = overbought → correction coming
                        // Old strategy: Delta +$50 → Buy UP (LOST 17/17 trades)
                        // New strategy: Delta +$50 → Buy DOWN (fade the pump)
                        // Positive Delta = Overbought → BUY DOWN (contrarian)
                        if (futureSightDelta > DELTA_THRESHOLD && futureSightDelta < DELTA_MAX) {
                            consecutiveBullishDeltas++;
                            consecutiveBearishDeltas = 0;
                            if (consecutiveBullishDeltas >= CONFIRMATION_COUNT) {
                                const targetAsk = latestBestAskDown; // ✅ REVERSED: Buy DOWN when delta positive
                                if (targetAsk !== null && targetAsk <= 0.70) {
                                    const calculatedShares = Math.floor((MAX_USD / targetAsk) * 10) / 10;
                                    currentPosition = 'ENTERING';
                                    console.log(`\n>>> [V24.2 CONTRARIAN ENTRY] FADE THE PUMP! Delta: +$${futureSightDelta.toFixed(2)} (${consecutiveBullishDeltas}x confirmed). Buying DOWN at $${targetAsk}. Shares: ${calculatedShares} ($${MAX_USD.toFixed(2)}) <<<`);
                                    (0, trade_1.placeLimitOrder)(client, downTokenId, clob_client_1.Side.BUY, targetAsk, calculatedShares).then(async (res) => {
                                        const takingAmount = res?.takingAmount ? parseFloat(res.takingAmount) : 0;
                                        if (res && (res.status === 'matched' || takingAmount > 0)) {
                                            console.log(`>>> [VERIFIED] BOUGHT DOWN at $${targetAsk}! Shares: ${takingAmount || calculatedShares} <<<\n`);
                                            heldTokenId = downTokenId;
                                            heldEntryPrice = targetAsk;
                                            heldShares = takingAmount || calculatedShares;
                                            trailingHighBid = targetAsk;
                                            currentPosition = 'DONE';
                                            consecutiveBullishDeltas = 0;
                                        }
                                        else {
                                            await (0, trade_1.cancelAllOrders)(client);
                                            currentPosition = 'NONE';
                                        }
                                    }).catch(async () => {
                                        await (0, trade_1.cancelAllOrders)(client);
                                        currentPosition = 'NONE';
                                    });
                                }
                            }
                            else {
                                console.log(`[Contrarian Signal] Overbought detected (+$${futureSightDelta.toFixed(2)}) [${consecutiveBullishDeltas}/${CONFIRMATION_COUNT}] → Will fade if confirmed`);
                            }
                        }
                        // Negative Delta = Oversold → BUY UP (contrarian)
                        else if (futureSightDelta < -DELTA_THRESHOLD && futureSightDelta > -DELTA_MAX) {
                            consecutiveBearishDeltas++;
                            consecutiveBullishDeltas = 0;
                            if (consecutiveBearishDeltas >= CONFIRMATION_COUNT) {
                                const targetAsk = latestBestAskUp; // ✅ REVERSED: Buy UP when delta negative
                                if (targetAsk !== null && targetAsk <= 0.70) {
                                    const calculatedShares = Math.floor((MAX_USD / targetAsk) * 10) / 10;
                                    currentPosition = 'ENTERING';
                                    console.log(`\n>>> [V24.2 CONTRARIAN ENTRY] FADE THE DUMP! Delta: -$${Math.abs(futureSightDelta).toFixed(2)} (${consecutiveBearishDeltas}x confirmed). Buying UP at $${targetAsk}. Shares: ${calculatedShares} ($${MAX_USD.toFixed(2)}) <<<`);
                                    (0, trade_1.placeLimitOrder)(client, upTokenId, clob_client_1.Side.BUY, targetAsk, calculatedShares).then(async (res) => {
                                        const takingAmount = res?.takingAmount ? parseFloat(res.takingAmount) : 0;
                                        if (res && (res.status === 'matched' || takingAmount > 0)) {
                                            console.log(`>>> [VERIFIED] BOUGHT UP at $${targetAsk}! Shares: ${takingAmount || calculatedShares} <<<\n`);
                                            heldTokenId = upTokenId;
                                            heldEntryPrice = targetAsk;
                                            heldShares = takingAmount || calculatedShares;
                                            trailingHighBid = targetAsk;
                                            currentPosition = 'DONE';
                                            consecutiveBearishDeltas = 0;
                                        }
                                        else {
                                            await (0, trade_1.cancelAllOrders)(client);
                                            currentPosition = 'NONE';
                                        }
                                    }).catch(async () => {
                                        await (0, trade_1.cancelAllOrders)(client);
                                        currentPosition = 'NONE';
                                    });
                                }
                            }
                            else {
                                console.log(`[Signal] Bearish momentum detected (-$${Math.abs(futureSightDelta).toFixed(2)}) [${consecutiveBearishDeltas}/${CONFIRMATION_COUNT}]`);
                            }
                        }
                        // Neutral zone: reset counters
                        else {
                            if (consecutiveBullishDeltas > 0 || consecutiveBearishDeltas > 0) {
                                console.log(`[Signal] Momentum faded. Resetting confirmation counters.`);
                            }
                            consecutiveBullishDeltas = 0;
                            consecutiveBearishDeltas = 0;
                        }
                    }
                }
            }, 500); // 1-second radar sweep
            // 3. Fetch Initial Orderbooks
            console.log(`Fetching initial orderbooks...`);
            try {
                const orderbookUp = await (0, market_1.fetchOrderBook)(client, upTokenId);
                if (orderbookUp.asks && orderbookUp.asks.length > 0) {
                    latestBestAskUp = Math.min(...orderbookUp.asks.map((a) => parseFloat(a.price)));
                    console.log(`[Strategy] Initialized UP Ask: $${latestBestAskUp}`);
                }
                if (orderbookUp.bids && orderbookUp.bids.length > 0) {
                    latestBestBidUp = Math.max(...orderbookUp.bids.map((b) => parseFloat(b.price)));
                    console.log(`[Strategy] Initialized UP Bid: $${latestBestBidUp}`);
                }
                const orderbookDown = await (0, market_1.fetchOrderBook)(client, downTokenId);
                if (orderbookDown.asks && orderbookDown.asks.length > 0) {
                    latestBestAskDown = Math.min(...orderbookDown.asks.map((a) => parseFloat(a.price)));
                    console.log(`[Strategy] Initialized DOWN Ask: $${latestBestAskDown}`);
                }
                if (orderbookDown.bids && orderbookDown.bids.length > 0) {
                    latestBestBidDown = Math.max(...orderbookDown.bids.map((b) => parseFloat(b.price)));
                    console.log(`[Strategy] Initialized DOWN Bid: $${latestBestBidDown}`);
                }
            }
            catch (error) {
                console.error('Error fetching initial orderbooks:', error);
            }
            // ✅ FIX #2: SET ALLOWANCE FOR NEW TOKENS (fix "not enough allowance" error)
            console.log(`[Allowance Fix] Setting token allowance for UP and DOWN tokens...`);
            try {
                await client.updateBalanceAllowance({ asset_type: clob_client_1.AssetType.CONDITIONAL, token_id: upTokenId });
                console.log(`[Allowance Fix] UP token (${upTokenId.substring(0, 16)}...) allowance set.`);
                await client.updateBalanceAllowance({ asset_type: clob_client_1.AssetType.CONDITIONAL, token_id: downTokenId });
                console.log(`[Allowance Fix] DOWN token (${downTokenId.substring(0, 16)}...) allowance set.`);
            }
            catch (allowanceError) {
                console.error('[Allowance Fix] WARNING: Failed to set allowance. Sells may fail:', allowanceError);
            }
            // 4. Subscribe to Real-Time Updates
            console.log(`Subscribing to real-time updates for UP and DOWN...`);
            const processOrderbookUpdate = (data, isUpToken) => {
                const extractPrice = (item) => {
                    if (typeof item === 'string')
                        return parseFloat(item);
                    if (Array.isArray(item) && item.length > 0)
                        return parseFloat(item[0]);
                    if (item && item.price)
                        return parseFloat(item.price);
                    return NaN;
                };
                if (data.bids && Array.isArray(data.bids)) {
                    const validBids = data.bids.map(extractPrice).filter((p) => !isNaN(p) && p > 0);
                    if (validBids.length > 0) {
                        const highestBid = Math.max(...validBids);
                        if (isUpToken)
                            latestBestBidUp = highestBid;
                        else
                            latestBestBidDown = highestBid;
                    }
                }
                if (data.asks && Array.isArray(data.asks)) {
                    const validAsks = data.asks.map(extractPrice).filter((p) => !isNaN(p) && p > 0);
                    if (validAsks.length > 0) {
                        const lowestAsk = Math.min(...validAsks);
                        if (isUpToken)
                            latestBestAskUp = lowestAsk;
                        else
                            latestBestAskDown = lowestAsk;
                    }
                }
            };
            const subUp = (0, websocket_1.subscribeToOrderBook)(upTokenId, (data) => processOrderbookUpdate(data, true));
            const subDown = (0, websocket_1.subscribeToOrderBook)(downTokenId, (data) => processOrderbookUpdate(data, false));
            currentSubscription = {
                ws: null,
                close: () => {
                    subUp.close();
                    subDown.close();
                }
            };
        }
    }
    catch (error) {
        console.error('Error in bot loop:', error);
    }
};
const main = async () => {
    try {
        console.log('='.repeat(60));
        console.log('🔄 Polymarket Bot V24.2 - CONTRARIAN MODE (EMERGENCY FIX)');
        console.log('⚠️  Signal REVERSED: Fade overbought/oversold moves');
        console.log('='.repeat(60));
        // Initialize Client once
        client = await (0, client_1.initializeClient)();
        console.log('Client initialized successfully.');
        await (0, client_1.displayWalletBalance)();
        // Initialize Oracles
        (0, oracle_1.startOracle)();
        // High-Frequency Clock Sync
        setInterval(() => {
            const now = new Date();
            const minutes = now.getMinutes();
            const seconds = now.getSeconds();
            if (minutes % 5 === 0 && seconds === 3 && minutes !== lastLockedMinute) {
                const price = (0, oracle_1.getCurrentBtcPrice)();
                if (price !== null) {
                    if (lockedPriceToBeat && lockedPriceToBeat > 0) {
                        lastIntervalBaseline = lockedPriceToBeat;
                    }
                    lockedPriceToBeat = price;
                    baselineBtcPrice = price;
                    lastLockedMinute = minutes;
                    console.log(`\n[Clock Sync] EXACTLY ${now.toISOString()} | OFFICIAL Locked Price: $${lockedPriceToBeat} | Prev Baseline: $${lastIntervalBaseline}\n`);
                }
            }
        }, 200);
        // Run immediately
        await runBotLoop();
        // Check for market rotation every 1 second
        setInterval(async () => {
            await runBotLoop();
        }, 1000);
    }
    catch (error) {
        console.error('Fatal startup error:', error);
    }
};
main();
