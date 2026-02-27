import { initializeClient, displayWalletBalance } from './client';
import { fetchOrderBook, printOrderBook } from './market';
import { subscribeToOrderBook } from './websocket';
import { placeLimitOrder, cancelAllOrders } from './trade';
import { findActiveMarket } from './discovery';
import { startOracle, getCurrentBtcPrice, getAggregatedBtcPrice } from './oracle';
import { Side, ClobClient, AssetType } from '@polymarket/clob-client';
import * as fs from 'fs';
import * as util from 'util';

// ============================================
// 🔧 V25 CRITICAL FIXES
// ============================================
// 1. ✅ ALLOWANCE BUG FIXED (approve COLLATERAL at startup)
// 2. ✅ PAPER TRADE MODE (safety switch)
// 3. ✅ POSITION SIZING REVISION (3% risk)
// 4. ✅ TREND FILTER (no tape fighting)
// 5. ✅ AMNESIA FIX (kept from V24.2)
// ============================================

// --- GLOBAL LOGGER SETUP ---
const logFileName = `bot-run-${new Date().toISOString().replace(/T/, '_').replace(/:/g, '-').split('.')[0]}.log`;
const logFile = fs.createWriteStream(logFileName, { flags: 'a' });
const logStdout = process.stdout;
const logStderr = process.stderr;

console.log = function (...args: any[]) {
    const output = util.format.apply(null, args) + '\n';
    logFile.write(output);
    logStdout.write(output);
};

console.error = function (...args: any[]) {
    const output = util.format.apply(null, args) + '\n';
    logFile.write(output);
    logStderr.write(output);
};
// ---------------------------

// ============================================
// 🔥 V25 CRITICAL CONFIG
// ============================================

// 🚨 SAFETY SWITCH: Set to false to enable live trading
const PAPER_TRADE_MODE = true;

// === V25 RISK MANAGEMENT CONFIG ===
const ACCOUNT_BALANCE = 15.0; // Update this manually or fetch from wallet
const RISK_PERCENT = 0.03; // 3% risk per trade (was 50% in V24 lol)
const MAX_USD = ACCOUNT_BALANCE * RISK_PERCENT; // $0.45 per trade

// === V25 TP/SL CONFIG (1:1 Risk/Reward) ===
const TP_MULTIPLIER = 1.12; // +12% profit
const SL_MULTIPLIER = 0.88; // -12% loss
const EMERGENCY_SL_MULTIPLIER = 0.65; // -35% HARD KILL SWITCH

// === V25 SIGNAL CONFIRMATION CONFIG ===
const DELTA_THRESHOLD = 15; // Minimum $30 delta (filter noise)
const DELTA_MAX = 30; // Maximum $60 delta (avoid exhausted moves)
const CONFIRMATION_COUNT = 3; // Need 3 consecutive signals

// === V25 TREND FILTER CONFIG (NEW!) ===
const TREND_THRESHOLD = 5; // 5 consecutive same-direction deltas = strong trend
let trendBullishCount = 0; // Track bullish momentum
let trendBearishCount = 0; // Track bearish momentum

// ============================================
// State management
// ============================================
let currentMarketTokenId: string | null = null;
let currentSubscription: { ws: any, close: () => void } | null = null;
let client: ClobClient;
let baselineBtcPrice: number | null = null;
let simulationInterval: NodeJS.Timeout | null = null;
let lockedPriceToBeat: number | null = null;
let lastLockedMinute: number = -1;
let lastIntervalBaseline: number | null = null;

