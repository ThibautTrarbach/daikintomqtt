// @ts-check

import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default defineConfig(
	{
		ignores: [
			'dist/**',
			'node_modules/**',
			'.daikin-api-docs/**',
			// Vendored Onecta cloud client (see AGENTS.md): not linted
			'src/daikin-cloud/**',
		],
	},
	{
		files: ['**/*.{js,mjs,cjs,ts}'],
		extends: [js.configs.recommended, tseslint.configs.recommended],
		languageOptions: {
			ecmaVersion: 2022,
			globals: {
				...globals.node,
			},
		},
		rules: {
			// Widespread on dynamic Onecta payloads; tracked as warnings, to be typed progressively
			'@typescript-eslint/no-explicit-any': 'warn',
			'@typescript-eslint/no-unused-vars': [
				'error',
				{
					argsIgnorePattern: '^_',
					varsIgnorePattern: '^_',
					caughtErrorsIgnorePattern: '^_',
					destructuredArrayIgnorePattern: '^_',
				},
			],
		},
	},
	{
		// Unit tests run with ts-node and need the global type declarations
		files: ['test/**/*.ts'],
		rules: {
			'@typescript-eslint/triple-slash-reference': 'off',
			// Some tests require() after stubbing globals, so imports run in the right order
			'@typescript-eslint/no-require-imports': 'off',
		},
	},
	{
		// CommonJS JS files (entry point, coverage audit test)
		files: ['**/*.js', '**/*.cjs'],
		languageOptions: {
			sourceType: 'commonjs',
		},
		rules: {
			'@typescript-eslint/no-require-imports': 'off',
		},
	},
);
