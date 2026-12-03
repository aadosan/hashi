import js from '@eslint/js';
import globals from 'globals';
import prettier from 'eslint-config-prettier';

export default [
  { ignores: ['dist/', 'dev-dist/', 'coverage/', 'fixtures/', '.netlify/'] },
  js.configs.recommended,
  {
    files: ['src/**/*.js'],
    // __DEPLOY_CONTEXT__, __APP_COMMIT__, __APP_VERSION__: build-time constants from vite.config.js
    languageOptions: {
      globals: {
        ...globals.browser,
        __DEPLOY_CONTEXT__: 'readonly',
        __APP_COMMIT__: 'readonly',
        __APP_VERSION__: 'readonly',
      },
    },
  },
  {
    files: ['public/push-sw.js'],
    languageOptions: { globals: globals.serviceworker },
  },
  {
    files: ['src/workers/**/*.js'],
    languageOptions: { globals: globals.worker },
  },
  {
    files: ['netlify/**/*.{js,mjs}', '*.config.js', 'scripts/**/*.{js,mjs}'],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['tests/**/*.js'],
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
  },
  {
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'no-console': ['warn', { allow: ['warn', 'error'] }],
    },
  },
  {
    // CLI scripts report on the console
    files: ['scripts/**/*.{js,mjs}'],
    rules: { 'no-console': 'off' },
  },
  prettier,
];