// ============================================
// 🔧 FIX #1: ROBUST ALLOWANCE APPROVAL
// ============================================
async function approveAllowances(client: ClobClient, upTokenId: string, downTokenId: string): Promise<boolean> {
    try {
        console.log('\n=== ALLOWANCE APPROVAL STARTING ===');
        
        // Step 1: Approve COLLATERAL (USDC) - This is the KEY fix!
        console.log('[Allowance] Approving COLLATERAL (USDC) for trading...');
        await client.updateBalanceAllowance({ asset_type: AssetType.COLLATERAL });
        console.log('[Allowance] ✅ COLLATERAL approved successfully');
        
        // Step 2: Approve UP token
        console.log(`[Allowance] Approving UP token (${upTokenId.substring(0, 16)}...)...`);
        await client.updateBalanceAllowance({ 
            asset_type: AssetType.CONDITIONAL, 
            token_id: upTokenId 
        });
        console.log('[Allowance] ✅ UP token approved');
        
        // Step 3: Approve DOWN token
        console.log(`[Allowance] Approving DOWN token (${downTokenId.substring(0, 16)}...)...`);
        await client.updateBalanceAllowance({ 
            asset_type: AssetType.CONDITIONAL, 
            token_id: downTokenId 
        });
        console.log('[Allowance] ✅ DOWN token approved');
        
        // Wait for blockchain confirmation
        console.log('[Allowance] Waiting 2s for blockchain confirmation...');
        await new Promise(resolve => setTimeout(resolve, 2000));
        
        console.log('=== ALLOWANCE APPROVAL COMPLETE ===\n');
        return true;
    } catch (error) {
        console.error('[Allowance] ❌ CRITICAL ERROR during approval:', error);
        return false;
    }
}

