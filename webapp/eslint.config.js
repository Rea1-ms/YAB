import parser from '@typescript-eslint/parser';
import svelte from 'eslint-plugin-svelte';
import svelteConfig from './svelte.config.js';

export default [
  ...svelte.configs.recommended,
  {
    files: ['src/**/*.svelte'],
    languageOptions: { parserOptions: { parser, svelteConfig } },
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['**/ws'],
              message: '页面和组件通过 api.ts 调用后端。',
            },
          ],
        },
      ],
    },
  },
];
