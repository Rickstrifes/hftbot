import { ClobClient } from '@polymarket/clob-client';
import { BuilderConfig } from '@polymarket/builder-signing-sdk';
import { Wallet, providers, ethers } from 'ethers';
import { config } from './config';

export const initializeClient = async (): Promise<ClobClient> => {
    if (!config.privateKey) {
        throw new Error('Private key is missing. Please set PRIVATE_KEY in .env');
    }

    const provider = new providers.StaticJsonRpcProvider(config.polygonRpc, config.chainId);
    const wallet = new Wallet(config.privateKey, provider);

    console.log(`Initialized wallet: ${wallet.address}`);

    // 1. Base client without credentials
    const baseClient = new ClobClient(
        process.env.CLOB_API_URL || 'https://clob.polymarket.com',
        config.chainId,
        wallet,
        undefined,
        2, // CRITICAL FIX: signatureType 2 for MetaMask/Gnosis Proxy
        '0xf52fd51e3de985515ca85c4a5b2eb2ec0e908e3d' // Proxy Funder Address
    );

    // 2. Generate EOA-specific L2 Credentials
    console.log('Generating L2 API Credentials specifically for this signer...');
    let creds;
    try {
        creds = await baseClient.deriveApiKey();
        console.log('Successfully derived existing API keys.');
    } catch (e) {
        console.log('Deriving failed, creating new API keys via server...');
        creds = await baseClient.createApiKey();
        console.log('Successfully created new API keys.');
    }

    // 3. Inject into authenticated client
    const authenticatedClient = new ClobClient(
        process.env.CLOB_API_URL || 'https://clob.polymarket.com',
        config.chainId,
        wallet,
        creds, // Inject dynamically generated creds here!
        2, // CRITICAL FIX: signatureType 2 for MetaMask/Gnosis Proxy
        '0xf52fd51e3de985515ca85c4a5b2eb2ec0e908e3d'
    );

    console.log('Client authenticated successfully with self-generated L2 Credentials.');
    return authenticatedClient;
};

export const displayWalletBalance = async () => {
    if (!config.privateKey) return;
    try {
        const provider = new providers.StaticJsonRpcProvider(config.polygonRpc, config.chainId);
        const wallet = new Wallet(config.privateKey, provider);

        console.log(`[Wallet] Address: ${wallet.address}`);

        // 1. Native Balance (MATIC/POL)
        const nativeBalance = await provider.getBalance(wallet.address);
        const formattedNative = ethers.utils.formatEther(nativeBalance);
        console.log(`[Wallet] Native Balance: ${parseFloat(formattedNative).toFixed(4)} POL`);

        // 2. USDC.e Balance
        const usdcAddress = '0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174'; // USDC.e on Polygon
        const proxyWalletAddress = '0xf52fd51e3de985515ca85c4a5b2eb2ec0e908e3d';
        const abi = [
            'function balanceOf(address) view returns (uint256)',
            'function decimals() view returns (uint8)'
        ];

        const contract = new ethers.Contract(usdcAddress, abi, provider);
        const balance = await contract.balanceOf(proxyWalletAddress);
        const decimals = await contract.decimals();
        const formattedBalance = ethers.utils.formatUnits(balance, decimals);

        console.log(`[Wallet] Proxy USDC.e Balance: $${parseFloat(formattedBalance).toFixed(2)}`);
    } catch (error) {
        console.error('Error fetching wallet balance:', error);
    }
};

export const getWallet = () => {
    if (!config.privateKey) {
        throw new Error('Private key is missing.');
    }
    const provider = new providers.StaticJsonRpcProvider(config.polygonRpc, config.chainId);
    return new Wallet(config.privateKey, provider);
}
