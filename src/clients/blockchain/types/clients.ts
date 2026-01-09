import { Account, Chain, HttpTransport, WalletClient as WalletClientViem } from 'viem';
import { Networks } from './networks';

export interface DefaultClientConstruct {
  chainData: Chain;
  network: Networks;
  rpc: string;
  explorer: string;
}

export type WalletClient = WalletClientViem<HttpTransport, Chain, Account>;
