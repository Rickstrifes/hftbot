"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.printOrderBook = exports.fetchOrderBook = void 0;
const fetchOrderBook = async (client, tokenId) => {
    try {
        const orderbook = await client.getOrderBook(tokenId);
        // Validation: Ensure orderbook and its properties exist
        if (!orderbook || !Array.isArray(orderbook.bids) || !Array.isArray(orderbook.asks)) {
            // throw new Error('Invalid orderbook data received'); // Soft fail instead
            console.warn(`[Market] Orderbook fetch invalid/empty for ${tokenId}, skipping...`);
            return { bids: [], asks: [] };
        }
        const parseLevel = (level) => ({
            price: level.price,
            size: level.size, // The CLOB client returns size as a string which represents the number of shares
        });
        const parsedOrderbook = {
            bids: orderbook.bids.map(parseLevel),
            asks: orderbook.asks.map(parseLevel),
        };
        return parsedOrderbook;
    }
    catch (error) {
        // Suppress verbose error logging for network resets
        if (error?.code === 'ECONNRESET' || error?.message?.includes('ECONNRESET')) {
            console.warn(`[Market] Orderbook fetch failed (ECONNRESET), skipping...`);
        }
        else {
            console.error(`Error fetching orderbook for token ${tokenId}:`, error);
        }
        // Return empty structure to prevent crashes upstream
        return { bids: [], asks: [] };
    }
};
exports.fetchOrderBook = fetchOrderBook;
const printOrderBook = (orderbook) => {
    console.log('--- Order Book ---');
    console.log('Asks (Sellers):');
    orderbook.asks.slice(0, 5).reverse().forEach((level) => {
        console.log(`  Price: ${level.price} | Shares: ${level.size}`);
    });
    console.log('------------------');
    console.log('Bids (Buyers):');
    orderbook.bids.slice(0, 5).forEach((level) => {
        console.log(`  Price: ${level.price} | Shares: ${level.size}`);
    });
    console.log('------------------');
};
exports.printOrderBook = printOrderBook;
