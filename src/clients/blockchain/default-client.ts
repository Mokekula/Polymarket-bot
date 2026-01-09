import {
  Chain,
  ContractFunctionExecutionError,
  createPublicClient,
  createWalletClient,
  formatEther,
  getAddress,
  Hex,
  http,
  HttpTransport,
  InvalidParamsRpcError,
  PublicClient,
  TransactionReceipt,
} from 'viem';
import { mnemonicToAccount, privateKeyToAccount } from 'viem/accounts';
import { DefaultClientConstruct, Networks, WalletClient } from './types';
import { CONFIG } from '../../config';
import {
  NO_BALANCE_DATA,
  TRANSPORT_CONFIG,
  TX_HASH_NOT_FOUND,
  WAIT_TX_BLOCK_ERROR,
  WAIT_TX_CONFIG,
  WAIT_TX_ERROR_MESSAGE,
  WAIT_TX_TIMEOUT,
  WAIT_TX_TIMEOUTED,
} from './constants';
import { TOKEN_ABI } from '../../constants';
import { decimalToInt, sleep } from '../../helpers';

export class DefaultClient {
  public walletAddress: Hex;
  public publicClient: PublicClient;
  public walletClient: WalletClient;

  public chainData: Chain;
  public network: Networks;
  public explorer: string;

  private readonly rpc: string;
  private readonly mnemonic?: string;
  private readonly privateKey: Hex;

  constructor({ chainData, network, rpc, explorer }: DefaultClientConstruct) {
    this.chainData = chainData;
    this.privateKey = CONFIG.WALLET.PRIVATE_KEY ? CONFIG.WALLET.PRIVATE_KEY : '0x';
    this.mnemonic = CONFIG.WALLET.MNEMONIC || '';
    this.network = network;
    this.rpc = rpc;
    this.explorer = explorer;
    this.publicClient = this.getPublicClient();
    this.walletClient = this.getWalletClient();
    this.walletAddress = this.walletClient?.account?.address || '0x';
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
      ...TRANSPORT_CONFIG,
    });
  }

  async getNativeBalance(walletAddress?: Hex) {
    const currentWalletAddress = walletAddress || this.walletAddress;
    const weiBalance = await this.publicClient.getBalance({ address: currentWalletAddress });
    const intBalance = Number(formatEther(weiBalance));
    const decimals = this.chainData.nativeCurrency.decimals;

    return { wei: weiBalance, int: intBalance, decimals };
  }

  async getDecimalsByContract(contract: Hex, attempt = 3): Promise<number> {
    try {
      return (await this.publicClient.readContract({
        address: getAddress(contract),
        abi: TOKEN_ABI,
        functionName: 'decimals',
      })) as number;
    } catch (e) {
      if (e instanceof ContractFunctionExecutionError) {
        if (attempt > 0) {
          await sleep(0.3);
          return this.getDecimalsByContract(contract, attempt - 1);
        }

        throw new Error(
          `Unable to get decimals successfully: ${e.shortMessage}. Please try to change RPC for ${this.network}`
        );
      }
      throw e;
    }
  }

  async getJustBalanceByContract(contract: Hex, nftId?: number, walletAddress?: Hex, attempt = 3): Promise<bigint> {
    try {
      const currentWalletAddress = walletAddress || this.walletAddress;
      return (await this.publicClient.readContract({
        address: getAddress(contract),
        abi: TOKEN_ABI,
        functionName: 'balanceOf',
        args: typeof nftId === 'number' ? [currentWalletAddress, BigInt(nftId)] : [currentWalletAddress],
      })) as bigint;
    } catch (e) {
      if (e instanceof ContractFunctionExecutionError) {
        if (e.shortMessage.includes(NO_BALANCE_DATA)) {
          throw new Error(`Contract ${contract} doesnt have balanceOf in ${this.network}`);
        }

        if (attempt > 0) {
          await sleep(0.3);
          return this.getJustBalanceByContract(contract, nftId, walletAddress, attempt - 1);
        }

        throw new Error(
          `Unable to get balance successfully: ${e.shortMessage}. Please try to change RPC for ${this.network}`
        );
      }
      throw e;
    }
  }

  async getBalanceByContract(contract: Hex, walletAddress?: Hex) {
    const weiBalance = await this.getJustBalanceByContract(contract, undefined, walletAddress);

    const decimals = await this.getDecimalsByContract(contract);
    const intBalance = decimalToInt(weiBalance, decimals);

    return { wei: weiBalance, int: intBalance, decimals };
  }

  async getNativeOrContractBalance(isNativeContract: boolean, contract?: Hex, walletAddress?: Hex) {
    return isNativeContract
      ? await this.getNativeBalance(walletAddress)
      : await this.getBalanceByContract(contract!, walletAddress);
  }

  async getNativeOrContractSymbol(isNativeContract: boolean, contract?: Hex): Promise<string> {
    return isNativeContract ? this.chainData.nativeCurrency.symbol : await this.getSymbolByContract(contract!);
  }

  async getSymbolByContract(contract: Hex): Promise<string> {
    return await this.publicClient.readContract({
      address: getAddress(contract),
      abi: TOKEN_ABI,
      functionName: 'symbol',
    });
  }

  async waitTxReceipt(txHash: Hex): Promise<TransactionReceipt | void> {
    let shouldCheckTx = false;

    try {
      const txReceipt = await this.publicClient.waitForTransactionReceipt({
        hash: txHash,
        ...WAIT_TX_CONFIG,
      });

      if (!txReceipt?.transactionHash) {
        throw new Error(TX_HASH_NOT_FOUND);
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
    }

    if (!shouldCheckTx) return;

    const maxAttempts = 60;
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
      throw new Error(TX_HASH_NOT_FOUND);
    }

    if (txReceipt.status !== 'success') {
      throw new Error(`${WAIT_TX_ERROR_MESSAGE} [${txReceipt.status}]`);
    }

    return;
  }

  private getPublicClient(): PublicClient {
    return createPublicClient({
      chain: this.chainData,
      transport: this.getTransport(this.rpc),
      batch: { multicall: true },
    });
  }

  private getWalletClient(): WalletClient {
    const account = (() => {
      return this.mnemonic ? mnemonicToAccount(this.mnemonic) : privateKeyToAccount(this.privateKey || '0x');
    })();

    let params = {
      chain: this.chainData,
      transport: this.getTransport(this.rpc),
    };
    if (account) params = Object.assign(params, { account });

    return createWalletClient(params);
  }
}
