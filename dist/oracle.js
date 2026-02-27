"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.getBinanceBtcPrice = exports.getCurrentBtcPrice = exports.startOracle = void 0;
const ws_1 = __importDefault(require("ws"));
let currentBtcPrice = null; // Chainlink (Polymarket)
let currentBinanceBtcPrice = null; // Binance Spot
let lastLogTime = 0;
// --- 1. BINANCE SPOT ORACLE (The Fast Radar - ISP Unblocked) ---
const startBinanceOracle = () => {
    // Using the alternative vision endpoint which usually bypasses regional ISP blocks
    const binanceWsUrl = 'wss://data-stream.binance.vision/ws/btcusd@ticker';
    const bws = new ws_1.default(binanceWsUrl);
    bws.on('open', () => console.log('Connected to Binance Spot WebSocket (Fast Radar) [Bypass Mode]'));
    bws.on('message', (data) => {
        try {
            const parsed = JSON.parse(data.toString());
            // Binance ticker payload: { "e": "24hrTicker", "E": 123456789, "s": "BTCUSD", "c": "50000.00", ... }
            if (parsed.c) { // 'c' is current close price
                const price = parseFloat(parsed.c);
                if (!isNaN(price))
                    currentBinanceBtcPrice = price;
            }
        }
        catch (e) {
            // Ignore parse errors
        }
    });
    bws.on('error', (err) => console.error('Binance WS Error (Bypass):', err));
    bws.on('close', () => {
        console.log('Binance WS closed. Reconnecting in 5s...');
        setTimeout(startBinanceOracle, 5000);
    });
};
// --- 2. CHAINLINK ORACLE (The Official Polymarket Satelite) ---
const startChainlinkOracle = () => {
    const wsUrl = 'wss://ws-live-data.polymarket.com';
    const ws = new ws_1.default(wsUrl);
    let lastMessageTime = Date.now();
    let watchdogInterval;
    ws.on('open', () => {
        console.log('Connected to Polymarket RTDS (Chainlink Oracle)');
        // Watchdog Timer
        watchdogInterval = setInterval(() => {
            if (Date.now() - lastMessageTime > 30000) {
                console.warn('[Oracle Watchdog] Chainlink frozen for 30s. Forcing reconnect...');
                ws.terminate();
            }
        }, 10000);
        const payload = {
            "action": "subscribe",
            "subscriptions": [{ "topic": "crypto_prices_chainlink", "type": "*", "filters": "{\"symbol\":\"btc/usd\"}" }]
        };
        ws.send(JSON.stringify(payload));
    });
    ws.on('message', (data) => {
        lastMessageTime = Date.now();
        const msgString = data.toString();
        if (msgString === 'SUCCESS')
            return;
        try {
            const parsed = JSON.parse(msgString);
            if (parsed.topic === 'crypto_prices_chainlink' && parsed.payload && parsed.payload.value) {
                const price = parseFloat(parsed.payload.value);
                if (!isNaN(price)) {
                    currentBtcPrice = price;
                    logPrices(); // Only log when official Chainlink updates
                }
            }
        }
        catch (error) { }
    });
    ws.on('error', (err) => console.error('Chainlink Oracle Error:', err));
    ws.on('close', () => {
        clearInterval(watchdogInterval);
        console.log('Chainlink Oracle closed. Reconnecting in 5s...');
        setTimeout(startChainlinkOracle, 5000);
    });
};
const startOracle = () => {
    // Start both oracles concurrently
    startBinanceOracle();
    startChainlinkOracle();
};
exports.startOracle = startOracle;
const logPrices = () => {
    const now = Date.now();
    // Throttle logs to every 5 seconds so terminal doesn't explode
    if (now - lastLogTime > 5000) {
        const clPrice = currentBtcPrice ? `$${currentBtcPrice.toFixed(2)}` : 'WAITING';
        const bnPrice = currentBinanceBtcPrice ? `$${currentBinanceBtcPrice.toFixed(2)}` : 'WAITING';
        let deltaStr = '';
        if (currentBtcPrice && currentBinanceBtcPrice) {
            const delta = currentBinanceBtcPrice - currentBtcPrice;
            const sign = delta > 0 ? '+' : '';
            deltaStr = ` | Future Sight (Delta): ${sign}$${delta.toFixed(2)}`;
        }
        console.log(`[Oracle] Chainlink: ${clPrice} | Binance: ${bnPrice}${deltaStr}`);
        lastLogTime = now;
    }
};
const getCurrentBtcPrice = () => {
    return currentBtcPrice; // Core bot logic still uses Official Polymarket Price
};
exports.getCurrentBtcPrice = getCurrentBtcPrice;
const getBinanceBtcPrice = () => {
    return currentBinanceBtcPrice; // Available for V18 future calculation
};
exports.getBinanceBtcPrice = getBinanceBtcPrice;
