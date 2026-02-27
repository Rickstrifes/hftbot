import { ClobClient, Side } from '@polymarket/clob-client';

export const placeLimitOrder = async (
    client: ClobClient,
    tokenId: string,
    side: Side,
    price: number,
    size: number
) => {
    try {
        console.log(`Placing ${side} order for token ${tokenId}: Price ${price}, Size ${size}`);

        // Create a limit order
        // The CLOB client creates and signs the order
        const order = await client.createOrder({
            tokenID: tokenId,
            price: price,
            side: side,
            size: size,
            feeRateBps: 1000,
            expiration: 0, // CRITICAL FIX: Must be 0 for GTC orders
        });

        // 2. ACTUALLY POST THE ORDER TO THE EXCHANGE
        const response = await client.postOrder(order);

        console.log('Order successfully posted to orderbook:', response);
        return response;
    } catch (error) {
        console.error('Failed to place order:', error);
        throw error;
    }
};

export const cancelAllOrders = async (client: ClobClient) => {
    try {
        console.log('Cancelling all open orders...');
        await client.cancelAll();
        console.log('All orders cancelled.');
    } catch (error) {
        console.error('Failed to cancel orders:', error);
    }
}
