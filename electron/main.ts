import { app, BrowserWindow, screen, session, protocol, dialog } from 'electron';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import { SCHEME, UI_URL, EDITOR_URL, PDF_URL, createLocalHandler, parseLocalRoute } from './localProtocol';
import { registerProjectIpc } from './projectIpc';
import { registerWindowClose } from './windowClose';
import { loadWindowGeometry,trackWindowGeometry } from './windowGeometry';

// Standard, local-only URLs permit separate origins and same-origin module workers.
// Never bypass CSP; no service workers, extension privileges or cross-origin CORS.
protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: {
  standard: true, secure: true, supportFetchAPI: true, bypassCSP: false,
  allowServiceWorkers: false, corsEnabled: false, allowExtensions: false,
} }]);

let geometryFlush:(()=>Promise<void>)|undefined;
async function createWindow(): Promise<void> {
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;
  const storageRoot=path.resolve(__dirname,'..','..');
  const geometry=await loadWindowGeometry(storageRoot,[screen.getPrimaryDisplay().workArea,...screen.getAllDisplays().map(d=>d.workArea)]);
  const window = new BrowserWindow({
    width: Math.min(1670, Math.max(900, width - 40)),
    height: Math.min(940, Math.max(620, height - 40)),
    ...geometry?.bounds,
    minWidth: 900,
    minHeight: 620,
    title: 'ArcanaTeX',
    icon: path.join(__dirname, '..', 'assets', 'icon.ico'),
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#090610', symbolColor: '#E8E3F0', height: 56 },
    backgroundColor: '#07060B',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
    },
  });
  // All renderer-created windows are denied; the trusted Main owns detached PDF views.
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.on('will-frame-navigate', (event) => {
    if (event.isMainFrame || ![EDITOR_URL,PDF_URL].includes(event.url)) event.preventDefault();
  });
  window.webContents.on('will-attach-webview', (event) => event.preventDefault());
  registerProjectIpc(window);
  registerWindowClose(window);
  geometryFlush=trackWindowGeometry(window,storageRoot);
  if(geometry?.maximized)window.maximize();
  void window.loadURL(UI_URL);
  // Query the token inherited by the fixed local native helper. This never
  // grants elevation, changes Windows policy, or accesses a project.
  try{
    const result=await promisify(execFile)(path.join(__dirname,'native','ProjectReader.exe'),['--elevation-status'],{windowsHide:true,timeout:5000,maxBuffer:1024});
    if(result.stdout.trim()==='ELEVATED'&&!window.isDestroyed())void dialog.showMessageBox(window,{type:'warning',title:'ArcanaTeX',message:'管理者権限で起動されています。',detail:'通常権限での起動を推奨します。権限の違いで保存時にエラーが発生することがあります。',buttons:['OK']}).catch(()=>{});
  }catch{console.warn('Windows elevation status unavailable');}
}

void app.whenReady().then(async () => {
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  const handler = await createLocalHandler(path.join(__dirname, '..', 'dist'));
  session.defaultSession.protocol.handle(SCHEME, handler);
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    // Deny everything except the exact local compiled resource routes.
    callback({ cancel: !parseLocalRoute(details.url) || !['GET','HEAD'].includes(details.method) });
  });
  await createWindow();
}).catch(error => { console.error('ArcanaTeX local startup failed', error); app.quit(); });
app.on('window-all-closed', () => {void (geometryFlush?.()??Promise.resolve()).finally(()=>app.quit());});
