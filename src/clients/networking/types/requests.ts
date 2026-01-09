import { Dispatcher } from 'undici';

export interface RequestConfig extends Omit<Dispatcher.RequestOptions, 'origin' | 'path' | 'method'> {
  urlParams?: Record<string, string> | URLSearchParams;
  hideWarnLogStatuses?: number[];
}

export interface WebSocketConfig {
  name: string;
  url: string;
  headers?: Record<string, string>;
  protocols?: string | string[];
  reconnectDelay?: number;
  maxReconnectAttempts?: number;
  requestTimeout?: number;
  binaryMode?: boolean;
}

export interface WebSocketOptions {
  timeout?: number;
  retries?: number;
}

export interface WebSocketMessage {
  id?: string;
  type?: string;
  code?: number;
  data?: unknown;
  timestamp?: number;
}

export type MessageHandler = (message: WebSocketMessage, rawData: string | Buffer) => void;
