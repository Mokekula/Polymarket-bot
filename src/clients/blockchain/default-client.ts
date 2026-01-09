import {
  Chain,
  ContractFunctionExecutionError,
  createPublicClient,
  createWalletClient,
  fallback,
  FallbackTransport,
  formatEther,
  getAddress,
  Hex,
  http,
  HttpTransport,
  InvalidParamsRpcError,
  maxUint256,
  PublicClient,
  TransactionReceipt,
} from 'viem';
import { mnemonicToAccount, privateKeyToAccount } from 'viem/accounts';

import settings from '../_inputs/settings/settings';
import {
  convertPrivateKey,
  decimalToInt,
  decryptKey,
  ETH_DECIMAL,
  getAllRpcs,
  getExplorerLinkByNetwork,
  getGasOptions,
  getRandomBigInt,
  getRandomProxySync,
  getRpc,
  getTokenContract,
  PORT_TO_USE,
  sleep,
  sleepByRange,
} from '../helpers';
import { LoggerType } from '../logger';
import {
  Balance,
  BalanceWithSymbol,
  JsonProxyObject,
  Networks,
  NumberRange,
  RouteSettings,
  SupportedNetworks,
  TokenContract,
  Tokens,
  WalletData,
} from '../types';
import { defaultTokenAbi } from './abi';
import { WalletClient } from './common';

const WAIT_TX_ERROR_MESSAGE = 'Transaction sent to the blockchain, but received an error with status';
const WAIT_TX_TIMEOUT = 'Timed out while waiting for transaction';
const WAIT_TX_TIMEOUTED = 'The request timed out';
const WAIT_TX_BLOCK_ERROR = 'The Transaction may not be processed on a block yet';

const TRANSPORT_RETRY_CONFIG = {
  retryCount: 3,
  retryDelay: 100,
};
const WAIT_TX_CONFIG = {
  pollingInterval: 30000,
  timeout: 120000,
  // retryDelay: 1000,
  // retryCount: 10,
};

export interface ClientConstruct {
  wallet: WalletData;
  logger: LoggerType;
  routeSettings: RouteSettings;
  proxies: JsonProxyObject[];
  proxy?: string;
}

interface DefaultClientConstruct extends ClientConstruct {
  chainData: Chain;
  network: Networks;
}

export class DefaultClient {
  public walletAddress: Hex;
  public publicClient: PublicClient;
  public walletClient: WalletClient;
  public chainData: Chain;
  public network: Networks;
  public wallet: WalletData;
  public explorerLink: string;
  public currentRpc: string;

  private rpcs: string[];
  private proxyToUse?: JsonProxyObject;
  private routeSettings: RouteSettings;
  private readonly logger: LoggerType;
  private readonly mnemonic?: string;
  private readonly privateKey: Hex;
  private readonly proxies: JsonProxyObject[];

  constructor({ wallet, logger, proxies, proxy, chainData, network, routeSettings }: DefaultClientConstruct) {
    this.routeSettings = routeSettings;
    this.logger = logger;
    this.chainData = chainData;
    this.wallet = wallet;
    this.proxies = proxies;
    this.setProxy(proxy);
    this.privateKey = wallet.privKey ? this.transformPrivateKey(wallet.privKey, wallet.index || 0) : '0x';
    this.mnemonic = wallet.mnemonic ? this.transformMnemonic(wallet.mnemonic, wallet.index || 0) : '';
    this.network = network;
    this.explorerLink = getExplorerLinkByNetwork(network);
    this.rpcs = getAllRpcs(network);
    this.currentRpc = getRpcUrl(network, this.proxyToUse?.proxy, this.proxyToUse?.updateProxyLink);
    this.walletClient = this.getWalletClient();
    this.publicClient = this.getPublicClient();
    this.walletAddress = this.walletClient?.account?.address || '0x';
  }

  public setProxy(proxyProp?: string) {
    if (settings.useProxy && settings.useRPCProxy) {
      const proxyUrl = this.wallet.proxy;
      const updateProxyLink = this.wallet.updateProxyLink;
      let proxy =
        proxyProp || proxyUrl
          ? {
              proxy: proxyProp || proxyUrl || '',
              updateProxyLink,
            }
          : undefined;

      if (!proxy) {
        const randomProxy = getRandomProxySync(this.proxies, this.logger);
        proxy = randomProxy
          ? {
              proxy: randomProxy.url,
              updateProxyLink: randomProxy.updateProxyLink,
            }
          : undefined;
      }

      if (proxy) {
        this.proxyToUse = proxy;
      }
    }

    return;
  }

