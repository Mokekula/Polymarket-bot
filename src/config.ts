import 'dotenv/config';
import { Hex } from 'viem';

export const CONFIG = {
  RPC: {
    POLYGON: process.env.RPC_POLYGON || 'https://polygon-rpc.com',
  },
  EXPLORER: {
    POLYGON: process.env.EXPLORER_POLYGON || 'https://polygonscan.com',
  },
  WALLET: {
    PRIVATE_KEY: process.env.PRIVATE_KEY as Hex,
    MNEMONIC: process.env.MNEMONIC,
  },
  NETWORK: {
    PROXY: process.env.PROXY || '',
    USE_PROXY: !!(process.env.USE_PROXY && process.env.USE_PROXY === 'true'),
    UA: process.env.USER_AGENT || '',
  },
};

if (!CONFIG.WALLET.PRIVATE_KEY && !CONFIG.WALLET.MNEMONIC) {
  throw new Error('Please provide PRIVATE_KEY or MNEMONIC in .env file');
}
