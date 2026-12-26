import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { ProjectAPI } from './projectTypes';

// Sandboxed preload: no fs, no child_process, no arbitrary channel or event forwarding.
if (process.isMainFrame) {
  const api:ProjectAPI = {
    imagePick:(pid,id)=>ipcRenderer.invoke('project:image-pick',pid,id),
    imageDrop:(pid,id,files)=>{
      // webUtils grants paths only for OS-backed File objects. Never expose
      // paths or a generic path-taking API to renderer JavaScript.
      try{if(!Array.isArray(files)||files.length<1||files.length>32)return Promise.resolve({status:'error',code:'INVALID_REQUEST'});const paths=files.map(file=>webUtils.getPathForFile(file));if(paths.some(p=>!p))return Promise.resolve({status:'error',code:'INVALID_REQUEST'});return ipcRenderer.invoke('project:image-drop',pid,id,paths);}catch{return Promise.resolve({status:'error',code:'INVALID_REQUEST'});}
    },
    imageDelete:(pid,id)=>ipcRenderer.invoke('project:image-delete',pid,id),
    imageRename:(pid,id,name)=>ipcRenderer.invoke('project:image-rename',pid,id,name),
    imageTrash:pid=>ipcRenderer.invoke('project:image-trash',pid),
    imageRestore:(pid,id)=>ipcRenderer.invoke('project:image-restore',pid,id),
    sidebarText:(pid,id)=>ipcRenderer.invoke('project:sidebar-text',pid,id),
    sidebarImage:(pid,id)=>ipcRenderer.invoke('project:sidebar-image',pid,id),
    sidebarCompute:(pid,id,job)=>ipcRenderer.invoke('project:sidebar-compute',pid,id,job),
    sidebarCancel:id=>ipcRenderer.invoke('project:sidebar-cancel',id),
    selectProject:()=>ipcRenderer.invoke('project:select'),
    listDirectory:(projectId,entryId)=>ipcRenderer.invoke('project:list',projectId,entryId),
    readTextFile:(projectId,entryId)=>ipcRenderer.invoke('project:read',projectId,entryId),
    readPage:(projectId,entryId,index)=>ipcRenderer.invoke('project:page',projectId,entryId,index),
    checkText:(projectId,entryId)=>ipcRenderer.invoke('project:check-text',projectId,entryId),
    releaseFile:(projectId,entryId)=>ipcRenderer.invoke('project:release',projectId,entryId),
    closeProject:projectId=>ipcRenderer.invoke('project:close',projectId),
    saveText:(projectId,entryId,expected,text)=>ipcRenderer.invoke('project:save',projectId,entryId,expected,text),
    recordRecovery:(projectId,entryId,expected,text)=>ipcRenderer.invoke('project:recovery-write',projectId,entryId,expected,text),
    readRecovery:(projectId,entryId)=>ipcRenderer.invoke('project:recovery-read',projectId,entryId),
    clearRecovery:(projectId,entryId,expected)=>ipcRenderer.invoke('project:recovery-clear',projectId,entryId,expected),
    listHistory:(projectId,entryId)=>ipcRenderer.invoke('project:history',projectId,entryId),
    readHistory:(projectId,entryId,version)=>ipcRenderer.invoke('project:history-read',projectId,entryId,version),
  };
  contextBridge.exposeInMainWorld('arcanaProject',Object.freeze(api));
  const build:import('./buildTypes').BuildAPI={start:(id,request)=>ipcRenderer.invoke('build:start',id,request),status:id=>ipcRenderer.invoke('build:status',id),cancel:id=>ipcRenderer.invoke('build:cancel',id),pdf:(id,result)=>ipcRenderer.invoke('build:pdf',id,result),validate:(id,result,pages,valid)=>ipcRenderer.invoke('build:validate',id,result,pages,valid),exportPdf:(id,result)=>ipcRenderer.invoke('build:export-pdf',id,result)};
  const navigation:import('./buildTypes').PdfNavigationAPI={open:(pid,id)=>ipcRenderer.invoke('pdf-navigation:open',pid,id),inverse:(pid,id,page,x,y)=>ipcRenderer.invoke('pdf-navigation:inverse',pid,id,page,x,y),forward:(pid,id,file,line)=>ipcRenderer.invoke('pdf-navigation:forward',pid,id,file,line),onSource:callback=>{const listener=(_e:unknown,pid:string,id:string,s:import('./buildTypes').PdfSource)=>callback(pid,id,s);ipcRenderer.on('pdf-navigation:source',listener);return()=>{ipcRenderer.removeListener('pdf-navigation:source',listener);};},onJump:()=>()=>{}};
  contextBridge.exposeInMainWorld('arcanaPdfNavigation',Object.freeze(navigation));
  const session:import('./sessionTypes').SessionAPI={restore:()=>ipcRenderer.invoke('session:restore'),save:(id,value)=>ipcRenderer.invoke('session:save',id,value),clear:()=>ipcRenderer.invoke('session:clear')};
  contextBridge.exposeInMainWorld('arcanaBuild',Object.freeze(build));contextBridge.exposeInMainWorld('arcanaSession',Object.freeze(session));
  const tex:import('./texTypes').TexSettingsAPI={status:()=>ipcRenderer.invoke('tex:status'),choose:()=>ipcRenderer.invoke('tex:choose')};
  contextBridge.exposeInMainWorld('arcanaTexSettings',Object.freeze(tex));
  let pendingClose:string|null=null;
  let closeListener:((id:string,aborted:boolean)=>void)|null=null;
  ipcRenderer.on('window:close-request',(_event,id:unknown,aborted:unknown)=>{
    if(typeof id!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id)||typeof aborted!=='boolean')return;
    if(aborted){if(pendingClose===id)pendingClose=null;closeListener?.(id,true);return;}
    pendingClose=id;closeListener?.(id,false);
  });
  contextBridge.exposeInMainWorld('arcanaExit',Object.freeze({
    onRequest:(callback:(id:string,aborted:boolean)=>void)=>{
      closeListener=callback;if(pendingClose)callback(pendingClose,false);
      return ()=>{if(closeListener===callback)closeListener=null;};
    },
    reply:(id:string,allow:boolean|'choice'|'processing')=>{if(typeof allow==='boolean'&&pendingClose===id)pendingClose=null;return ipcRenderer.invoke('window:close-reply',id,allow);},
  }));
}
