import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '@prisma';
import { ProxyStatus } from '@prisma/client';
import { ProxyAgent, request } from 'undici';

import { CreateProxyDto } from './dto/create-proxy.dto';
import { ProxyObject } from './interfaces/proxy.interface';

interface IpApiResponse {
  origin?: string;
  ip?: string;
  dns?: { ip?: string };
  query?: string;
  data?: { connection?: { ipAddress?: string } };
}

@Injectable()
export class ProxyService {
  private readonly logger = new Logger(ProxyService.name);

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService
  ) {}

  getAndValidateProxyObject(url: string): ProxyObject | null {
    const errMsg = `Proxy format ${url} is invalid`;

    try {
      const urlPattern = /^(socks5|http|https):\/\/([^:]+):([^@]+)@([^:]+):(\d+)$/i;
      const match = url.match(urlPattern);
      if (!match) {
        this.logger.error(errMsg);
        return null;
      }

      const [, protocol, login, pass, ip, port] = match;

      if (!protocol || !login || !pass || !ip || !port) {
        this.logger.error(errMsg);
        return null;
      }

      if (protocol === 'socks5') {
        this.logger.error('Socks5 proxies are not supported');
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
      this.logger.error(`Unable to prepare proxy: ${error.message}`);
      return null;
    }
  }

  async addProxies(proxies: CreateProxyDto[]) {
    const proxyObjects = proxies
      .map((proxy) => {
        const proxyObject = this.getAndValidateProxyObject(proxy.url);

        if (!proxyObject) return null;

        return {
          ...proxyObject,
          status: proxy.status || ProxyStatus.READY,
          updateLink: proxy.updateLink,
        };
      })
      .filter(Boolean);

    if (proxyObjects.length) {
      await this.prisma.proxy.createMany({
        data: proxyObjects,
        skipDuplicates: true,
      });
    }
  }

  async addProxy(proxy: CreateProxyDto) {
    const proxyObject = this.getAndValidateProxyObject(proxy.url);

    if (proxyObject) {
      await this.prisma.proxy.create({
        data: {
          ...proxyObject,
          status: proxy.status || ProxyStatus.READY,
          updateLink: proxy.updateLink,
        },
      });
    }
  }

  async getAllProxies() {
    return this.prisma.proxy.findMany();
  }

  async getFirstProxyByStatus(status: ProxyStatus) {
    return this.prisma.proxy.findFirst({
      where: { status },
    });
  }

  async changeProxyStatus(url: string, status: ProxyStatus) {
    return this.prisma.proxy.update({
      where: { url },
      data: { status },
    });
  }

  async deleteProxy(url: string) {
    return this.prisma.proxy.delete({
      where: { url },
    });
  }

  async clearAllProxies() {
    return this.prisma.proxy.deleteMany({});
  }

  async changeAllProxiesStatus(status: ProxyStatus) {
    return this.prisma.proxy.updateMany({
      data: { status },
    });
  }

  getProxyDispatcher(url: string) {
    return new ProxyAgent(url);
  }
  async getAvailableProxyDispatcher() {
    let proxyObject = await this.getFirstProxyByStatus(ProxyStatus.READY);
    if (!proxyObject) {
      await this.changeAllProxiesStatus(ProxyStatus.READY);

      proxyObject = await this.getFirstProxyByStatus(ProxyStatus.READY);
    }

    if (!proxyObject) {
      this.logger.error(`No available proxies found`);

      return;
    }

    const dispatcher = this.getProxyDispatcher(proxyObject.url);

    if (proxyObject.updateLink) {
      try {
        await request(proxyObject.updateLink, {
          dispatcher,
          method: 'GET',
          headers: {
            'Content-Type': 'text/html',
            Accept: '*/*',
            Connection: 'keep-alive',
          },
          signal: AbortSignal.timeout(60_000),
        });
      } catch (err) {
        const errMsg = (err as Error).message;

        const errPrefix = 'Unable to update proxy IP: ';
        if (errMsg.includes('socket hang up')) {
          this.logger.error(errPrefix + 'Please try to remove port from updateProxyLink domain');
        } else if (errMsg.includes('self-signed certificate')) {
          this.logger.error(errPrefix + 'Please try to change protocol from https to http');
        } else {
          this.logger.error(errPrefix + errMsg);
        }
      }
    }

    return dispatcher;
  }

  async closeProxyDispatcher(agent: ProxyAgent) {
    try {
      await agent.close();
    } catch (_) {}
  }

  async checkProxyConnection(agent: ProxyAgent) {
    const errMsg = `It can be some temporal issue or proxy is not correct`;
    const proxyCheckServices = [
      'https://api.myip.com',
      'https://demo.ip-api.com/json/?fields=66842623&lang=en',
      'https://web-api.nordvpn.com/v1/ips/info',
    ];

    let currentIp = '';

    for (const serviceUrl of proxyCheckServices) {
      try {
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
        };

        // * Set origin for demo.ip-api.com
        if (serviceUrl.includes('demo.ip-api.com')) {
          headers.origin = 'https://ip-api.com';
        }

        const { statusCode, body } = await request(serviceUrl, {
          dispatcher: agent,
          method: 'GET',
          headers: {
            'Content-Type': 'text/html',
            Accept: '*/*',
            Connection: 'keep-alive',
          },
          signal: AbortSignal.timeout(60_000),
        });
        const data = (await body.json()) as IpApiResponse;

        // * Check response
        if (statusCode === 200 && data) {
          // * Get proxy ip
          let proxyIp = data.origin || data.ip || data?.dns?.ip || data.query || data?.data?.connection?.ipAddress;
          if (!proxyIp) continue;

          // * Remove port if it exists (for IPv4:port format)
          proxyIp = proxyIp.includes(':') ? proxyIp.split(':')[0] : proxyIp;
          currentIp = proxyIp;

          break;
        }
      } catch (_) {}
    }

    // * Check if current ip is not found
    if (!currentIp) {
      this.logger.warn(`Unable to check current IP. ${errMsg}`);

      return '';
    }

    return currentIp;
  }
}
