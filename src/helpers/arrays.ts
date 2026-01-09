import sample from 'lodash/sample';

export const getRandomItemFromArray = <T>(array: T[]): T => sample(array) as T;
