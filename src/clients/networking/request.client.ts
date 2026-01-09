import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { Dispatcher, request } from 'undici';

import { RequestConfig } from '@/libs/networking';
import { getRandomUserAgent } from '@/libs/networking';

@Injectable()
export class RequestClient {
  private readonly logger = new Logger(RequestClient.name);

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

  public generateBrowserHeaders(additionalHeaders: Record<string, string> = {}): Record<string, string> {
    return {
      accept: '*/*',
      'accept-language': 'en-US;q=0.8,en;q=0.7',
      'content-type': 'application/json',
      'User-Agent': getRandomUserAgent(),
      pragma: 'no-cache',
      priority: 'u=0, i',

      ...additionalHeaders,
    };
  }

  private async makeRequest<T>(method: Dispatcher.HttpMethod, url: string, config: RequestConfig): Promise<T> {
    try {
      const { urlParams, headers, hideWarnLogStatuses = [], ...undiciOptions } = config;

      const finalUrl = this.buildUrl(url, urlParams);

      const { body, statusCode } = await request(finalUrl, {
        method,
        headers,
        signal: AbortSignal.timeout(60_000),
        ...undiciOptions,
      });

      // * Error handling
      if (statusCode >= 400) {
        const errorText = await body.text().catch(() => 'Unknown Error');

        if (!hideWarnLogStatuses.includes(statusCode)) {
          this.logger.warn(`[${method}] ${finalUrl} failed: ${statusCode} | ${errorText}`);
        }

        throw new HttpException(
          {
            message: `External API request failed`,
            statusCode,
            error: errorText,
          },
          statusCode
        );
      }

      return (await body.json()) as T;
    } catch (error) {
      if (error instanceof HttpException) throw error;

      this.logger.error(`Network Error [${method}] ${url}`, error);
      throw new HttpException('Service Unavailable', HttpStatus.SERVICE_UNAVAILABLE);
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
