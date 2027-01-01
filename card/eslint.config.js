// @ts-check
import tseslint from 'typescript-eslint';

export default tseslint.config(...tseslint.configs.recommended, {
  languageOptions: {
    parserOptions: { ecmaVersion: 2022, sourceType: 'module' },
  },
});