const runBotLoop = async () => {
    try {
        // 1. Dynamic Market Discovery
        const marketTokens = await findActiveMarket();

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
                if (simulationInterval) clearInterval(simulationInterval);
                simulationInterval = null;
            }

            // Update state
            currentMarketTokenId = upTokenId;
            baselineBtcPrice = null;
            let currentPosition: 'NONE' | 'ENTERING' | 'EXITING' | 'DONE' = 'NONE';

            // V25 Trade Memory State
            let heldTokenId: string | null = null;
            let heldEntryPrice: number = 0;
            let heldShares: number = 0;
            let trailingHighBid: number = 0; // Track peak price for trailing stop

            // V25 Signal Confirmation State
            let consecutiveBullishDeltas = 0;
            let consecutiveBearishDeltas = 0;

            // Independent Price States
            let latestBestAskUp: number | null = null;
            let latestBestBidUp: number | null = null;
            let latestBestAskDown: number | null = null;
            let latestBestBidDown: number | null = null;

            console.log(`[V25 CONTRARIAN Strategy] New market detected. Resetting state.`);
            console.log(`[V25 Config] Max Risk: $${MAX_USD.toFixed(2)} (${(RISK_PERCENT*100)}% of $${ACCOUNT_BALANCE})`);
            console.log(`[V25 Config] TP: +${((TP_MULTIPLIER-1)*100).toFixed(0)}% | SL: -${((1-SL_MULTIPLIER)*100).toFixed(0)}% | Emergency SL: -${((1-EMERGENCY_SL_MULTIPLIER)*100).toFixed(0)}%`);
            console.log(`[V25 Config] Delta Range: $${DELTA_THRESHOLD}-${DELTA_MAX} | Confirmation: ${CONFIRMATION_COUNT}x signals`);
            console.log(`[V25 Config] Trend Filter: Skip if ${TREND_THRESHOLD}+ consecutive deltas`);
            console.log(`[V25 Config] 🚨 PAPER TRADE MODE: ${PAPER_TRADE_MODE ? 'ENABLED (Simulation Only)' : 'DISABLED (Live Trading)'}`);
            console.log(`[V25 Config] ⚠️ CONTRARIAN MODE: Fade overbought/oversold (signal reversed)\n`);

            // 🔧 FIX #1: APPROVE ALLOWANCES FOR NEW MARKET
            const allowanceSuccess = await approveAllowances(client, upTokenId, downTokenId);
            if (!allowanceSuccess) {
                console.error('[CRITICAL] Allowance approval failed. Aborting trading for this market.');
                return; // Don't proceed without proper allowances
            }

            // Strategy: Use Locked Price as Baseline
            const currentSeconds = new Date().getSeconds();
            if (currentSeconds < 10) {
                baselineBtcPrice = null;
                console.log(`[Strategy] Market rotated. Waiting for the official 00:03 Clock Sync to lock the new baseline...`);
            } else if (lockedPriceToBeat !== null) {
                baselineBtcPrice = lockedPriceToBeat;
                console.log(`[Strategy] Joined mid-interval. Baseline set to existing Locked Price: $${baselineBtcPrice}`);
            } else {
                baselineBtcPrice = null;
                console.warn(`[Strategy] Warning: No locked price available. Trading skipped for this cycle.`);
            }

            // === V25 MAIN TRADING LOOP ===
            if (simulationInterval) clearInterval(simulationInterval);
            simulationInterval = setInterval(async () => {
                const currentBtcPrice = getCurrentBtcPrice();
                const binancePrice = getAggregatedBtcPrice();

                const now = new Date();
                const minutes = now.getMinutes();
                const seconds = now.getSeconds();
                const secondsRemaining = (5 - (minutes % 5)) * 60 - seconds;

                // Only operate if we have baseline
                if (baselineBtcPrice === null || currentBtcPrice === null) return;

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
                            
                            // 🔥 FIX #2: PAPER TRADE WRAPPER
                            if (PAPER_TRADE_MODE) {
                                console.log(`[PAPER TRADE] Would EMERGENCY SELL ${safeSellShares} at $${currentBid}`);
                                console.log(`[PAPER TRADE] Simulated P&L: -${((heldEntryPrice - currentBid) * safeSellShares).toFixed(2)} USD`);
                                currentPosition = 'NONE';
                                heldTokenId = null;
                                trailingHighBid = 0;
                                return;
                            }
                            
                            try {
                                const res = await placeLimitOrder(client, heldTokenId, Side.SELL, currentBid, safeSellShares);
                                if (res && res.errorMsg === '') {
                                    console.log(`>>> [EMERGENCY EXIT SUCCESS] Dumped position. <<<\n`);
                                    await cancelAllOrders(client);
                                    currentPosition = 'NONE';
                                    heldTokenId = null;
                                    trailingHighBid = 0;
                                } else {
                                    console.log(`>>> [EMERGENCY EXIT FAILED] ${res?.errorMsg}. Keeping DONE state to retry. <<<\n`);
                                    await cancelAllOrders(client);
                                    currentPosition = 'DONE'; // AMNESIA FIX
                                }
                            } catch (e) {
                                console.error('[EMERGENCY EXIT ERROR]', e);
                                console.log(`>>> [AMNESIA FIX] Exception in emergency sell. Staying DONE. <<<`);
                                await cancelAllOrders(client);
                                currentPosition = 'DONE'; // AMNESIA FIX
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
                            sellReason = `TAKE PROFIT (+${((TP_MULTIPLIER-1)*100).toFixed(0)}%) 🎯`;
                        }
                        // 2. Stop Loss: -12%
                        else if (currentBid <= heldEntryPrice * SL_MULTIPLIER) {
                            shouldSell = true;
                            sellReason = `STOP LOSS (-${((1-SL_MULTIPLIER)*100).toFixed(0)}%) ✂️`;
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
                            console.log(`\n>>> [V25 EXIT] ${sellReason}. Selling ${safeSellShares} shares at $${currentBid}. <<<`);
                            currentPosition = 'EXITING';

                            // 🔥 FIX #2: PAPER TRADE WRAPPER
                            if (PAPER_TRADE_MODE) {
                                const profit = ((currentBid - heldEntryPrice) * safeSellShares).toFixed(2);
                                console.log(`[PAPER TRADE] Would sell ${safeSellShares} at $${currentBid}`);
                                console.log(`[PAPER TRADE] Simulated P&L: ${profit > '0' ? '+' : ''}${profit} USD`);
                                currentPosition = 'NONE';
                                heldTokenId = null;
                                trailingHighBid = 0;
                                return;
                            }

                            placeLimitOrder(client, heldTokenId, Side.SELL, currentBid, safeSellShares).then(async (res) => {
                                if (res && res.errorMsg === '') {
                                    const profit = ((currentBid - heldEntryPrice) * safeSellShares).toFixed(2);
                                    console.log(`>>> [EXIT SUCCESS] Sold ${safeSellShares} shares. P&L: $${profit} <<<\n`);
                                    await cancelAllOrders(client);
                                    currentPosition = 'NONE';
                                    heldTokenId = null;
                                    trailingHighBid = 0;
                                } else {
                                    console.log(`>>> [EXIT FAILED] ${res?.errorMsg || 'Unknown error'} <<<\n`);
                                    console.log(`>>> [AMNESIA FIX] Keeping position DONE. Will retry sell on next loop. <<<`);
                                    await cancelAllOrders(client);
                                    currentPosition = 'DONE'; // AMNESIA FIX
                                }
                            }).catch(async (e) => {
                                console.error('[EXIT ERROR]', e);
                                console.log(`>>> [AMNESIA FIX] Exception caught. Keeping position DONE. Will retry. <<<`);
                                await cancelAllOrders(client);
                                currentPosition = 'DONE'; // AMNESIA FIX
                            });
                        }
                    }
                }

                // === PART C: ENTRY LOGIC (V25 CONTRARIAN WITH TREND FILTER) ===
                // Time Window: Tighter window 180s-120s (avoid late/early entries)
                if (currentPosition === 'NONE' && secondsRemaining <= 180 && secondsRemaining >= 120) {
                    if (binancePrice !== null && currentBtcPrice !== null) {
                        const futureSightDelta = binancePrice - currentBtcPrice;

                        // 🔥 FIX #4: TREND FILTER - Update trend counters
                        if (futureSightDelta > DELTA_THRESHOLD) {
                            trendBullishCount++;
                            trendBearishCount = Math.max(0, trendBearishCount - 1); // Decay opposite counter
                        } else if (futureSightDelta < -DELTA_THRESHOLD) {
                            trendBearishCount++;
                            trendBullishCount = Math.max(0, trendBullishCount - 1); // Decay opposite counter
                        } else {
                            // Neutral zone - decay both counters slowly
                            trendBullishCount = Math.max(0, trendBullishCount - 0.5);
                            trendBearishCount = Math.max(0, trendBearishCount - 0.5);
                        }

                        // 🔥 FIX #4: TREND FILTER - Check if we're in a strong trend
                        const inStrongUptrend = trendBullishCount >= TREND_THRESHOLD;
                        const inStrongDowntrend = trendBearishCount >= TREND_THRESHOLD;

                        // ⚠️ CONTRARIAN STRATEGY: FADE THE MOVE (reverse signal)
                        // When Binance leads big = overbought → correction coming
                        
                        // Positive Delta = Overbought → BUY DOWN (contrarian)
                        if (futureSightDelta > DELTA_THRESHOLD && futureSightDelta < DELTA_MAX) {
                            consecutiveBullishDeltas++;
                            consecutiveBearishDeltas = 0;
                            
                            // 🔥 FIX #4: TREND FILTER - Don't fight strong uptrend
                            if (inStrongUptrend) {
                                console.log(`[Trend Filter] ⚠️ STRONG UPTREND DETECTED (${trendBullishCount.toFixed(1)}/${TREND_THRESHOLD}). Skipping contrarian DOWN entry. Don't fight the tape!`);
                                consecutiveBullishDeltas = 0; // Reset signal
                                return;
                            }
                            
                            if (consecutiveBullishDeltas >= CONFIRMATION_COUNT) {
                                const targetAsk = latestBestAskDown; // REVERSED: Buy DOWN when delta positive
                                if (targetAsk !== null && targetAsk <= 0.70) {
                                    const calculatedShares = Math.floor((MAX_USD / targetAsk) * 10) / 10;
                                    
                                    console.log(`\n>>> [V25 CONTRARIAN ENTRY] FADE THE PUMP! Delta: +$${futureSightDelta.toFixed(2)} (${consecutiveBullishDeltas}x confirmed). Buying DOWN at $${targetAsk}. Shares: ${calculatedShares} ($${MAX_USD.toFixed(2)}) <<<`);
                                    console.log(`[Trend Context] Bullish momentum: ${trendBullishCount.toFixed(1)} | Bearish momentum: ${trendBearishCount.toFixed(1)}`);

                                    // 🔥 FIX #2: PAPER TRADE WRAPPER
                                    if (PAPER_TRADE_MODE) {
                                        console.log(`[PAPER TRADE] Would buy ${calculatedShares} DOWN at $${targetAsk}`);
                                        console.log(`[PAPER TRADE] TP Target: $${(targetAsk * TP_MULTIPLIER).toFixed(4)} | SL Target: $${(targetAsk * SL_MULTIPLIER).toFixed(4)}`);
                                        // Simulate successful entry
                                        heldTokenId = downTokenId;
                                        heldEntryPrice = targetAsk;
                                        heldShares = calculatedShares;
                                        trailingHighBid = targetAsk;
                                        currentPosition = 'DONE';
                                        consecutiveBullishDeltas = 0;
                                        return;
                                    }

                                    currentPosition = 'ENTERING';
                                    placeLimitOrder(client, downTokenId, Side.BUY, targetAsk, calculatedShares).then(async (res) => {
                                        const takingAmount = res?.takingAmount ? parseFloat(res.takingAmount) : 0;
                                        if (res && (res.status === 'matched' || takingAmount > 0)) {
                                            console.log(`>>> [VERIFIED] BOUGHT DOWN at $${targetAsk}! Shares: ${takingAmount || calculatedShares} <<<\n`);
                                            heldTokenId = downTokenId;
                                            heldEntryPrice = targetAsk;
                                            heldShares = takingAmount || calculatedShares;
                                            trailingHighBid = targetAsk;
                                            currentPosition = 'DONE';
                                            consecutiveBullishDeltas = 0;
                                        } else {
                                            await cancelAllOrders(client);
                                            currentPosition = 'NONE';
                                        }
                                    }).catch(async () => {
                                        await cancelAllOrders(client);
                                        currentPosition = 'NONE';
                                    });
                                }
                            } else {
                                console.log(`[Contrarian Signal] Overbought detected (+$${futureSightDelta.toFixed(2)}) [${consecutiveBullishDeltas}/${CONFIRMATION_COUNT}] → Will fade if confirmed`);
                            }
                        }
                        // Negative Delta = Oversold → BUY UP (contrarian)
                        else if (futureSightDelta < -DELTA_THRESHOLD && futureSightDelta > -DELTA_MAX) {
                            consecutiveBearishDeltas++;
                            consecutiveBullishDeltas = 0;
                            
                            // 🔥 FIX #4: TREND FILTER - Don't fight strong downtrend
                            if (inStrongDowntrend) {
                                console.log(`[Trend Filter] ⚠️ STRONG DOWNTREND DETECTED (${trendBearishCount.toFixed(1)}/${TREND_THRESHOLD}). Skipping contrarian UP entry. Don't fight the tape!`);
                                consecutiveBearishDeltas = 0; // Reset signal
                                return;
                            }
                            
                            if (consecutiveBearishDeltas >= CONFIRMATION_COUNT) {
                                const targetAsk = latestBestAskUp; // REVERSED: Buy UP when delta negative
                                if (targetAsk !== null && targetAsk <= 0.70) {
                                    const calculatedShares = Math.floor((MAX_USD / targetAsk) * 10) / 10;
                                    
                                    console.log(`\n>>> [V25 CONTRARIAN ENTRY] FADE THE DUMP! Delta: -$${Math.abs(futureSightDelta).toFixed(2)} (${consecutiveBearishDeltas}x confirmed). Buying UP at $${targetAsk}. Shares: ${calculatedShares} ($${MAX_USD.toFixed(2)}) <<<`);
                                    console.log(`[Trend Context] Bullish momentum: ${trendBullishCount.toFixed(1)} | Bearish momentum: ${trendBearishCount.toFixed(1)}`);

                                    // 🔥 FIX #2: PAPER TRADE WRAPPER
                                    if (PAPER_TRADE_MODE) {
                                        console.log(`[PAPER TRADE] Would buy ${calculatedShares} UP at $${targetAsk}`);
                                        console.log(`[PAPER TRADE] TP Target: $${(targetAsk * TP_MULTIPLIER).toFixed(4)} | SL Target: $${(targetAsk * SL_MULTIPLIER).toFixed(4)}`);
                                        // Simulate successful entry
                                        heldTokenId = upTokenId;
                                        heldEntryPrice = targetAsk;
                                        heldShares = calculatedShares;
                                        trailingHighBid = targetAsk;
                                        currentPosition = 'DONE';
                                        consecutiveBearishDeltas = 0;
                                        return;
                                    }

                                    currentPosition = 'ENTERING';
                                    placeLimitOrder(client, upTokenId, Side.BUY, targetAsk, calculatedShares).then(async (res) => {
                                        const takingAmount = res?.takingAmount ? parseFloat(res.takingAmount) : 0;
                                        if (res && (res.status === 'matched' || takingAmount > 0)) {
                                            console.log(`>>> [VERIFIED] BOUGHT UP at $${targetAsk}! Shares: ${takingAmount || calculatedShares} <<<\n`);
                                            heldTokenId = upTokenId;
                                            heldEntryPrice = targetAsk;
                                            heldShares = takingAmount || calculatedShares;
                                            trailingHighBid = targetAsk;
                                            currentPosition = 'DONE';
                                            consecutiveBearishDeltas = 0;
                                        } else {
                                            await cancelAllOrders(client);
                                            currentPosition = 'NONE';
                                        }
                                    }).catch(async () => {
                                        await cancelAllOrders(client);
                                        currentPosition = 'NONE';
                                    });
                                }
                            } else {
                                console.log(`[Contrarian Signal] Oversold detected (-$${Math.abs(futureSightDelta).toFixed(2)}) [${consecutiveBearishDeltas}/${CONFIRMATION_COUNT}] → Will fade if confirmed`);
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

            }, 500); // 500ms radar sweep

            // 3. Fetch Initial Orderbooks
            console.log(`Fetching initial orderbooks...`);
            try {
                const orderbookUp = await fetchOrderBook(client, upTokenId);
                if (orderbookUp.asks && orderbookUp.asks.length > 0) {
                    latestBestAskUp = Math.min(...orderbookUp.asks.map((a: any) => parseFloat(a.price)));
                    console.log(`[Strategy] Initialized UP Ask: $${latestBestAskUp}`);
                }
                if (orderbookUp.bids && orderbookUp.bids.length > 0) {
                    latestBestBidUp = Math.max(...orderbookUp.bids.map((b: any) => parseFloat(b.price)));
                    console.log(`[Strategy] Initialized UP Bid: $${latestBestBidUp}`);
                }

                const orderbookDown = await fetchOrderBook(client, downTokenId);
                if (orderbookDown.asks && orderbookDown.asks.length > 0) {
                    latestBestAskDown = Math.min(...orderbookDown.asks.map((a: any) => parseFloat(a.price)));
                    console.log(`[Strategy] Initialized DOWN Ask: $${latestBestAskDown}`);
                }
                if (orderbookDown.bids && orderbookDown.bids.length > 0) {
                    latestBestBidDown = Math.max(...orderbookDown.bids.map((b: any) => parseFloat(b.price)));
                    console.log(`[Strategy] Initialized DOWN Bid: $${latestBestBidDown}`);
                }
            } catch (error) {
                console.error('Error fetching initial orderbooks:', error);
            }

            // 4. Subscribe to Real-Time Updates
            console.log(`Subscribing to real-time updates for UP and DOWN...`);
            const processOrderbookUpdate = (data: any, isUpToken: boolean) => {
                const extractPrice = (item: any): number => {
                    if (typeof item === 'string') return parseFloat(item);
                    if (Array.isArray(item) && item.length > 0) return parseFloat(item[0]);
                    if (item && item.price) return parseFloat(item.price);
                    return NaN;
                };

                if (data.bids && Array.isArray(data.bids)) {
                    const validBids = data.bids.map(extractPrice).filter((p: number) => !isNaN(p) && p > 0);
                    if (validBids.length > 0) {
                        const highestBid = Math.max(...validBids);
                        if (isUpToken) latestBestBidUp = highestBid;
                        else latestBestBidDown = highestBid;
                    }
                }
                if (data.asks && Array.isArray(data.asks)) {
                    const validAsks = data.asks.map(extractPrice).filter((p: number) => !isNaN(p) && p > 0);
                    if (validAsks.length > 0) {
                        const lowestAsk = Math.min(...validAsks);
                        if (isUpToken) latestBestAskUp = lowestAsk;
                        else latestBestAskDown = lowestAsk;
                    }
                }
            };
            
            const subUp = subscribeToOrderBook(upTokenId, (data) => processOrderbookUpdate(data, true));
            const subDown = subscribeToOrderBook(downTokenId, (data) => processOrderbookUpdate(data, false));
            
            currentSubscription = {
                ws: null,
                close: () => {
                    subUp.close();
                    subDown.close();
                }
            };
        }

    } catch (error) {
        console.error('Error in bot loop:', error);
    }
};

