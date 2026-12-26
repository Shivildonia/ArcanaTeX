// Import only the editor API and explicitly selected local contributions.
import * as monaco from 'monaco-editor/editor/editor.api.js';
import 'monaco-editor/editor/browser/coreCommands.js';
import 'monaco-editor/editor/contrib/bracketMatching/browser/bracketMatching.js';
import 'monaco-editor/editor/contrib/clipboard/browser/clipboard.js';
import 'monaco-editor/editor/contrib/comment/browser/comment.js';
import 'monaco-editor/editor/contrib/contextmenu/browser/contextmenu.js';
import 'monaco-editor/editor/contrib/cursorUndo/browser/cursorUndo.js';
import 'monaco-editor/editor/contrib/find/browser/findController.js';
import 'monaco-editor/editor/contrib/folding/browser/folding.js';
import 'monaco-editor/editor/contrib/indentation/browser/indentation.js';
import 'monaco-editor/editor/contrib/tokenization/browser/tokenization.js';
import 'monaco-editor/editor/contrib/wordOperations/browser/wordOperations.js';
import 'monaco-editor/editor/contrib/multicursor/browser/multicursor.js';
import 'monaco-editor/editor/contrib/unicodeHighlighter/browser/unicodeHighlighter.js';
import '@arcana-codicons.css';
import LocalEditorWorker from 'monaco-editor/editor/editor.worker.js?worker';
import { LATEX_LANGUAGE, BIBTEX_LANGUAGE, latexConfiguration, latexTokenizer, bibtexTokenizer } from './latexLanguage';
import { ARCANA_THEME, arcanaTheme } from './theme';

export type WorkerState = 'waiting' | 'starting' | 'ready' | 'failed';
let workerState: WorkerState = 'waiting';
const workerListeners = new Set<(state: WorkerState) => void>();
function publishWorkerState(state: WorkerState) {
  if (workerState === 'failed' && state !== 'failed') return;
  if (workerState === 'ready' && state === 'starting') return;
  workerState = state;
  for (const listener of workerListeners) listener(state);
}
export function observeWorker(listener: (state: WorkerState) => void) {
  workerListeners.add(listener);
  listener(workerState);
  return () => { workerListeners.delete(listener); };
}
function createLocalWorker() {
  publishWorkerState('starting');
  try {
    const worker = new LocalEditorWorker();
    worker.addEventListener('error', () => publishWorkerState('failed'));
    worker.addEventListener('messageerror', () => publishWorkerState('failed'));
    return worker;
  } catch (error) {
    publishWorkerState('failed');
    throw error;
  }
}
globalThis.MonacoEnvironment = {
  globalAPI: false,
  getWorker(_workerId, label) {
    if (label !== 'editorWorkerService' && label !== 'editorWorker' && label !== 'default') {
      publishWorkerState('failed');
      throw new Error('Unexpected Monaco worker label: ' + label);
    }
    return createLocalWorker();
  },
};
let configured = false;
export function configureMonaco() {
  if (configured) return;
  configured = true;
  monaco.languages.register({ id: LATEX_LANGUAGE, extensions: ['.tex', '.sty', '.cls'], aliases: ['LaTeX'] });
  monaco.languages.setLanguageConfiguration(LATEX_LANGUAGE, latexConfiguration);
  monaco.languages.setMonarchTokensProvider(LATEX_LANGUAGE, latexTokenizer);
  monaco.languages.register({ id: BIBTEX_LANGUAGE, extensions: ['.bib'], aliases: ['BibTeX'] });
  monaco.languages.setMonarchTokensProvider(BIBTEX_LANGUAGE, bibtexTokenizer);
  monaco.languages.setLanguageConfiguration(BIBTEX_LANGUAGE, {
    comments: { lineComment: '%' }, brackets: [['{','}'],['(',')']],
    autoClosingPairs: [{ open: '{', close: '}' }, { open: '(', close: ')' }],
  });
  monaco.editor.defineTheme(ARCANA_THEME, arcanaTheme);
}
export function startEditorWorkerCheck() {
  // Check the real bundled Monaco worker and synchronize a bundled dummy model.
  // A local Worker response is mandatory; no main-thread fallback counts as success.
  // Never duplicate a project's potentially large document just to check
  // startup. The editor's own worker service still handles normal features.
  const model = monaco.editor.createModel('ArcanaTeX local worker check', 'plaintext');
  let worker: Worker;
  try { worker = createLocalWorker(); } catch (error) { model.dispose(); throw error; }
  let finished = false;
  let timeout: number | undefined;
  const response = new Promise<void>((resolve, reject) => {
    worker.addEventListener('message', () => resolve(), { once: true });
    worker.addEventListener('error', () => reject(new Error('Worker error')), { once: true });
    worker.addEventListener('messageerror', () => reject(new Error('Worker message error')), { once: true });
  });
  let client: ReturnType<typeof monaco.editor.createWebWorker>;
  try { client = monaco.editor.createWebWorker({ worker }); } catch (error) { worker.terminate(); model.dispose(); throw error; }
  const finish = (ok: boolean) => {
    if (finished) return;
    finished = true;
    if (timeout !== undefined) window.clearTimeout(timeout);
    publishWorkerState(ok ? 'ready' : 'failed');
    client.dispose();
    model.dispose();
  };
  timeout = window.setTimeout(() => finish(false), 10000);
  void Promise.all([response, client.withSyncedResources([model.uri])]).then(() => finish(true), () => finish(false));
  return () => {
    if (!finished) {
      finished = true;
      if (timeout !== undefined) window.clearTimeout(timeout);
      client.dispose();
      model.dispose();
    }
  };
}
export { monaco };
