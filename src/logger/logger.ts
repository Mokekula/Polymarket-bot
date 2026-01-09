import pino from 'pino';

const customLevels = {
  debug: 20,
  info: 30,
  success: 35,
  warn: 40,
  error: 50,
};

const log = pino({
  level: process.env.LOG_LEVEL || 'debug',
  customLevels,
  useOnlyCustomLevels: true,
  formatters: {
    level: (label) => {
      return { level: label.toUpperCase() };
    },
  },
  transport: {
    target: 'pino-pretty',
    options: {
      colorize: true,
      levelFirst: true,
      translateTime: 'HH:MM:ss',
      ignore: 'pid,hostname',
      customColors: 'debug:magenta,info:white,success:green,warn:yellow,error:red',
      customLevels: Object.entries(customLevels)
        .map(([name, val]) => `${name}:${val}`)
        .join(','),
      levelColorizeByLevel: true,
    },
  },
});

export type Logger = pino.Logger<keyof typeof customLevels>;
export const logger = log as Logger;
