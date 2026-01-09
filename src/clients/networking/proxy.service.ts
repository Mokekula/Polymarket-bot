import { logger } from '../../logger';
import { ProxyObject } from './types';
import { ProxyAgent } from 'undici';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { CONFIG } from '../../config';

export class ProxyService {
  static getAndValidateProxyObject(url: string): ProxyObject | null {
    const errMsg = `Proxy format ${url} is invalid`;

    try {
      const urlPattern = /^(socks5|http|https):\/\/([^:]+):([^@]+)@([^:]+):(\d+)$/i;
      const match = url.match(urlPattern);
      if (!match) {
        logger.error(errMsg);
        return null;
      }

      const [, protocol, login, pass, ip, port] = match;

      if (!protocol || !login || !pass || !ip || !port) {
        logger.error(errMsg);
        return null;
      }

      if (protocol === 'socks5') {
        logger.error('Socks5 proxies are not supported');
        return null;
      }

      return {
        url,
        protocol: protocol.toUpperCase(),
        login,
        pass,
        ip,
        port,
      };
    } catch (err) {
      const error = err as Error;
      logger.error(`Unable to prepare proxy: ${error.message}`);
      return null;
    }
  }

  static createProxyDispatcher(url = CONFIG.NETWORK.PROXY) {
    if (url) {
      ProxyService.getAndValidateProxyObject(url);

      return new ProxyAgent(url);
    }
  }
  static createHttpProxyAgent(url = CONFIG.NETWORK.PROXY) {
    if (url) {
      ProxyService.getAndValidateProxyObject(url);

      return new HttpsProxyAgent(url);
    }
  }
}
