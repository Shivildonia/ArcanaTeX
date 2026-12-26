import { BrowserWindow, dialog, ipcMain } from 'electron';
import { randomUUID } from 'node:crypto';
import { UI_URL } from './localProtocol';

// The watchdog only revokes permission. A live UI showing a choice renews
// this lease, so a human can think for as long as needed.
export const CLOSE_REQUEST_MS=15000;
type Phase='checking'|'choice'|'processing'|'approved'|'committing'|'unloading';
type Request={id:string;processId:number;routingId:number;phase:Phase;timer?:ReturnType<typeof setTimeout>};
export function registerWindowClose(window:BrowserWindow){
  const wc=window.webContents;
  let pending:Request|null=null,crashPrompt=false,crashPermit=false;
  function clearGate(){if(pending?.timer!==undefined)clearTimeout(pending.timer);pending=null;}
  function notifyAbort(id:string){if(!wc.isDestroyed()&&!wc.isCrashed())try{wc.send('window:close-request',id,true);}catch{/* Still denied. */}}
  function revoke(){const id=pending?.id;clearGate();if(id)notifyAbort(id);}
  function arm(r:Request){
    if(r.timer!==undefined)clearTimeout(r.timer);
    r.timer=setTimeout(()=>{if(pending===r){console.warn('[ArcanaTeX close] request expired:',r.phase);revoke();}},CLOSE_REQUEST_MS);
  }
  function validFrame(r:Request){return !wc.isDestroyed()&&!wc.isCrashed()&&!wc.isLoadingMainFrame()&&wc.mainFrame.url===UI_URL&&wc.mainFrame.processId===r.processId&&wc.mainFrame.routingId===r.routingId;}
  window.on('close',event=>{
    if(crashPermit&&wc.isCrashed()){crashPermit=false;return;}
    // WM_CLOSE may arrive after BrowserWindow.close() returns; only this
    // approved ticket can be consumed, and only once.
    if(pending?.phase==='committing'&&validFrame(pending)){pending.phase='unloading';arm(pending);return;}
    event.preventDefault();
    if(pending||crashPrompt)return;
    if(wc.isCrashed()){
      crashPrompt=true;
      void dialog.showMessageBox(window,{type:'warning',title:'ArcanaTeX',message:'エディタプロセスが停止しました。終了しますか？',detail:'保存済みの原本と既存の復旧記録を保持します。直前の未記録入力は復旧できない場合があります。',buttons:['キャンセル','終了'],defaultId:0,cancelId:0,noLink:true}).then(r=>{
        if(r.response===1&&!window.isDestroyed()&&wc.isCrashed()){crashPermit=true;window.close();const timer=setTimeout(()=>{crashPermit=false;},CLOSE_REQUEST_MS);timer.unref();}
      }).catch(()=>{crashPermit=false;}).finally(()=>{crashPrompt=false;});
      return;
    }
    if(wc.isLoadingMainFrame()||wc.mainFrame.url!==UI_URL){console.warn('[ArcanaTeX close] UI not ready');return;}
    const r:Request={id:randomUUID(),processId:wc.mainFrame.processId,routingId:wc.mainFrame.routingId,phase:'checking'};
    pending=r;arm(r);try{wc.send('window:close-request',r.id,false);}catch{revoke();}
  });
  wc.on('render-process-gone',()=>{clearGate();crashPermit=false;});
  wc.on('did-start-navigation',details=>{if(details.isMainFrame&&!details.isSameDocument){revoke();crashPermit=false;}});
  ipcMain.handle('window:close-reply',(event,...args:unknown[])=>{
    const r=pending,sender=event.senderFrame;
    if(!r||window.isDestroyed()||event.sender!==wc||!sender||sender.parent!==null||sender.url!==UI_URL||!validFrame(r)||sender.processId!==r.processId||sender.routingId!==r.routingId||args.length!==2||args[0]!==r.id)return false;
    const reply=args[1];
    if(r.phase==='approved'||r.phase==='committing'||r.phase==='unloading')return false;
    if(reply===false){clearGate();return true;}
    if(reply==='choice'&&(r.phase==='checking'||r.phase==='choice')){r.phase='choice';arm(r);return true;}
    if(reply==='processing'&&r.phase==='choice'){r.phase='processing';arm(r);return true;}
    if(reply!==true||(r.phase!=='checking'&&r.phase!=='processing'))return false;
    r.phase='approved';arm(r);
    setImmediate(()=>{
      if(window.isDestroyed()||pending!==r||r.phase!=='approved')return;
      if(!validFrame(r)){revoke();return;}
      r.phase='committing';arm(r);try{window.close();}catch{revoke();}
    });
    return true;
  });
  wc.on('will-prevent-unload',()=>{crashPermit=false;revoke();});
  window.once('closed',()=>{clearGate();ipcMain.removeHandler('window:close-reply');});
}
