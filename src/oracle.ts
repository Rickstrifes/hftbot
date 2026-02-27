import WebSocket from 'ws';

// --- Chainlink / Polymarket Original Logic ---
let currentBtcPrice: number | null = null;
let lastLogTime = 0;

export const getCurrentBtcPrice = (): number | null => {
    return currentBtcPrice;
};

const startChainlinkOracle = () => {
    const wsUrl = 'wss://ws-live-data.polymarket.com';
    const ws = new WebSocket(wsUrl);
    let lastMessageTime = Date.now();
    let watchdogInterval: NodeJS.Timeout;

    ws.on('open', () => {
        console.log('Connected to Polymarket RTDS (Chainlink Oracle)');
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

    ws.on('message', (data: WebSocket.Data) => {
        lastMessageTime = Date.now();
        const msgString = data.toString();
        if (msgString === 'SUCCESS') return;

        try {
            const parsed = JSON.parse(msgString);
            if (parsed.topic === 'crypto_prices_chainlink' && parsed.payload && parsed.payload.value) {
                const price = parseFloat(parsed.payload.value);
                if (!isNaN(price)) {
                    currentBtcPrice = price;
                }
            }
        } catch (error) { }
    });

    ws.on('error', (err) => console.error('Chainlink Oracle Error:', err));

    ws.on('close', () => {
        clearInterval(watchdogInterval);
        console.log('Chainlink Oracle closed. Reconnecting in 5s...');
        setTimeout(startChainlinkOracle, 5000);
    });
};

// --- Single Exchange Watchdog State (Binance) ---
const binanceState: { price: number | null, lastUpdated: number } = {
    price: null,
    lastUpdated: 0
};

const binanceWsUrls = [
    'wss://stream.binance.com/ws/btcusdt@ticker',
    'wss://data-stream.binance.vision/ws/btcusdt@ticker',
    'wss://fstream.binance.com/ws/btcusdt@ticker'
];
let currentUrlIndex = 0;

const startBinanceOracle = () => {
    const wsUrl = binanceWsUrls[currentUrlIndex];
    console.log(`Attempting to connect to Binance WebSocket: ${wsUrl}`);
    const ws = new WebSocket(wsUrl);

    ws.on('open', () => console.log('Connected to Binance WebSocket'));

    ws.on('message', (data: WebSocket.Data) => {
        try {
            const parsed = JSON.parse(data.toString());
            if (parsed.c) {
                const price = parseFloat(parsed.c);
                if (!isNaN(price)) {
                    binanceState.price = price;
                    binanceState.lastUpdated = Date.now();
                }
            }
        } catch (e) {}
    });

    ws.on('error', (err) => console.error('Binance WS Error:', err));
    ws.on('close', () => {
        currentUrlIndex = (currentUrlIndex + 1) % binanceWsUrls.length;
        console.log('Binance WS closed. Reconnecting to next URL in 3s...');
        setTimeout(startBinanceOracle, 3000);
    });
};

export const getAggregatedBtcPrice = (): number | null => {
    if (binanceState.price !== null && (Date.now() - binanceState.lastUpdated) <= 2000) {
        return binanceState.price;
    }
    return null;
};

export const getBinanceBtcPrice = (): number | null => {
    return getAggregatedBtcPrice();
};

// Periodic logging
setInterval(() => {
    const clPrice = currentBtcPrice ? `$${currentBtcPrice.toFixed(2)}` : 'WAITING';
    const binancePrice = getAggregatedBtcPrice();
    const binancePriceStr = binancePrice ? `$${binancePrice.toFixed(2)}` : 'STALE/WAITING';

    let deltaStr = '';
    if (currentBtcPrice && binancePrice) {
        const delta = binancePrice - currentBtcPrice;
        const sign = delta > 0 ? '+' : '';
        deltaStr = ` | Future Sight (Delta): ${sign}$${delta.toFixed(2)}`;
    }
    
    console.log(`[Oracle] Chainlink: ${clPrice} | Binance: ${binancePriceStr}${deltaStr}`);
}, 5000);

export const startOracle = () => {
    startChainlinkOracle();
    startBinanceOracle();
};
