import { Dispatcher, request } from 'undici';
import { RequestConfig } from './types';
import { CONFIG } from '../../config';
import { logger } from '../../logger';
import { UndiciHeaders } from 'undici/types/dispatcher';
import { ProxyService } from './proxy.service';

export class RequestClient {
  public async get<T>(url: string, config: RequestConfig = {}): Promise<T> {
    return this.makeRequest<T>('GET', url, config);
  }

  public async post<T>(url: string, body: string | object, config: RequestConfig = {}): Promise<T> {
    return this.makeRequest<T>('POST', url, {
      ...config,
      body: typeof body === 'object' ? JSON.stringify(body) : body,
    });
  }

  public async put<T>(url: string, body: string | object, config: RequestConfig = {}): Promise<T> {
    return this.makeRequest<T>('PUT', url, {
      ...config,
      body: typeof body === 'object' ? JSON.stringify(body) : body,
    });
  }

  public async delete<T>(url: string, config: RequestConfig = {}): Promise<T> {
    return this.makeRequest<T>('DELETE', url, config);
  }

  public generateBrowserHeaders(additionalHeaders: UndiciHeaders = {}): UndiciHeaders {
    return {
      accept: '*/*',
      'accept-language': 'en-US;q=0.8,en;q=0.7',
      'content-type': 'application/json',
      'User-Agent': CONFIG.NETWORK.UA,
      pragma: 'no-cache',
      priority: 'u=0, i',

      ...additionalHeaders,
    };
  }

  private async makeRequest<T>(method: Dispatcher.HttpMethod, url: string, config: RequestConfig): Promise<T> {
    const { urlParams, headers, ...options } = config;
    const finalUrl = this.buildUrl(url, urlParams);

    try {
      const { body, statusCode } = await request(finalUrl, {
        method,
        dispatcher: CONFIG.NETWORK.USE_PROXY ? ProxyService.createProxyDispatcher() : undefined,
        signal: AbortSignal.timeout(30_000),
        headers: this.generateBrowserHeaders(headers),
        ...options,
      });

      if (statusCode >= 400) {
        const errorText = await body.text();
        logger.error(`[${method}] ${finalUrl} failed: ${statusCode} | ${errorText}`);
        throw new Error(`Request failed with status ${statusCode}`);
      }

      return (await body.json()) as T;
    } catch (error) {
      logger.error(`Network Error [${method}] ${finalUrl}: ${(error as Error).message}`);
      throw error;
    }
  }

  private buildUrl(baseUrl: string, params?: Record<string, string> | URLSearchParams): string {
    if (!params) return baseUrl;

    let queryString = '';

    if (params instanceof URLSearchParams) {
      queryString = params.toString();
    } else {
      // * Create URLSearchParams from object and clean undefined/null values
      const cleanParams = new URLSearchParams();
      Object.entries(params).forEach(([key, value]) => {
        if (value !== undefined && value !== null) {
          cleanParams.append(key, String(value));
        }
      });
      queryString = cleanParams.toString();
    }

    if (!queryString) return baseUrl;

    // * Check if URL already has ?
    const separator = baseUrl.includes('?') ? '&' : '?';
    return `${baseUrl}${separator}${queryString}`;
  }
}
