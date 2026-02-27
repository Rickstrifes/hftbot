"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getWallet = exports.displayWalletBalance = exports.initializeClient = void 0;
const clob_client_1 = require("@polymarket/clob-client");
const ethers_1 = require("ethers");
const config_1 = require("./config");
const initializeClient = async () => {
    if (!config_1.config.privateKey) {
        throw new Error('Private key is missing. Please set PRIVATE_KEY in .env');
    }
    const provider = new ethers_1.providers.StaticJsonRpcProvider(config_1.config.polygonRpc, config_1.config.chainId);
    const wallet = new ethers_1.Wallet(config_1.config.privateKey, provider);
    console.log(`Initialized wallet: ${wallet.address}`);
    // 1. Base client without credentials
    const baseClient = new clob_client_1.ClobClient(process.env.CLOB_API_URL || 'https://clob.polymarket.com', config_1.config.chainId, wallet, undefined, 2, // CRITICAL FIX: signatureType 2 for MetaMask/Gnosis Proxy
    '0xf52fd51e3de985515ca85c4a5b2eb2ec0e908e3d' // Proxy Funder Address
    );
    // 2. Generate EOA-specific L2 Credentials
    console.log('Generating L2 API Credentials specifically for this signer...');
    let creds;
    try {
        creds = await baseClient.deriveApiKey();
        console.log('Successfully derived existing API keys.');
    }
    catch (e) {
        console.log('Deriving failed, creating new API keys via server...');
        creds = await baseClient.createApiKey();
        console.log('Successfully created new API keys.');
    }
    // 3. Inject into authenticated client
    const authenticatedClient = new clob_client_1.ClobClient(process.env.CLOB_API_URL || 'https://clob.polymarket.com', config_1.config.chainId, wallet, creds, // Inject dynamically generated creds here!
    2, // CRITICAL FIX: signatureType 2 for MetaMask/Gnosis Proxy
    '0xf52fd51e3de985515ca85c4a5b2eb2ec0e908e3d');
    console.log('Client authenticated successfully with self-generated L2 Credentials.');
    return authenticatedClient;
};
exports.initializeClient = initializeClient;
const displayWalletBalance = async () => {
    if (!config_1.config.privateKey)
        return;
    try {
        const provider = new ethers_1.providers.StaticJsonRpcProvider(config_1.config.polygonRpc, config_1.config.chainId);
        const wallet = new ethers_1.Wallet(config_1.config.privateKey, provider);
        console.log(`[Wallet] Address: ${wallet.address}`);
        // 1. Native Balance (MATIC/POL)
        const nativeBalance = await provider.getBalance(wallet.address);
        const formattedNative = ethers_1.ethers.utils.formatEther(nativeBalance);
        console.log(`[Wallet] Native Balance: ${parseFloat(formattedNative).toFixed(4)} POL`);
        // 2. USDC.e Balance
        const usdcAddress = '0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174'; // USDC.e on Polygon
        const proxyWalletAddress = '0xf52fd51e3de985515ca85c4a5b2eb2ec0e908e3d';
        const abi = [
            'function balanceOf(address) view returns (uint256)',
            'function decimals() view returns (uint8)'
        ];
        const contract = new ethers_1.ethers.Contract(usdcAddress, abi, provider);
        const balance = await contract.balanceOf(proxyWalletAddress);
        const decimals = await contract.decimals();
        const formattedBalance = ethers_1.ethers.utils.formatUnits(balance, decimals);
        console.log(`[Wallet] Proxy USDC.e Balance: $${parseFloat(formattedBalance).toFixed(2)}`);
    }
    catch (error) {
        console.error('Error fetching wallet balance:', error);
    }
};
exports.displayWalletBalance = displayWalletBalance;
const getWallet = () => {
    if (!config_1.config.privateKey) {
        throw new Error('Private key is missing.');
    }
    const provider = new ethers_1.providers.StaticJsonRpcProvider(config_1.config.polygonRpc, config_1.config.chainId);
    return new ethers_1.Wallet(config_1.config.privateKey, provider);
};
exports.getWallet = getWallet;
