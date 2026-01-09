import { logger } from '../logger';
import { NumberRange } from '../types';
import { getRandomNumber } from './numbers';

export const sleep = async (seconds: number, customMessage?: string): Promise<void> => {
  const waitMsg = `Fell asleep for ${+seconds.toFixed(2)} seconds`;
  const logMessage = customMessage ? `${customMessage}. ${waitMsg}` : waitMsg;

  logger.info(logMessage);

  let remainingMs = seconds * 1000;
  const maxMs = 2147483647;

  while (remainingMs > 0) {
    const waitMs = Math.min(remainingMs, maxMs);
    await new Promise((resolve) => setTimeout(resolve, waitMs));
    remainingMs -= waitMs;
  }
};

export const sleepByRange = async (delayRange: NumberRange, customMsg?: string) => {
  const delay = getRandomNumber(delayRange, true);

  return sleep(delay, customMsg);
};
