import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

// Text from chat, titles and channel names comes from strangers. It is only ever inserted as
// text, never as HTML – these rules make that a lint error instead of a review question.
const noHtmlInjection = [
  {
    selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']",
    message: 'Insert text as text. HTML from outside is never rendered (see SECURITY.md).',
  },
  {
    selector: 'AssignmentExpression[left.property.name=/^(innerHTML|outerHTML)$/]',
    message: 'Use textContent or React. HTML from outside is never rendered (see SECURITY.md).',
  },
  {
    selector: "CallExpression[callee.property.name='insertAdjacentHTML']",
    message: 'Use DOM nodes or React. HTML from outside is never rendered (see SECURITY.md).',
  },
  {
    selector: "CallExpression[callee.object.name='document'][callee.property.name='write']",
    message: 'document.write is not allowed.',
  },
];

// Every request passes a session with Lurk's rules (src/main/network.ts). Node's own ways into the
// network pass none, and a second active webRequest listener silently replaces Lurk's.
const nodeNetwork = ['http', 'https', 'http2', 'net', 'tls'];
const aroundSessions = 'This would pass by the sessions. Use net.fetch or a session (see src/main/network.ts).';

export default defineConfig(
  { ignores: ['out/', 'release/', 'node_modules/', 'test-results/', 'playwright-report/', 'tour/out/'] },
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    rules: {
      'no-restricted-syntax': ['error', ...noHtmlInjection],
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/consistent-type-imports': 'error',
    },
  },
  {
    files: ['src/renderer/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    languageOptions: { globals: globals.browser },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
    },
  },
  {
    files: ['src/main/**', 'src/preload/**', 'tests/**', 'tour/**', 'scripts/**', '*.config.{js,ts}'],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['src/main/**'],
    ignores: ['src/main/network.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...noHtmlInjection,
        {
          selector: 'Identifier[name=/^(webRequest|fromPartition|fromPath|setUserAgent|userAgentFallback)$/]',
          message: 'Sessions, their listeners and the user agent are set in src/main/network.ts only.',
        },
        // no-restricted-imports sees only the imports at the top of a file.
        {
          selector: `ImportExpression > Literal[value=/^(node:)?(${nodeNetwork.join('|')})$/]`,
          message: aroundSessions,
        },
        { selector: "Identifier[name='getBuiltinModule']", message: aroundSessions },
      ],
      'no-restricted-globals': [
        'error',
        {
          globals: ['fetch', 'WebSocket', 'EventSource'].map((name) => ({ name, message: aroundSessions })),
          checkGlobalObject: true,
        },
      ],
      'no-restricted-imports': [
        'error',
        {
          paths: nodeNetwork
            .flatMap((name) => [name, `node:${name}`])
            .map((name) => ({ name, message: aroundSessions })),
        },
      ],
    },
  },
  {
    files: ['tour/**'],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...noHtmlInjection,
        {
          selector: 'Identifier[name=/^(onBeforeRequest|onBeforeSendHeaders|onHeadersReceived)$/]',
          message: "This would replace Lurk's own listener. Watch with onSendHeaders, onCompleted or onErrorOccurred.",
        },
      ],
    },
  },
);