  public getTransport(rpc: string, index = 0): HttpTransport {
    return http(rpc, {
      // batch: {
      //   batchSize: 50,
      //   wait: 100,
      // },
      // fetchOptions: {
      //   // signal: AbortSignal.timeout(BASE_TIMEOUT),
      // } as any,
      key: `${this.chainData.name}-${index}`,
      timeout: 180_000,
      ...TRANSPORT_RETRY_CONFIG,
    });
  }

  public getFallbackTransport(): FallbackTransport {
    const currentRpcs =
      this.rpcs?.sort((prev, cur) => {
        if (prev === this.currentRpc) {
          return -1;
        }
        if (cur === this.currentRpc) {
          return 1;
        }

        return 0;
      }) || [];
    const transports = currentRpcs.map((rpc, index) => this.getTransport(rpc, index));

    return fallback(transports, TRANSPORT_RETRY_CONFIG);
  }

  async getNativeBalance(walletAddress?: Hex): Promise<Balance> {
    const currentWalletAddress = walletAddress || this.walletAddress;
    const weiBalance = await this.publicClient.getBalance({ address: currentWalletAddress });
    const intBalance = Number(formatEther(weiBalance));
    const decimals = this.chainData.nativeCurrency.decimals;

    return { wei: weiBalance, int: intBalance, decimals };
  }

  async getBalanceByToken(tokenName: Tokens) {
    const contractInfo = getTokenContract({ network: this.network as SupportedNetworks, tokenName });

    if (!contractInfo) {
      throw new Error(`Unable to get contract data for ${tokenName} token`);
    }
    return this.getBalanceByContract(contractInfo);
  }

  async getDecimalsByContract(contractInfo: TokenContract, attempt = 3): Promise<number> {
    try {
      return (await this.publicClient.readContract({
        address: getAddress(contractInfo.address),
        abi: contractInfo.abi,
        functionName: 'decimals',
      })) as number;
    } catch (e) {
      if (e instanceof ContractFunctionExecutionError) {
        if (attempt > 0) {
          await sleep(0.3);
          return this.getDecimalsByContract(contractInfo, attempt - 1);
        }

        throw new Error(
          `Unable to get decimals successfully: ${e.shortMessage}. Please try to change RPC for ${this.network}`
        );
      }
      throw e;
    }
  }

  async getJustBalanceByContract(
    contractInfo: TokenContract,
    nftId?: number,
    walletAddress?: Hex,
    attempt = 3
  ): Promise<bigint> {
    try {
      const currentWalletAddress = walletAddress || this.walletAddress;
      return (await this.publicClient.readContract({
        address: getAddress(contractInfo.address),
        abi: contractInfo.abi,
        functionName: 'balanceOf',
        args: typeof nftId === 'number' ? [currentWalletAddress, BigInt(nftId)] : [currentWalletAddress],
      })) as bigint;
    } catch (e) {
      if (e instanceof ContractFunctionExecutionError) {
        if (e.shortMessage.includes('The contract function "balanceOf" returned no data ("0x")')) {
          throw new Error(`Contract ${contractInfo.address} doesnt have balanceOf in ${this.network}`);
        }

        if (attempt > 0) {
          await sleep(0.3);
          return this.getJustBalanceByContract(contractInfo, nftId, walletAddress, attempt - 1);
        }

        throw new Error(
          `Unable to get balance successfully: ${e.shortMessage}. Please try to change RPC for ${this.network}`
        );
      }
      throw e;
    }
  }

  async getBalanceByContract(contractInfo: TokenContract, walletAddress?: Hex): Promise<Balance> {
    const weiBalance = await this.getJustBalanceByContract(contractInfo, undefined, walletAddress);

    const decimals = await this.getDecimalsByContract(contractInfo);
    const intBalance = decimalToInt({ amount: weiBalance, decimals });

    return { wei: weiBalance, int: intBalance, decimals };
  }

  async getNativeOrContractBalance(
    isNativeContract: boolean,
    contractInfo?: TokenContract,
    walletAddress?: Hex
  ): Promise<Balance> {
    return isNativeContract
      ? await this.getNativeBalance(walletAddress)
      : await this.getBalanceByContract(contractInfo!, walletAddress);
  }

  async getNativeOrContractSymbol(isNativeContract: boolean, contractInfo?: TokenContract): Promise<Tokens> {
    return isNativeContract
      ? (this.chainData.nativeCurrency.symbol as Tokens)
      : await this.getSymbolByContract(contractInfo!);
  }

  async getSymbolByContract(contractInfo: TokenContract): Promise<Tokens> {
    return (await this.publicClient.readContract({
      address: getAddress(contractInfo.address),
      abi: contractInfo.abi,
      functionName: 'symbol',
    })) as Tokens;
  }

