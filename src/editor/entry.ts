import './editor.css';
import { EditorSession } from './session';
import { UI_ORIGIN, EDITOR_ORIGIN, parseUiMessage, type EditorMessage } from './bridge';

const host = document.getElementById('arcana-editor');
if (!host) throw new Error('Missing editor host');

function notify(message: EditorMessage) {
  // Only editor status is returned. No paths, file operations or arbitrary IPC requests.
  if (window.parent !== window) window.parent.postMessage(message, UI_ORIGIN);
}
if (window.location.origin !== EDITOR_ORIGIN || window.parent === window) {
  host.textContent = 'エディタを正規のArcanaTeX画面から開いてください。';
} else {
  try {
    const session = new EditorSession(host, {
      position: (file, line, column,scrollTop,scrollLeft) => notify({ kind: 'position', file, line, column,scrollTop,scrollLeft }),
      dirty: (file, dirty) => notify({ kind: 'dirty', file, dirty }),
      worker: state => notify({ kind: 'worker', state }),
      notice: () => notify({ kind: 'save-unavailable' }),
      projectDirty:(projectId,fileId,dirty)=>notify({kind:'project-dirty',projectId,fileId,dirty}),
      projectDraft:(projectId,fileId,text,dirty,requestId)=>notify({kind:'project-draft',projectId,fileId,text,dirty,requestId}),
      projectDraftTooLarge:(projectId,fileId)=>notify({kind:'project-draft-too-large',projectId,fileId}),
      projectSave:projectId=>notify({kind:'project-save',projectId}),
      projectFlushed:(projectId,requestId,ok,dirtyFiles,checkedFiles)=>notify({kind:'project-flushed',projectId,requestId,ok,dirtyFiles,checkedFiles}),
    });
    const messageHandler = (event: MessageEvent<unknown>) => {
      if (event.source !== window.parent || event.origin !== UI_ORIGIN) return;
      const msg = parseUiMessage(event.data);
      if (msg?.kind === 'hello') notify({ kind: 'ready' });
      else if (msg?.kind === 'select') session.selectSample(msg);
      else if(msg?.kind==='begin-project')session.beginProject(msg.projectId);
      else if(msg?.kind==='load-project')session.loadProject(msg.projectId,msg.fileId,msg.text,msg.language,msg.page,msg.startLine,msg.editable,msg.recovered);
      else if(msg?.kind==='saved-project')session.savedProject(msg.projectId,msg.fileId,msg.text);
      else if(msg?.kind==='flush-project')session.flushProject(msg.projectId,msg.requestId,msg.lock);
      else if(msg?.kind==='unlock-project'){if(session.unlockProject(msg.projectId))notify({kind:'project-unlocked',projectId:msg.projectId,requestId:msg.requestId});}
      else if(msg?.kind==='release-project')session.releaseProject(msg.projectId,msg.fileId);
      else if(msg?.kind==='release-sample')session.releaseSample(msg.file);
      else if(msg?.kind==='select-project')session.selectProject(msg.projectId,msg.fileId,msg.view,msg.line,msg.column,msg.endLine,msg.endColumn);
      else if(msg?.kind==='sidebar-edit')notify({kind:'sidebar-edited',projectId:msg.projectId,requestId:msg.requestId,ok:session.sidebarEdit(msg.projectId,msg.fileId,msg.text,msg.expected)});
    };
    window.addEventListener('message', messageHandler);
    window.addEventListener('pagehide', () => {
      window.removeEventListener('message', messageHandler);
      session.dispose();
    }, { once: true });
    // The parent initiates the handshake after iframe load, so no unsolicited
    // ready message can race the parent's initial effects or reset sent models.
  } catch (error) {
    // Do not expose stack traces or local filesystem paths through the bridge.
    console.error('ArcanaTeX editor initialization failed', error);
    host.textContent = 'エディタの初期化に失敗しました。';
    notify({ kind: 'initialization-failed' });
  }
}
