import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';

/**
 * 前端 ESLint 配置（flat config）。
 * 重点接住 tsc 查不出的问题：hooks 依赖缺失、未使用变量、显式 any。
 * 首次接入以 warn 为主，避免历史代码一次性把 CI 打红。
 */
export default tseslint.config(
  {
    // src/vendor 是第三方压缩产物，tests/*.cjs 是 CommonJS 脚本，均不参与 lint
    ignores: ['dist*/**', 'node_modules/**', 'public/**', 'coverage/**', 'src/vendor/**', '**/*.cjs'],
  },
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.{ts,tsx}', 'tests/**/*.{ts,tsx}'],
    languageOptions: {
      globals: { ...globals.browser, ...globals.node },
      parserOptions: { ecmaVersion: 2022, sourceType: 'module', ecmaFeatures: { jsx: true } },
    },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      // 新版 react-hooks 的“React Compiler 友好”规则，对存量代码多为建议性提示，先降级为警告
      'react-hooks/set-state-in-effect': 'warn',
      'react-hooks/refs': 'warn',
      'react-hooks/purity': 'warn',
      'react-hooks/immutability': 'warn',
      'react-hooks/preserve-manual-memoization': 'warn',
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/no-empty-object-type': 'warn',
      'no-console': ['warn', { allow: ['warn', 'error'] }],
      eqeqeq: ['warn', 'smart'],
      'prefer-const': 'warn',
    },
  },
);
