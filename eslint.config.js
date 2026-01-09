// eslint.config.mjs
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import tseslint from 'typescript-eslint';
import eslintPluginImport from 'eslint-plugin-import';
import eslintPluginPrettier from 'eslint-plugin-prettier';
import eslintPluginUnusedImports from 'eslint-plugin-unused-imports';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/** @type {import('eslint').Linter.FlatConfig[]} */
export default [
  // Глобальные игноры для всех последующих конфигов
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/build/**',
      '**/.next/**',
      '**/.turbo/**',
      '**/coverage/**',
      '**/*.d.ts',
    ],
  },

  // Базовый TypeScript-набор от typescript-eslint
  ...tseslint.configs.recommended,

  // Наш кастомный слой поверх recommended
  {
    files: ['src/backend/src/**/*.{ts,tsx,js,jsx}', 'src/frontend/**/*.{ts,tsx,js,jsx}'],

    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        // важное: СТРОКА, а не объект
        tsconfigRootDir: __dirname,
        // каждый tsconfig для своего подпроекта
        project: [
          path.join(__dirname, 'src/backend/tsconfig.json'),
          path.join(__dirname, 'src/frontend/tsconfig.json'),
        ],
      },
    },

    plugins: {
      import: eslintPluginImport,
      prettier: eslintPluginPrettier,
      'unused-imports': eslintPluginUnusedImports,
    },

    rules: {
      // наш уровень поверх recommended
      'no-console': 'warn',
      '@typescript-eslint/no-explicit-any': 'warn',

      // ----- imports -----
      'import/export': 'warn',
      'import/order': [
        'error',
        {
          groups: ['builtin', 'external', 'internal'],
          pathGroups: [
            {
              pattern: '@/**',
              group: 'external',
              position: 'after',
            },
          ],
          'newlines-between': 'always',
          alphabetize: {
            order: 'asc',
            caseInsensitive: true,
          },
        },
      ],

      // ----- unused imports -----
      '@typescript-eslint/no-unused-vars': 'off',
      'unused-imports/no-unused-imports': 'error',
      'unused-imports/no-unused-vars': [
        'warn',
        {
          vars: 'all',
          args: 'after-used',
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
        },
      ],

      // ----- prettier -----
      'prettier/prettier': 'error',
    },
  },
];
