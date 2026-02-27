import * as dotenv from 'dotenv';
import * as path from 'path';

dotenv.config({ path: path.join(__dirname, '../.env') });

export const config = {
    privateKey: process.env.PRIVATE_KEY || '',
    polygonRpc: process.env.POLYGON_RPC || 'https://1rpc.io/matic',
    chainId: parseInt(process.env.CHAIN_ID || '137', 10),
    clobApiUrl: process.env.CLOB_API_URL || 'https://clob.polymarket.com',
    builder: {
        apiKey: process.env.BUILDER_API_KEY || '',
        secret: process.env.BUILDER_SECRET || '',
        passphrase: process.env.BUILDER_PASSPHRASE || ''
    }
};

if (!config.privateKey) {
    console.warn('WARNING: PRIVATE_KEY is not set in .env file. Client initialization will fail.');
}