const main = async () => {
    try {
        console.log('='.repeat(80));
        console.log('🔄 Polymarket Bot V25 - COMPLETE FIX');
        console.log('='.repeat(80));
        console.log('✅ FIX #1: ALLOWANCE BUG (approve COLLATERAL at startup)');
        console.log('✅ FIX #2: PAPER TRADE MODE (safety switch enabled by default)');
        console.log('✅ FIX #3: POSITION SIZING (3% risk = $0.45/trade)');
        console.log('✅ FIX #4: TREND FILTER (no tape fighting)');
        console.log('✅ FIX #5: AMNESIA FIX (kept from V24.2)');
        console.log('='.repeat(80));
        console.log(`🚨 PAPER TRADE MODE: ${PAPER_TRADE_MODE ? 'ENABLED' : 'DISABLED'}`);
        console.log('='.repeat(80));

        // Initialize Client once
        client = await initializeClient();
        console.log('Client initialized successfully.');

        await displayWalletBalance();

        // 🔧 FIX #1: APPROVE COLLATERAL AT STARTUP (one-time for USDC)
        console.log('\n[Startup] Approving COLLATERAL (USDC) for exchange...');
        try {
            await client.updateBalanceAllowance({ asset_type: AssetType.COLLATERAL });
            console.log('[Startup] ✅ COLLATERAL approved. Ready for trading.\n');
        } catch (error) {
            console.error('[Startup] ❌ Failed to approve COLLATERAL:', error);
            console.error('[Startup] ⚠️ Trading may fail. Consider restarting or manual approval.\n');
        }

        // Initialize Oracles
        startOracle();

        // High-Frequency Clock Sync
        setInterval(() => {
            const now = new Date();
            const minutes = now.getMinutes();
            const seconds = now.getSeconds();

            if (minutes % 5 === 0 && seconds === 3 && minutes !== lastLockedMinute) {
                const price = getCurrentBtcPrice();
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

    } catch (error) {
        console.error('Fatal startup error:', error);
    }
};

main();
