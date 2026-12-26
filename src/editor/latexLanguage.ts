import type { languages } from 'monaco-editor/editor/editor.api.js';

export const LATEX_LANGUAGE = 'arcanatex-latex';
export const BIBTEX_LANGUAGE = 'arcanatex-bibtex';

export const latexConfiguration: languages.LanguageConfiguration = {
  comments: { lineComment: '%' },
  brackets: [['{', '}'], ['[', ']'], ['(', ')']],
  autoClosingPairs: [
    { open: '{', close: '}' },
    { open: '[', close: ']' },
    { open: '(', close: ')' },
  ],
  surroundingPairs: [
    { open: '{', close: '}' },
    { open: '[', close: ']' },
    { open: '(', close: ')' },
  ],
  indentationRules: {
    increaseIndentPattern: /^\s*\\begin\{[^}]+\}(?!.*\\end\{).*/,
    decreaseIndentPattern: /^\s*\\end\{[^}]+\}/,
  },
  wordPattern: /[^\s\\{}[\](),;=]+/u,
};

export const latexTokenizer: languages.IMonarchLanguage = {
  defaultToken: '',
  tokenPostfix: '.latex',
  tokenizer: {
    root: [
      [/\\begin\{verbatim\}/, 'keyword', '@verbatim'],
      [/\\begin\{verbatim\*\}/, 'keyword', '@verbatimStar'],
      [/\\\[/, 'delimiter.math', '@mathBracket'],
      [/\\\(/, 'delimiter.math', '@mathParen'],
      [/\\(?:begin|end|chapter|section|subsection|subsubsection|paragraph|subparagraph)\*?(?![A-Za-z@])/, 'keyword'],
      [/\\[A-Za-z@]+\*?/, 'command'],
      [/\\./, 'command'],
      [/%.*$/, 'comment'],
      [/\$\$/, 'delimiter.math', '@mathDisplay'],
      [/\$/, 'delimiter.math', '@mathInline'],
      [/[{}[\]()]/, 'delimiter.bracket'],
      [/\b\d+(?:\.\d+)?\b/, 'number'],
    ],
    mathInline: [
      [/\\[A-Za-z@]+\*?|\\./, 'command.math'],
      [/%.*$/, 'comment'],
      [/\$/, 'delimiter.math', '@pop'],
      [/[{}[\]()]/, 'delimiter.bracket'],
      [/[^\\%{}[\]()$]+/, 'math'],
      [/./, 'math'],
    ],
    mathDisplay: [
      [/\\[A-Za-z@]+\*?|\\./, 'command.math'],
      [/%.*$/, 'comment'],
      [/\$\$/, 'delimiter.math', '@pop'],
      [/[{}[\]()]/, 'delimiter.bracket'],
      [/[^\\%{}[\]()$]+/, 'math'],
      [/./, 'math'],
    ],
    mathParen: [
      [/\\\)/, 'delimiter.math', '@pop'],
      [/\\[A-Za-z@]+\*?|\\./, 'command.math'],
      [/%.*$/, 'comment'],
      [/[{}[\]()]/, 'delimiter.bracket'],
      [/[^\\%{}[\]()]+/, 'math'],
      [/./, 'math'],
    ],
    mathBracket: [
      [/\\\]/, 'delimiter.math', '@pop'],
      [/\\[A-Za-z@]+\*?|\\./, 'command.math'],
      [/%.*$/, 'comment'],
      [/[{}[\]()]/, 'delimiter.bracket'],
      [/[^\\%{}[\]()]+/, 'math'],
      [/./, 'math'],
    ],
    verbatim: [
      [/\\end\{verbatim\}/, 'keyword', '@pop'],
      [/./, 'string'],
    ],
    verbatimStar: [
      [/\\end\{verbatim\*\}/, 'keyword', '@pop'],
      [/./, 'string'],
    ],
  },
};

export const bibtexTokenizer: languages.IMonarchLanguage = {
  defaultToken: '',
  tokenPostfix: '.bibtex',
  tokenizer: {
    root: [
      [/\\./, 'command'],
      [/%.*$/, 'comment'],
      [/@[A-Za-z]+/, 'keyword'],
      [/[A-Za-z][A-Za-z0-9_-]*(?=\s*=)/, 'attribute.name'],
      [/[{}()[\]]/, 'delimiter.bracket'],
      [/=/, 'delimiter'],
      [/"(?:\\.|[^"\\])*"/, 'string'],
      [/\b\d+\b/, 'number'],
    ],
  },
};