  async getMultipleBalancesByContracts(contractInfos: TokenContract[], attempt = 3): Promise<BalanceWithSymbol[]> {
    if (!contractInfos.length) return [];

    try {
      const multicallRequests: any[] = [];
      const callTags: { token: TokenContract; type: 'symbol' | 'decimals' | 'balanceOf' }[] = [];

      for (const token of contractInfos) {
        if (!token.name) {
          multicallRequests.push({
            address: getAddress(token.address),
            abi: defaultTokenAbi,
            functionName: 'symbol',
          });
          callTags.push({ token, type: 'symbol' });
        }

        if (token.decimals === undefined) {
          multicallRequests.push({
            address: getAddress(token.address),
            abi: defaultTokenAbi,
            functionName: 'decimals',
          });
          callTags.push({ token, type: 'decimals' });
        }

        multicallRequests.push({
          address: getAddress(token.address),
          abi: defaultTokenAbi,
          functionName: 'balanceOf',
          args: [this.walletAddress],
        });
        callTags.push({ token, type: 'balanceOf' });
      }

      const results = await this.publicClient.multicall({
        contracts: multicallRequests,
        // allowFailure: true,
        batchSize: 0,
      });

      const balancesMap = new Map<string, Partial<BalanceWithSymbol>>();

      for (let i = 0; i < results.length; i++) {
        const res = results[i];
        const tag = callTags[i];

        if (res && tag) {
          const key = tag.token.address;

          if (!balancesMap.has(key)) {
            balancesMap.set(key, {});
          }

          if (res.status === 'success') {
            const entry = balancesMap.get(key)!;

            if (tag.type === 'symbol') {
              entry.symbol = res.result as Tokens;
            } else if (tag.type === 'decimals') {
              entry.decimals = res.result as number;
            } else if (tag.type === 'balanceOf') {
              entry.wei = res.result as bigint;
            }
          }
        }
      }

      const balances: BalanceWithSymbol[] = [];

      for (const token of contractInfos) {
        const key = token.address;
        const result = balancesMap.get(key) || {};

        const decimals = (token.decimals ? result.decimals : result.decimals) ?? ETH_DECIMAL;
        const symbol = (token.name ? token.name : result.symbol) as Tokens;
        const wei = result.wei || 0n;
        const int = decimalToInt({ amount: wei, decimals });

        balances.push({ decimals, symbol, wei, int });
      }

      return balances;
    } catch (e) {
      if (e instanceof ContractFunctionExecutionError) {
        if (e.shortMessage.includes('The contract function "balanceOf" returned no data ("0x")')) {
          throw new Error(`Some of provided addresses doesnt have balanceOf in ${this.network}`);
        }

        if (attempt > 0) {
          await sleep(0.3);
          return this.getMultipleBalancesByContracts(contractInfos, attempt - 1);
        }

        throw new Error(
          `Unable to get balances successfully: ${e.shortMessage}. Please try to change RPC for ${this.network}`
        );
      }
      throw e;
    }
  }

  async approve(
    tokenContract: Hex,
    projectContract: Hex,
    amount: bigint,
    gweiRange?: NumberRange,
    gasLimitRange?: NumberRange
  ) {
    const randomAmount = getRandomBigInt([30000000000000000000000n, maxUint256]);

    const allowanceAmount = await this.publicClient.readContract({
      address: getAddress(tokenContract),
      abi: defaultTokenAbi,
      functionName: 'allowance',
      args: [this.walletAddress, getAddress(projectContract)],
    });

    if (allowanceAmount === 0n || allowanceAmount < amount) {
      this.logger.info('Starting an approve transaction...');
      const feeOptions = await getGasOptions({
        gweiRange,
        gasLimitRange,
        network: this.network as SupportedNetworks,
        publicClient: this.publicClient,
      });
      const txHash = await this.walletClient.writeContract({
        address: getAddress(tokenContract),
        abi: defaultTokenAbi,
        functionName: 'approve',
        args: [getAddress(projectContract), randomAmount],
        ...feeOptions,
      });

      const waitedTx = await this.waitTxReceipt(txHash);

      if (waitedTx) {
        this.logger.success(`Check approve transaction - ${this.explorerLink}/tx/${txHash}`);

        await sleepByRange(
          this.routeSettings.startSettings?.delay.betweenTransactions || settings.delay.betweenTransactions,
          {},
          this.logger
        );
      } else {
        throw new Error('Approve failed');
      }
    } else {
      const allowanceMsg = `${allowanceAmount}`.length >= 30 ? 'INFINITE' : allowanceAmount;
      this.logger.info(`Contract was already approved for ${allowanceMsg}`);
    }
  }

