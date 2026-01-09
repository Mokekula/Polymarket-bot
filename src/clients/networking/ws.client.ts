import * as EventEmitter from 'events';

import { Injectable, Logger } from '@nestjs/common';
import { WebSocket } from 'ws';

import { MessageHandler, RequestOptions, WebSocketConfig, WebSocketMessage } from '@/libs/networking';

@Injectable()
export class WebSocketClient {
  createClient(config: WebSocketConfig): WebSocketClientService {
    return new WebSocketClientService(config);
  }
}

export class WebSocketClientService extends EventEmitter {
  private ws: WebSocket | null = null;
  private readonly logger: Logger;
  private readonly config: Required<Omit<WebSocketConfig, 'proxyAgent' | 'headers' | 'protocols'>> &
    Pick<WebSocketConfig, 'proxyAgent' | 'headers' | 'protocols'>;

  private _currentSessionId: string = '';
  private isConnected = false;
  private reconnectAttempts = 0;
  private manualDisconnect = false;
  private requestIdCounter = 0;
  private pingInterval: NodeJS.Timeout | null = null;
  private isAlive = true;

  // * Storage for pending requests (Promise responses)
  private pendingRequests = new Map<
    string,
    {
      resolve: (value?: unknown) => void;
      reject: (reason?: unknown) => void;
      timeout: NodeJS.Timeout;
    }
  >();

  // * Message handlers
  private messageHandlers = new Map<string, MessageHandler>();
  private globalMessageHandler: MessageHandler | null = null;

  constructor(config: WebSocketConfig) {
    super();

    this.logger = new Logger(`${WebSocketClient.name}:${config.name}`);

    this.config = {
      name: config.name,
      url: config.url,
      headers: config.headers || {},
      protocols: config.protocols || [],
      reconnectDelay: config.reconnectDelay || 5000,
      maxReconnectAttempts: config.maxReconnectAttempts ?? 10,
      requestTimeout: config.requestTimeout || 30000,
      binaryMode: config.binaryMode || false,
      proxyAgent: config.proxyAgent,
    };
  }

  public get internalId(): string {
    return this._currentSessionId;
  }

