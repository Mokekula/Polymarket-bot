import { polygon } from 'viem/chains';

import { Networks } from '../types';
import { ClientConstruct, DefaultClient } from './default-client';

export class PolygonClient extends DefaultClient {
  constructor(params: ClientConstruct) {
    super({
      ...params,
      chainData: polygon,
      network: Networks.POLYGON,
    });
  }
}
