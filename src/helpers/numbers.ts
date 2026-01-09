import random from 'lodash/random';
import { NumberRange } from '../types';
import { formatUnits, parseUnits } from 'viem';

export const getRandomNumber = ([min, max]: NumberRange, isInteger: boolean = false) => {
  const currentRandom = random(min, max, !isInteger);

  if (currentRandom > max) {
    return max;
  }
  if (currentRandom < min) {
    return min;
  }

  return currentRandom;
};

export const intToDecimal = (amount: number, decimals = 18) => {
  return parseUnits(amount.toString(), decimals);
};

export const decimalToInt = (amount: bigint, decimals = 18) => {
  return Number(formatUnits(amount, decimals));
};
