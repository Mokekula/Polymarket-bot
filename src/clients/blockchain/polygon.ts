import { polygon } from 'viem/chains';

import { DefaultClient } from './default-client';
import { Networks } from './types';
import { CONFIG } from '../../config';

export class PolygonClient extends DefaultClient {
  constructor() {
    super({
      chainData: polygon,
      network: Networks.POLYGON,
      rpc: CONFIG.RPC.POLYGON,
      explorer: CONFIG.EXPLORER.POLYGON,
    });
  }
}