  async waitTxReceipt(txHash: Hex): Promise<TransactionReceipt | void> {
    // const unableToWaitMsg = 'Unable to wait for txReceipt:';
    const txHashWasntFoundMsg = 'Transaction hash was not found';
    let shouldCheckTx = false;

    try {
      await sleepByRange(this.routeSettings.startSettings?.delay.beforeTxReceipt || settings.delay.beforeTxReceipt);

      const txReceipt = await this.publicClient.waitForTransactionReceipt({
        hash: txHash,
        ...WAIT_TX_CONFIG,
      });

      if (!txReceipt?.transactionHash) {
        throw new Error(txHashWasntFoundMsg);
      }

      if (txReceipt.status !== 'success') {
        throw new Error(`${WAIT_TX_ERROR_MESSAGE} [${txReceipt.status}]`);
      }

      return txReceipt;
    } catch (err) {
      const errMessage = (err as Error).message;

      if (
        errMessage.includes(WAIT_TX_TIMEOUT) ||
        errMessage.includes(WAIT_TX_TIMEOUTED) ||
        errMessage.includes(WAIT_TX_BLOCK_ERROR)
      ) {
        shouldCheckTx = true;
      } else {
        throw err;
      }

      // this.logger.warning(`${unableToWaitMsg} ${errMessage}`);
    }

    if (!shouldCheckTx) return;

    await sleepByRange(this.routeSettings.startSettings?.delay.beforeTxReceipt || settings.delay.beforeTxReceipt);

    const maxAttempts = this.network === 'neon' ? 20 * 60 : 3 * 60;
    let waitAttempt = 0;
    let txReceipt;
    while (!txReceipt && waitAttempt < maxAttempts) {
      try {
        const tx = await this.publicClient.getTransaction({ hash: txHash });
        if (!tx) {
          throw new Error('Unable to wait for transaction: transaction not found');
        }

        txReceipt = await this.publicClient.getTransactionReceipt({ hash: txHash });
      } catch (err) {
        if (err instanceof InvalidParamsRpcError) {
          throw new Error('Unable to wait for transaction: hash not found');
        }

        await sleep(1);
        waitAttempt++;
      }
    }

    if (!txReceipt?.transactionHash) {
      throw new Error(txHashWasntFoundMsg);
    }

    if (txReceipt.status !== 'success') {
      throw new Error(`${WAIT_TX_ERROR_MESSAGE} [${txReceipt.status}]`);
    }

    return;
  }

  private transformPrivateKey(privateKey: string, index: number) {
    const errLine = `Secret phrase for line ${index + 1} is incorrect`;

    if (privateKey) {
      try {
        // * For manual create wallet from non-encrypted key
        if (privateKey?.startsWith('0x') && privateKey?.length === 66) {
          return privateKey as Hex;
        }

        const decryptedKey = decryptKey(privateKey);

        return convertPrivateKey(decryptedKey);
      } catch (err) {
        const e = err as Error;
        const errorMessage = e.message;

        if (errorMessage.includes('Malformed UTF-8 data')) {
          this.logger?.error(errLine);
        }

        throw err;
      }
    }

    return '0x';
  }

  private transformMnemonic(mnemonic?: string, index?: number) {
    if (mnemonic) {
      const errLine = `Secret phrase for line ${(index || 0) + 1} is incorrect`;

      try {
        // * For manual create wallet from mnemonic
        if (mnemonic?.trim()?.split(' ')?.length === 12) {
          return mnemonic;
        }

        return decryptKey(mnemonic);
      } catch (err) {
        const e = err as Error;
        const errorMessage = e.message;

        if (errorMessage.includes('Malformed UTF-8 data')) {
          this.logger?.error(errLine);
        }

        throw err;
      }
    }

    return;
  }

  private getPublicClient(): PublicClient {
    return createPublicClient({
      chain: this.chainData,
      transport: this.getTransport(this.currentRpc),
      batch: { multicall: true },
    });
  }

  private getWalletClient(): WalletClient {
    const account = (() => {
      try {
        return this.mnemonic ? mnemonicToAccount(this.mnemonic) : privateKeyToAccount(this.privateKey || '0x');
      } catch (e) {
        return undefined;
      }
    })();

    let params = {
      chain: this.chainData,
      transport: this.getTransport(this.currentRpc),
    };
    if (account) params = Object.assign(params, { account });

    return createWalletClient(params);
  }
}

export const getRpcUrl = (network: Networks, proxy?: string, updateProxyLink?: string) =>
  `http://localhost:${PORT_TO_USE}/?rpc=${getRpc(network)}&proxyUrl=${proxy || ''}&updateProxyLink=${
    updateProxyLink || ''
  }&network=${network}`;
