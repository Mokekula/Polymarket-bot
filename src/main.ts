import { logger } from './logger';
import { PolygonClient } from './clients/blockchain/polygon';
import { RequestClient } from './clients/networking';
import { TableManager } from './logger/table.manager';
import { sleep } from './helpers';

async function main() {
  logger.info('INFO');
  logger.success('SUCCESS');
  logger.error('ERROR');
  logger.warn('WARNING');
  logger.debug('DEBUG');

  // 1. Инициализация блокчейн клиента
  const poly = new PolygonClient();

  // 2. Инициализация HTTP клиента с прокси
  const http = new RequestClient();

  // 3. Инициализация таблицы
  const table = new TableManager(['Wallet', 'Balance (POL)', 'Status', 'IP']);

  // Цикл обновления данных
  while (true) {
    try {
      const balance = await poly.getNativeBalance();
      const ip = await http.get<any>('https://web-api.nordvpn.com/v1/ips/info');

      // Обновляем UI
      table.update([[poly.walletAddress, `${Number(balance.int).toFixed(4)}`, 'Active', ip.ip]]);
    } catch (error) {
      logger.error(`Error in main loop: ${(error as Error).message}`);
    } finally {
      await sleep(30);
    }
  }
}

main().catch((err) => logger.error(err));
