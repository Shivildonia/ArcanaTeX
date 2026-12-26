import { useState } from 'react';
import { Icon,IconButton } from '../ui/Icon';
import type { NavSection } from '../ui/types';
import type { ProjectEntry } from './api';
import type { LocalProjectState } from './useLocalProject';
import type {ProjectAnalysis} from './useProjectAnalysis';
import { SidebarPanels } from './SidebarPanels';
import type {BuildView} from '../../electron/buildTypes';

const titles:Record<NavSection,string>={files:'ファイルエクスプローラ',outline:'ドキュメント構成',images:'画像管理',references:'参考文献',search:'検索',history:'保存履歴',snippets:'スニペット',telemetry:'DOCUMENT TELEMETRY',settings:'UI設定'};
export function LocalExplorer({state,section,active,openFile,expand,collapse,line,shared,edit,disabled,managementDisabled,snapshot,build,onPdfJump}:{state:LocalProjectState;section:NavSection;active:string;openFile:(id:string,line?:number,column?:number,endLine?:number,endColumn?:number)=>void;expand:(id:string)=>void;collapse:()=>void;line:number;shared:ProjectAnalysis;edit:(text:string,expected?:string)=>void;disabled:boolean;managementDisabled:boolean;snapshot:()=>Promise<LocalProjectState|null>;build:BuildView|null;onPdfJump:(id:string,line:number,column?:number)=>void}){
  const [expanded,setExpanded]=useState<Set<string>>(()=>new Set([state.info.root.id]));
  const [filter,setFilter]=useState<string[]|null>(()=>{try{const a=JSON.parse(localStorage.getItem('arcanatex.v04.extensions')??'null');return Array.isArray(a)&&a.length<=256&&a.every(x=>typeof x==='string'&&x.length<=64)?a:null;}catch{return null;}});
  const ext=(name:string)=>/\.[^.]+$/.exec(name.toLowerCase())?.[0]??'(拡張子なし)';
  const extensions=[...new Set([...Object.values(state.entries),...shared.inventory].filter(e=>e.kind!=='directory').map(e=>ext(e.name)))].sort();
  const selectFilter=(list:string[]|null)=>{setFilter(list);try{localStorage.setItem('arcanatex.v04.extensions',JSON.stringify(list));}catch{}};
  const shown=(e:ProjectEntry)=>e.kind==='directory'||e.kind==='blocked'||filter===null||filter.includes(ext(e.name));
  function toggle(entry:ProjectEntry){const next=new Set(expanded);if(next.has(entry.id))next.delete(entry.id);else{next.add(entry.id);expand(entry.id);}setExpanded(next);}
  function row(entry:ProjectEntry,depth:number):React.ReactNode{
    const open=expanded.has(entry.id),directory=entry.kind==='directory',padding=8+Math.min(depth,32)*15;
    return directory?<div key={entry.id}>
      <button className={'folder-row'+(depth===0?' root-folder':'')} style={{paddingLeft:padding}} title={entry.relative||entry.name} aria-expanded={open} onClick={()=>toggle(entry)}><Icon name={open?'chevronDown':'chevronRight'} size={13}/><Icon name={open?'folderOpen':'folder'} size={19}/><span>{entry.name}</span></button>
      {open&&(state.children[entry.id]?(state.children[entry.id].length?state.children[entry.id].filter(shown).map(child=>row(child,depth+1)):<div className="tree-message" style={{paddingLeft:padding+20}}>空のフォルダ</div>):<div className="tree-message" style={{paddingLeft:padding+20}}>{state.folderStatus[entry.id]||'読み込み中…'}</div>)}
    </div>:<button key={entry.id} className={'file-row'+(active===entry.id?' chosen':'')+(entry.kind==='blocked'?' tree-blocked':'')} style={{paddingLeft:padding+12}} title={entry.kind==='blocked'?'リンク・オフライン・非対応名：アクセス拒否':entry.relative} disabled={entry.kind==='blocked'} onClick={()=>openFile(entry.id)}><Icon name={entry.kind==='blocked'?'lock':/\.(png|jpe?g|webp|gif|svg|bmp|eps)$/i.test(entry.name)?'image':'file'} size={18}/><span>{entry.name}</span></button>;
  }
  return <aside className="explorer panel" aria-label={titles[section]}>
    <div className="panel-heading"><h2>{titles[section]}</h2><IconButton icon="sidebar" label="サイドパネルを閉じる" onClick={collapse}/></div>
    {section==='files'?<><div className="explorer-tools"><span className="mini-label">{state.info.writable?'編集可能':'読み取り専用'}</span><div><IconButton icon="filePlus" label="ファイル作成（未実装）" disabled/><IconButton icon="folderPlus" label="フォルダ作成（未実装）" disabled/><IconButton icon="refresh" label="再取得はプロジェクトを開き直してください" disabled/><IconButton icon="list" label="全フォルダを折りたたむ" onClick={()=>setExpanded(new Set([state.info.root.id]))}/></div></div>
      <details className="extension-filter"><summary>拡張子 {filter===null?'すべて':filter.length+' 種類'}</summary><div className="sidebar-controls"><button onClick={()=>selectFilter(null)}>すべて</button><button onClick={()=>selectFilter(['.tex','.bib'])}>TeX/Bib</button><button onClick={()=>selectFilter(extensions.filter(x=>/^(?:\.png|\.jpe?g|\.webp|\.pdf|\.eps|\.svg|\.gif|\.bmp|\.tiff?)$/.test(x)))}>画像</button><button onClick={()=>selectFilter([])}>解除</button></div>{extensions.map(x=><label key={x}><input type="checkbox" checked={filter===null||filter.includes(x)} onChange={e=>selectFilter(e.target.checked?[...new Set([...(filter??extensions),x])]:(filter??extensions).filter(v=>v!==x))}/>{x}</label>)}</details>
      <div className="tree-scroll">{row(state.info.root,0)}</div>
      <div className="drop-placeholder"><Icon name="lock" size={23}/><div>{state.info.writable?'ローカルプロジェクト':'読み取り専用'}<small>ファイル追加は未実装</small></div></div></>:!['outline','images','references','search'].includes(section)&&<div className="explorer-content"><div className="empty-side"><Icon name="lock" size={34}/><strong>{titles[section]}は未接続</strong><span>この機能は後続フェーズで実装します。</span></div></div>}
    <SidebarPanels state={state} section={section} active={active} line={line} shared={shared} open={openFile} onPdfJump={onPdfJump} edit={edit} disabled={disabled} managementDisabled={managementDisabled} snapshot={snapshot}/>
  </aside>;
}
