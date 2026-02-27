"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.subscribeToOrderBook = void 0;
const ws_1 = __importDefault(require("ws"));
const subscribeToOrderBook = (tokenId, onMessage) => {
    const wsUrl = 'wss://ws-subscriptions-clob.polymarket.com/ws/market';
    const ws = new ws_1.default(wsUrl);
    let shouldReconnect = true;
    let reconnectTimeout;
    let pingInterval;
    ws.on('open', () => {
        console.log('Connected to Polymarket WebSocket');
        // V24 FIX: The official Polymarket API requires 'assets_ids' as an Array and 'type: "market"'
        const msg = {
            "assets_ids": [tokenId],
            "type": "market"
        };
        ws.send(JSON.stringify(msg));
        console.log(`Subscribed to Real-time Orderbook for Token: ${tokenId}`);
        // Keep connection alive with a ping every 15 seconds
        pingInterval = setInterval(() => {
            if (ws.readyState === ws_1.default.OPEN) {
                ws.ping();
            }
        }, 15000);
    });
    ws.on('message', (data) => {
        try {
            const parsed = JSON.parse(data.toString());
            // Polymarket often sends an array of book events
            if (Array.isArray(parsed)) {
                parsed.forEach(msg => {
                    if (msg.bids || msg.asks)
                        onMessage(msg);
                });
            }
            else if (parsed.bids || parsed.asks) {
                onMessage(parsed);
            }
        }
        catch (e) {
            // Ignore silent parse errors
        }
    });
    ws.on('error', (err) => {
        if (err.code === 'ECONNRESET' || err.message?.includes('ECONNRESET')) {
            console.log('[Network Warning] WebSocket connection reset by peer. Auto-reconnecting...');
        }
        else {
            console.error('WebSocket error:', err);
        }
    });
    ws.on('close', () => {
        clearInterval(pingInterval); // Stop pinging when closed
        if (shouldReconnect) {
            // console.log('WebSocket connection closed. Reconnecting in 5s...'); // Silenced to avoid spam
            reconnectTimeout = setTimeout(() => (0, exports.subscribeToOrderBook)(tokenId, onMessage), 5000);
        }
        else {
            console.log('WebSocket connection closed cleanly.');
        }
    });
    const close = () => {
        shouldReconnect = false;
        clearInterval(pingInterval);
        clearTimeout(reconnectTimeout);
        ws.close();
    };
    return { ws, close };
};
exports.subscribeToOrderBook = subscribeToOrderBook;
