import firebaseRulesPlugin from '@firebase/eslint-plugin-security-rules';

export default [
  {
    ignores: ['dist/**/*', 'node_modules/**/*', 'src/**/*', 'server.js', 'server/**/*', 'shared/**/*', 'tests/**/*', 'vite.config.ts'],
  },
  firebaseRulesPlugin.configs['flat/recommended'],
];