  /**
   * Connect to server
   */
  public async connect(): Promise<void> {
    if (this.isConnected) return;

    return new Promise((resolve, reject) => {
      try {
        const options: WebSocket.ClientOptions = {
          headers: this.config.headers,
        };

        if (this.config.proxyAgent) {
          options.agent = this.config.proxyAgent;
        }

        this.logger.log(`Connecting to ${this.config.url}...`);
        this.ws = new WebSocket(this.config.url, this.config.protocols, options);

        // * Timeout for connection itself (not to be confused with requests)
        const connectionTimeout = setTimeout(() => {
          if (!this.isConnected) {
            this.ws?.terminate(); // * Forcefully terminate if hanging
            reject(new Error('WebSocket connection timeout'));
          }
        }, 15000);

        this.setupEventHandlers();

        // * Temporary listeners for Promise connect()
        const onOpen = () => {
          clearTimeout(connectionTimeout);
          this.isConnected = true;
          this.reconnectAttempts = 0;
          this.manualDisconnect = false;
          this.logger.log('WebSocket connected');
          this.isAlive = true;
          this._currentSessionId = `sess_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
          this.startHeartbeat();
          this.emit('connected', this._currentSessionId);
          resolve();
          this.ws?.off('error', onError); // * Clean up after ourselves
        };

        const onError = (err: Error) => {
          clearTimeout(connectionTimeout);
          this.logger.error(`Connection error: ${err.message}`);
          reject(err);
        };

        this.ws.once('open', onOpen);

        this.ws.once('error', onError);
      } catch (error) {
        reject(error);
      }
    });
  }

  /**
   * Manual disconnection
   */
  public disconnect(): void {
    this.manualDisconnect = true;
    this.isConnected = false;
    this._currentSessionId = '';
    this.clearPendingRequests('WebSocket disconnected manually');

    if (this.ws) {
      this.ws.removeAllListeners(); // * Remove listeners to avoid triggering onclose reconnect logic
      this.ws.close();
      this.ws = null;
    }
    this.logger.log('Disconnected');
  }

  /**
   * Send request and wait for response (Request-Response)
   */
  public async sendRequest<T = unknown>(
    message: WebSocketMessage,
    // * Optional filter: how to determine if the response is for this specific request?
    responseFilter?: (msg: WebSocketMessage) => boolean,
    options: RequestOptions = {}
  ): Promise<T> {
    if (!this.isConnected || !this.ws) throw new Error('WebSocket not connected');

    // * Generate ID if not present
    if (!message.id) {
      message.id = this.generateRequestId();
    }
    const reqId = message.id;
    const timeoutMs = options.timeout || this.config.requestTimeout;

    return new Promise<T>((resolve, reject) => {
      // * 1. Timeout timer
      const timeoutHandle = setTimeout(() => {
        this.pendingRequests.delete(reqId);
        this.messageHandlers.delete(`temp_${reqId}`); // * Clean up temporary handler
        reject(new Error(`WS Request timeout (${timeoutMs}ms)`));
      }, timeoutMs);

      // * 2. Save Promise
      this.pendingRequests.set(reqId, {
        resolve: (data) => {
          clearTimeout(timeoutHandle);
          resolve(data as T);
        },
        reject: (err) => {
          clearTimeout(timeoutHandle);
          reject(err);
        },
        timeout: timeoutHandle,
      });

      // * 3. Create temporary filter to catch response
      const defaultFilter = (msg: WebSocketMessage) => msg.id === reqId;
      const actualFilter = responseFilter || defaultFilter;

      // * Register temporary handler that will check each incoming message
      const tempHandlerKey = `temp_${reqId}`;
      this.messageHandlers.set(tempHandlerKey, (msg) => {
        if (actualFilter(msg)) {
          // * Found response!
          this.messageHandlers.delete(tempHandlerKey);
          const pending = this.pendingRequests.get(reqId);
          if (pending) {
            this.pendingRequests.delete(reqId);
            pending.resolve(msg.data || msg); // * Return data or entire message
          }
        }
      });

      // * 4. Send message
      this.send(message);
    });
  }

  /**
   * Just send message (Fire and Forget)
   */
  public send(message: WebSocketMessage | string): void {
    if (!this.isConnected || !this.ws) {
      this.logger.warn('Attempted to send message while disconnected');
      return;
    }
    const str = typeof message === 'string' ? message : this.serializeMessage(message);
    this.ws.send(str);
  }

  /**
   * Wait for specific message
   */
  public async waitForMessage<T = unknown>(
    filter: (msg: WebSocketMessage) => boolean,
    timeout: number = 30000
  ): Promise<T> {
    return new Promise((resolve, reject) => {
      const timeoutHandle = setTimeout(() => {
        this.messageHandlers.delete(tempKey);
        reject(new Error(`Message timeout after ${timeout}ms`));
      }, timeout);

      const tempKey = `temp_${Date.now()}_${Math.random()}`;
      this.messageHandlers.set(tempKey, (msg: WebSocketMessage) => {
        if (filter(msg)) {
          clearTimeout(timeoutHandle);
          this.messageHandlers.delete(tempKey);
          resolve((msg.data || msg) as T);
        }
      });
    });
  }

  /**
   * Subscribe to message type
   */
  public subscribeOn(type: string, handler: MessageHandler): void {
    this.messageHandlers.set(type, handler);
  }

  public unsubscribeOff(type: string): void {
    this.messageHandlers.delete(type);
  }

  public setGlobalHandler(handler: MessageHandler): void {
    this.globalMessageHandler = handler;
  }

  public checkIsConnected() {
    return this.ws.readyState === WebSocket.OPEN;
  }

  // * --- Internal implementation (Private) ---

  private setupEventHandlers(): void {
    if (!this.ws) return;

    this.ws.on('message', (data: WebSocket.RawData) => {
      this.isAlive = true;
      this.handleIncomingMessage(data);
    });

    this.ws.on('pong', () => {
      this.isAlive = true;
      // this.logger.warn('WS Heartbeat done!');
    });

    this.ws.on('close', (code, reason) => {
      this.stopHeartbeat();
      this.isConnected = false;
      this._currentSessionId = '';
      this.logger.warn(`Connection closed: ${code} ${reason.toString()}`);

      // * Reset pending requests
      this.clearPendingRequests('Connection closed');

      this.emit('disconnected', { code, reason: reason.toString() });

      if (!this.manualDisconnect) {
        this.scheduleReconnect();
      }
    });

    this.ws.on('error', (err) => {
      this.logger.error(`WS Error: ${err.message}`);
      // * Usually 'close' fires after 'error', so reconnect happens there
    });
  }

  private handleIncomingMessage(rawData: WebSocket.RawData): void {
    try {
      let stringData: string;
      const bufferData: WebSocket.RawData = rawData;

      // * 1. Convert to string
      if (Buffer.isBuffer(rawData)) {
        stringData = rawData.toString('utf-8');
      } else if (rawData instanceof ArrayBuffer) {
        stringData = Buffer.from(rawData).toString('utf-8');
      } else {
        // * Buffer[]
        stringData = rawData.toString();
      }

      // * 2. Parsing
      const message = this.parseMessage(stringData, bufferData);
      this.emit('message', message);

      // * 3. Global handler
      if (this.globalMessageHandler) {
        this.globalMessageHandler(message, stringData);
      }

      // * 4. Specific handlers
      // * First check temporary handlers (for req/res)
      this.messageHandlers.forEach((handler, key) => {
        // * If this is a type-based handler
        if (message.type && key === message.type) {
          handler(message, stringData);
        }
        // * If this is a temporary request handler (it checks the filter internally)
        else if (key.startsWith('temp_')) {
          handler(message, stringData);
        }
      });
    } catch (error) {
      this.logger.error('Failed to handle message', error);
    }
  }

  private parseMessage(rawStr: string, rawBin: unknown): WebSocketMessage {
    // * Logic from old code (Code + JSON or Binary)
    if (this.config.binaryMode && Buffer.isBuffer(rawBin)) {
      return { data: rawBin, type: 'binary' };
    }

    // * Attempt to parse "123{json}" format
    const codeMatch = rawStr.match(/^(\d+)([\s\S]*)/); // * Match any character including newlines
    if (codeMatch && codeMatch[1]) {
      const code = parseInt(codeMatch[1], 10);
      const jsonPart = codeMatch[2];
      try {
        const parsed = JSON.parse(jsonPart);
        return { code, data: parsed, type: 'coded' };
      } catch {
        return { code, data: jsonPart, type: 'coded_raw' };
      }
    }

    // * Regular JSON
    try {
      const parsed = JSON.parse(rawStr);
      return { ...parsed, type: parsed.type || 'json' };
    } catch {
      return { data: rawStr, type: 'text' };
    }
  }

  private serializeMessage(msg: WebSocketMessage): string {
    // * "code + JSON" logic
    if (typeof msg.code === 'number') {
      const { code, ...rest } = msg;
      // * If data exists, serialize it, otherwise empty string
      const dataStr = rest.data ? JSON.stringify(rest.data) : '';
      return `${code}${dataStr}`;
    }
    return JSON.stringify(msg.data || msg);
  }

  private generateRequestId(): string {
    return `${Date.now()}_${++this.requestIdCounter}`;
  }

  private clearPendingRequests(reason: string): void {
    this.pendingRequests.forEach((req) => {
      clearTimeout(req.timeout);
      req.reject(new Error(reason));
    });
    this.pendingRequests.clear();
    // * Clean up temporary handlers too
    const keysToDelete: string[] = [];
    this.messageHandlers.forEach((_, key) => {
      if (key.startsWith('temp_')) keysToDelete.push(key);
    });
    keysToDelete.forEach((key) => this.messageHandlers.delete(key));
  }

  private scheduleReconnect(): void {
    if (this.config.maxReconnectAttempts && this.reconnectAttempts >= this.config.maxReconnectAttempts) {
      this.logger.error(`Max reconnect attempts (${this.config.maxReconnectAttempts}) reached. Giving up.`);
      return;
    }

    this.reconnectAttempts++;
    this.logger.warn(`Reconnecting in ${this.config.reconnectDelay}ms (Attempt ${this.reconnectAttempts})...`);

    setTimeout(() => {
      this.connect().catch(() => {}); // * catch needed to prevent unhandled promise rejection
    }, this.config.reconnectDelay);
  }

  private startHeartbeat() {
    this.stopHeartbeat();
    this.isAlive = true;
    this.pingInterval = setTimeout(() => {
      if (this.ws?.readyState !== WebSocket.OPEN) return;

      if (this.isAlive === false) {
        this.logger.warn('WS Heartbeat failed (no activity for 60s). Terminating...');
        this.ws.terminate();
        return;
      }

      this.isAlive = false;
      this.ws.ping();

      this.startHeartbeat();
    }, 60000);
  }

  private stopHeartbeat() {
    if (this.pingInterval) {
      clearTimeout(this.pingInterval);
      this.pingInterval = null;
    }
  }
}
