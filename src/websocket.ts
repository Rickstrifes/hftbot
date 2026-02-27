import WebSocket from 'ws';
import { ClobClient } from '@polymarket/clob-client';

export const subscribeToOrderBook = (tokenId: string, onMessage: (data: any) => void) => {
    const wsUrl = 'wss://ws-subscriptions-clob.polymarket.com/ws/market';
    const ws = new WebSocket(wsUrl);
    let shouldReconnect = true;
    let reconnectTimeout: NodeJS.Timeout;
    let pingInterval: NodeJS.Timeout;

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
            if (ws.readyState === WebSocket.OPEN) {
                ws.ping();
            }
        }, 15000);
    });

    ws.on('message', (data: WebSocket.Data) => {
        try {
            const parsed = JSON.parse(data.toString());
            // Polymarket often sends an array of book events
            if (Array.isArray(parsed)) {
                parsed.forEach(msg => {
                    if (msg.bids || msg.asks) onMessage(msg);
                });
            } else if (parsed.bids || parsed.asks) {
                onMessage(parsed);
            }
        } catch (e) {
            // Ignore silent parse errors
        }
    });

    ws.on('error', (err: any) => {
        if (err.code === 'ECONNRESET' || err.message?.includes('ECONNRESET')) {
            console.log('[Network Warning] WebSocket connection reset by peer. Auto-reconnecting...');
        } else {
            console.error('WebSocket error:', err);
        }
    });

    ws.on('close', () => {
        clearInterval(pingInterval); // Stop pinging when closed
        if (shouldReconnect) {
            // console.log('WebSocket connection closed. Reconnecting in 5s...'); // Silenced to avoid spam
            reconnectTimeout = setTimeout(() => subscribeToOrderBook(tokenId, onMessage), 5000);
        } else {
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
