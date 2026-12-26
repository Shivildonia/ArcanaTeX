import {useEffect,useMemo,useRef,useState} from 'react';
import type {LocalProjectState} from './useLocalProject';
import {projectError,type ProjectEntry,type ProjectResult} from './api';
import type {ImageTrashEntry,ImageImportResult} from '../../electron/projectTypes';
import type {SidebarLocation,SearchResult,SearchOptions,SearchHit} from '../../electron/sidebarTypes';
import {deriveSources,type ProjectAnalysis} from './useProjectAnalysis';
import type {NavSection} from '../ui/types';
type Props={state:LocalProjectState;section:NavSection;active:string;line:number;shared:ProjectAnalysis;open:(id:string,line?:number,column?:number,endLine?:number,endColumn?:number)=>void;edit:(text:string,expected?:string)=>void;disabled:boolean;managementDisabled:boolean;snapshot:()=>Promise<LocalProjectState|null>;onPdfJump:(id:string,line:number,column?:number)=>void};
const IMAGE=/\.(png|jpe?g|webp|pdf|eps|svg|gif|bmp|tiff?)$/i;
const RASTER=/\.(png|jpe?g|webp)$/i;
const TAB=(s:NavSection)=>['outline','images','references','search'].includes(s);
function offset(s:string,line:number,column:number){let start=0;for(let n=1;n<line;n++){const i=s.indexOf('\n',start);if(i<0)return -1;start=i+1;}return start+column-1;}
let thumbnailQueue=Promise.resolve();
function Raster({pid,entry,large=false}:{pid:string;entry:ProjectEntry;large?:boolean}){
  const ref=useRef<HTMLCanvasElement>(null),[note,setNote]=useState('読み込み待ち');
  useEffect(()=>{let cancelled=false,visible=false,serial=0;const el=ref.current;if(!el)return;
    const observer=new IntersectionObserver(items=>{const shown=items.some(i=>i.isIntersecting);if(shown===visible)return;visible=shown;const ticket=++serial;
      if(!shown){el.width=large?180:64;el.height=large?100:48;setNote('読み込み待ち');return;}
      const valid=()=>!cancelled&&visible&&ticket===serial;
      thumbnailQueue=thumbnailQueue.then(async()=>{if(!valid())return;setNote('読み込み中…');
        try{let r=await window.arcanaProject?.sidebarImage(pid,entry.id);if(r?.status==='error'&&r.code==='BUSY'){await new Promise(resolve=>setTimeout(resolve,100));if(!valid())return;r=await window.arcanaProject?.sidebarImage(pid,entry.id);}
          if(!valid())return;if(r?.status!=='ok'){setNote('プレビュー不可');return;}
          const {bytes,mime,width,height}=r.value;const max=large?460:80,scale=Math.min(1,max/Math.max(width,height));
          const bitmap=await createImageBitmap(new Blob([new Uint8Array(bytes).buffer],{type:mime}),{resizeWidth:Math.max(1,Math.round(width*scale)),resizeHeight:Math.max(1,Math.round(height*scale))});
          try{if(!valid())return;el.width=bitmap.width;el.height=bitmap.height;el.getContext('2d')?.drawImage(bitmap,0,0);setNote(width+' × '+height+' px');}finally{bitmap.close();}
        }catch{if(valid())setNote('プレビュー不可');}
      }).catch(()=>{});
    });observer.observe(el);return()=>{cancelled=true;observer.disconnect();el.width=el.height=1;};},[pid,entry.id,large]);
  return <div className="sidebar-raster"><canvas ref={ref} width={large?180:64} height={large?100:48} aria-label={entry.name}/><small>{note}</small></div>;
}
function CopyKey({value}:{value:string}){const ref=useRef<HTMLInputElement>(null),[note,setNote]=useState('');return <><input ref={ref} aria-label="引用キー（選択してコピー）" readOnly value={value} onFocus={e=>e.currentTarget.select()}/><button onClick={()=>{ref.current?.focus();ref.current?.select();try{setNote(document.execCommand('copy')?'コピーしました':'選択済み：Ctrl+C');}catch{setNote('選択済み：Ctrl+C');}}}>引用キーをコピー</button>{note&&<small role="status">{note}</small>}</>;}
export function SidebarPanels({state,section,active,line,shared,open,edit,disabled,managementDisabled,snapshot,onPdfJump}:Props){
  const {files,sources,inventory,progress,status,analysis,analysisNote,root,setRoot}=shared;
  const [localStatus,setStatus]=useState('');
  const [filter,setFilter]=useState(''),[collapsed,setCollapsed]=useState<Set<string>>(new Set());
  const [selectedImage,setSelectedImage]=useState(''),[selectedRefs,setSelectedRefs]=useState<Set<string>>(new Set());
  const [query,setQuery]=useState(''),[regex,setRegex]=useState(false),[matchCase,setMatchCase]=useState(false),[whole,setWhole]=useState(false),[ext,setExt]=useState(''),[scope,setScope]=useState(false),[replacement,setReplacement]=useState(''),[showReplace,setShowReplace]=useState(false);
  const [searchResult,setSearchResult]=useState<SearchResult|null>(null),[searchNote,setSearchNote]=useState(''),[searching,setSearching]=useState(false),[confirm,setConfirm]=useState<{expected:string;next:string;count:number;file:string}|null>(null);
  const [listLimit,setListLimit]=useState(100);
  const [imageFolder,setImageFolder]=useState(state.info.root.id),[imageBusy,setImageBusy]=useState(false);
  const imageBusyRef=useRef(false),[imageMenu,setImageMenu]=useState(''),[rename,setRename]=useState<{id:string;value:string}|null>(null);
  const [trash,setTrash]=useState<ImageTrashEntry[]|null>(null),[imageFailures,setImageFailures]=useState<ImageImportResult[]>([]);
  const imageAllowed=!!state.info.writable&&!managementDisabled&&!imageBusy&&!progress;
  const folders=useMemo(()=>{const out:ProjectEntry[]=[state.info.root],visited=new Set([state.info.root.id]);for(let i=0;i<out.length&&out.length<10000;i++)for(const e of state.children[out[i].id]??[])if(e.kind==='directory'&&!visited.has(e.id)&&!/^(?:\.git|\.svn|\.hg|node_modules|arcanatex-result)$/i.test(e.name)){visited.add(e.id);out.push(e);}return out;},[state.children,state.info.root]);
  const folderId=folders.some(e=>e.id===imageFolder)?imageFolder:state.info.root.id;
  async function imageTask<T>(fn:()=>Promise<ProjectResult<T>>,success:(value:T)=>void,refresh=false){
    if(!imageAllowed||imageBusyRef.current||!window.arcanaProject)return;
    imageBusyRef.current=true;setImageBusy(true);setStatus('画像操作中…');setImageFailures([]);
    try{const r=await fn();if(r.status==='ok')success(r.value);else setStatus(r.status==='cancelled'?'キャンセルしました。':projectError(r.code));}
    catch{setStatus('画像操作に失敗しました。再取得で状態を確認してください。');}
    finally{imageBusyRef.current=false;setImageBusy(false);if(refresh)shared.refresh();}
  }
  const importResult=(rows:ImageImportResult[])=>{const ok=rows.filter(x=>x.ok).length;setStatus(ok+' 件追加'+(rows.length>ok?' / '+(rows.length-ok)+' 件失敗':''));setImageFailures(rows.filter(x=>!x.ok));};
  function showTrash(){void imageTask(()=>window.arcanaProject!.imageTrash(pid),rows=>{setTrash(rows);setStatus(rows.length+' 件の復元候補');});}
  function removeImage(e:ProjectEntry){void imageTask(()=>window.arcanaProject!.imageDelete(pid,e.id),()=>{setSelectedImage('');setImageMenu('');setTrash(null);setStatus('削除しました。復元できます。');},true);}
  function renameImage(e:ProjectEntry){if(rename?.id!==e.id)return;void imageTask(()=>window.arcanaProject!.imageRename(pid,e.id,rename.value),()=>{setRename(null);setSelectedImage('');setImageMenu('');setStatus('名前を変更しました。本文の参照は変更していません。');},true);}
  const searchToken=useRef(0),searchOwner=useRef<ReturnType<ProjectAnalysis['beginSearch']>|null>(null);
  const pid=state.info.id,enabled=TAB(section);
  const sourceMap=useMemo(()=>new Map(sources.map(s=>[s.id,s])),[sources]);
  useEffect(()=>{setFilter('');setListLimit(100);},[section]);
  useEffect(()=>()=>{searchToken.current++;shared.endSearch(searchOwner.current);},[pid]);
  const jump=(hit:SidebarLocation,highlight=false)=>{if(section==='outline'||section==='images')onPdfJump(hit.id,hit.line,hit.column);else open(hit.id,hit.line,hit.column,highlight?hit.endLine:undefined,highlight?hit.endColumn:undefined);};
  const name=(id:string)=>state.entries[id]?.relative??id;
  // A changed query/options must never accept an earlier result or replacement plan.
  // Invalidate synchronously before React renders the new condition; cancel only
  // this search's local worker, not a background inventory operation.
  function invalidateSearch(note=''){
    searchToken.current++;shared.endSearch(searchOwner.current);searchOwner.current=null;
    setSearching(false);setSearchResult(null);setConfirm(null);setSearchNote(note);
  }
  async function runSearch(replace=false,activeOnly=scope){
    if(activeOnly&&!active){setSearchNote('ファイルを開いてください。');return;}
    const token=++searchToken.current,owner=shared.beginSearch();searchOwner.current=owner;setSearching(true);setSearchNote('検索中…');setSearchResult(null);setConfirm(null);
    const options:SearchOptions={query,regex,caseSensitive:matchCase,wholeWord:whole,extension:ext,...(activeOnly?{active}:{}),...(replace?{replacement}:{})};
    try{const fresh=await snapshot();if(token!==searchToken.current)return;if(!fresh||fresh.info.id!==pid){setSearchNote('エディタの内容を確認できません。IME確定後に再試行してください。');return;}const r=await shared.search({kind:'search',files:deriveSources(files,fresh).sources,options},owner);if(token!==searchToken.current)return;
      if(!r||!r.ok){setSearchNote(r&&!r.ok?r.error:'検索を中止しました。');setSearchResult(null);return;}
      const value=r.value as SearchResult;setSearchResult(value);setSearchNote(value.hits.length+' 件'+(value.truncated?'（結果上限・一部未表示）':'')+(state.dirty[active]?'・未保存内容を含む':''));
      if(replace&&activeOnly&&!value.truncated&&value.hits.length&&value.expected!==undefined&&value.replacementText!==undefined&&state.documents[active]?.editable&&!disabled)setConfirm({file:active,expected:value.expected,next:value.replacementText,count:value.hits.length});
    }catch{if(token===searchToken.current)setSearchNote('検索失敗');}finally{shared.endSearch(owner);if(token===searchToken.current){searchOwner.current=null;setSearching(false);}}
  }
  function one(hit:SearchHit){
    const f=sourceMap.get(hit.id);if(!f||hit.id!==active||!state.documents[active]?.editable||disabled||hit.replacement===undefined)return;
    const start=offset(f.text,hit.line,hit.column),end=offset(f.text,hit.endLine,hit.endColumn);
    if(start<0||end<start||f.text.slice(start,end)!==hit.matched){setSearchNote('変更された可能性があります。再検索してください。');return;}
    setConfirm({file:active,expected:f.text,next:f.text.slice(0,start)+hit.replacement+f.text.slice(end),count:1});
  }
  const filtered=(s:string)=>s.toLowerCase().includes(filter.toLowerCase());
  const headings=analysis?.headings??[];const nearest=headings.filter(h=>h.id===active&&h.line<=line).at(-1);
  const images=inventory.filter(e=>e.kind==='binary'&&IMAGE.test(e.name)&&filtered(e.relative));
  const picture=inventory.find(e=>e.id===selectedImage);
  const imageHits=(e:ProjectEntry)=>analysis?.images.filter(r=>{const key=r.key.replace(/^\.\//,'').replace(/\\/g,'/');return !/[{}#]/.test(key)&&(e.relative.toLowerCase()===key.toLowerCase()||e.relative.replace(/\.[^.]+$/,'').toLowerCase()===key.toLowerCase()||e.name.toLowerCase()===key.toLowerCase()||e.name.replace(/\.[^.]+$/,'').toLowerCase()===key.toLowerCase());})??[];
  const bib=analysis?.bibliography??[],cite=analysis?.citations??[];
  const counts=new Map<string,number>();for(const b of bib)counts.set(b.key,(counts.get(b.key)??0)+1);
  const undefinedKeys=[...new Set(cite.map(c=>c.key).filter(k=>k!=='*'&&!counts.has(k)))];
  const citeInsert=()=>{const keys=[...selectedRefs];if(keys.length&&keys.every(k=>k.length<=512&&!/[\\{}%#\r\n]/.test(k)))edit(keys.map(k=>'\\cite{'+k+'}').join(''));};
  function imageInsert(e:ProjectEntry,figure:boolean){const path=e.relative.replace(/\\/g,'/');if(/[\\{}%#\r\n]/.test(path)){setStatus('特殊文字を含むパスは手動で指定してください。');return;}
    const code='\\includegraphics[]{'+path+'}';edit(figure?'\\begin{figure}[htbp]\n  \\centering\n  '+code+'\n  \\caption{}\n  \\label{}\n\\end{figure}\n':code);}
  const button=(text:string,onClick:()=>void,off=false)=><button type="button" disabled={off} onClick={onClick}>{text}</button>;
  return <div hidden={!enabled} className="sidebar-pane"
    onDragOver={e=>{if(section==='images'&&e.dataTransfer.types.includes('Files')){e.preventDefault();e.dataTransfer.dropEffect=imageAllowed?'copy':'none';}}}
    onDrop={e=>{if(section!=='images'||!e.dataTransfer.types.includes('Files'))return;e.preventDefault();if(!imageAllowed)return;
      const files=Array.from(e.dataTransfer.files);if(!files.length||files.length>32){setStatus('一度に1〜32件の画像を選択してください。');return;}
      void imageTask(()=>window.arcanaProject!.imageDrop(pid,folderId,files),importResult,true);}}>
    <div className="sidebar-controls">{button('再取得',()=>{setStatus('');shared.refresh();},progress||searching)}<small role="status">{localStatus||status||'準備中'}</small></div>
    {section!=='search'&&<small className="sidebar-note">{analysisNote||'静的解析：マクロ展開・確定番号は対象外。'}</small>}
    {section==='outline'&&<>
      <label className="sidebar-field">起点<select aria-label="構成のメインTeX" value={root||analysis?.main||''} onChange={e=>setRoot(e.target.value)}><option value="">自動選択</option>{sources.filter(f=>/\.tex$/i.test(f.relative)).map(f=><option key={f.id} value={f.id}>{f.relative}</option>)}</select></label>
      <div className="sidebar-list">{(()=>{let hiddenLevel=-1;return headings.map((h,i)=>{if(hiddenLevel!==-1&&h.level>hiddenLevel)return null;hiddenLevel=-1;const key=h.id+':'+h.line+':'+h.column,child=headings[i+1]?.level>h.level;if(collapsed.has(key))hiddenLevel=h.level;return <div key={key} className={'sidebar-heading-row'+(nearest===h?' current':'')} style={{paddingLeft:Math.min(36,h.level*7)}}>{child?button(collapsed.has(key)?'▸':'▾',()=>setCollapsed(old=>{const n=new Set(old);n.has(key)?n.delete(key):n.add(key);return n;})): <span className="sidebar-spacer"/>}<button className="sidebar-link" title={name(h.id)+':'+h.line} onClick={()=>jump(h)}><small>{h.kind}{h.starred?'*':''}</small><span>{h.title}</span></button></div>;});})()}{!headings.length&&!progress&&<p>見出しがありません。</p>}</div>
      {analysis?.warnings.map(w=><small key={w} className="sidebar-note">{w}</small>)}
    </>}
    {section==='images'&&<>
      <label className="sidebar-field">保存先<select aria-label="画像の保存先" disabled={!imageAllowed} value={folderId} onChange={e=>setImageFolder(e.target.value)}>{folders.map(e=><option key={e.id} value={e.id}>{e.relative||'プロジェクト直下'}</option>)}</select></label>
      <div className="sidebar-controls">{button('＋ 画像追加',()=>void imageTask(()=>window.arcanaProject!.imagePick(pid,folderId),importResult,true),!imageAllowed)}{button('削除画像の復元',showTrash,!imageAllowed)}</div>
      <div className="image-drop-hint">ここに画像をドロップ（最大32件）</div>
      {imageFailures.length>0&&<div className="sidebar-detail" role="alert">{imageFailures.map((x,i)=><small key={i}>{x.name}: {projectError(x.code??'READ_REFUSED')}</small>)}</div>}
      {trash!==null&&<div className="sidebar-detail image-trash"><div className="sidebar-controls"><strong>削除画像</strong>{button('閉じる',()=>setTrash(null),imageBusy)}</div>
        {!trash.length&&<small>復元候補なし</small>}{trash.map(e=><div key={e.id} className="sidebar-detail"><small title={e.relative}>{e.relative}</small>{button('復元',()=>void imageTask(()=>window.arcanaProject!.imageRestore(pid,e.id),()=>{setTrash(old=>old?.filter(x=>x.id!==e.id)??null);setStatus('画像を復元しました。');},true),!imageAllowed)}</div>)}</div>}
      <input aria-label="画像検索" placeholder="画像名・パス" value={filter} onChange={e=>setFilter(e.target.value)}/>
      {picture&&<div className="sidebar-detail"><strong>{picture.name}</strong><small>{picture.relative} · {picture.name.split('.').at(-1)?.toUpperCase()} · {picture.bytes.toLocaleString()} B</small>{RASTER.test(picture.name)?<Raster key={picture.id} pid={pid} entry={picture} large/>:<small>安全なプレビュー未対応。挿入支援のみ。</small>}<div className="sidebar-controls">{button('挿入',()=>imageInsert(picture,false),disabled)}{button('figure 挿入',()=>imageInsert(picture,true),disabled)}</div><div className="sidebar-controls">{button('画像操作',()=>{setImageMenu(old=>old===picture.id?'':picture.id);setRename(null);},!imageAllowed)}</div>
      {imageMenu===picture.id&&<div className="sidebar-detail image-action-menu" aria-label="画像操作">
        {imageHits(picture).length>0?<small role="alert">本文で参照候補が検出されています。</small>:<small>参照状況は未確定です。</small>}
        <small>削除・改名しても本文中の参照は自動変更しません。</small>
        <div className="sidebar-controls">{button('名前変更',()=>setRename({id:picture.id,value:picture.name}),!imageAllowed)}{button('削除',()=>removeImage(picture),!imageAllowed)}{button('閉じる',()=>{setImageMenu('');setRename(null);},imageBusy)}</div>
        {rename?.id===picture.id&&<><input aria-label="新しい画像名" maxLength={255} value={rename.value} disabled={!imageAllowed} onChange={e=>setRename({id:picture.id,value:e.target.value})}/><div className="sidebar-controls">{button('改名を確認',()=>renameImage(picture),!imageAllowed||!rename.value||rename.value===picture.name)}{button('キャンセル',()=>setRename(null),imageBusy)}</div><small>拡張子は変更できません。</small></>}
      </div>}
      <small>参照候補（動的パス等は判定不可）</small>{imageHits(picture).map((r,i)=><button className="sidebar-link" key={i} onClick={()=>jump(r)}>{name(r.id)}:{r.line}</button>)}{!imageHits(picture).length&&<small>参照未検出（未使用とは断定しません）</small>}</div>}
      <div className="sidebar-list">{images.slice(0,listLimit).map(e=><button key={e.id} className={'sidebar-image-row'+(e.id===selectedImage?' current':'')} onClick={()=>{setSelectedImage(e.id);setImageMenu('');setRename(null);}} onContextMenu={event=>{event.preventDefault();setSelectedImage(e.id);setImageMenu(e.id);setRename(null);}}>{RASTER.test(e.name)?<Raster pid={pid} entry={e}/>:<span className="sidebar-format">{e.name.split('.').at(-1)?.toUpperCase()}</span>}<span>{e.name}<small>{e.relative} · {e.bytes.toLocaleString()} B</small></span></button>)}{images.length>listLimit&&button('さらに表示',()=>setListLimit(n=>n+100))}{!images.length&&!progress&&<p>対象画像なし</p>}</div>
    </>}
    {section==='references'&&<>
      <input aria-label="参考文献検索" placeholder="キー・タイトル・著者・年" value={filter} onChange={e=>setFilter(e.target.value)}/>
      <div className="sidebar-controls">{button('選択文献を引用',citeInsert,disabled||!selectedRefs.size)}<small>{selectedRefs.size} 件選択</small></div>
      {undefinedKeys.length>0&&<details className="sidebar-detail"><summary>未定義候補 {undefinedKeys.length} 件</summary>{undefinedKeys.map(k=><div key={k}>{k}{cite.filter(c=>c.key===k).map((r,i)=><button className="sidebar-link" key={i} onClick={()=>jump(r)}>{name(r.id)}:{r.line}</button>)}</div>)}</details>}
      <div className="sidebar-list">{bib.filter(b=>filtered([b.key,b.title,b.author,b.year].join(' '))).slice(0,listLimit).map((b,i)=><details key={b.id+':'+b.line+':'+b.column+':'+i} className="sidebar-detail"><summary><label onClick={e=>e.stopPropagation()}><input type="checkbox" checked={selectedRefs.has(b.key)} onChange={()=>setSelectedRefs(old=>{const n=new Set(old);n.has(b.key)?n.delete(b.key):n.add(b.key);return n;})}/> {b.key}</label> <span>{b.title||b.type}</span></summary><small>{b.author} · {b.year} · {b.venue} · {b.type}</small><small>{counts.get(b.key)!>1?'重複キー・':''}{cite.some(c=>c.key===b.key)?'引用検出':'引用未検出'}</small><CopyKey value={b.key}/><div className="sidebar-controls">{button('定義へ',()=>jump(b))}{button('引用挿入',()=>edit('\\cite{'+b.key+'}'),disabled||/[\\{}%#\r\n]/.test(b.key))}</div>{cite.filter(c=>c.key===b.key).map((r,j)=><button className="sidebar-link" key={j} onClick={()=>jump(r)}>{name(r.id)}:{r.line}</button>)}</details>)}{bib.length>listLimit&&button('さらに表示',()=>setListLimit(n=>n+100))}{!bib.length&&!progress&&<p>参考文献なし</p>}</div>
    </>}
    {section==='search'&&<>
      <input aria-label="検索文字列" placeholder="検索" maxLength={256} value={query} onChange={e=>{invalidateSearch();setQuery(e.target.value);}} onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing&&!searching&&!progress&&query)void runSearch();}}/>
      <div className="sidebar-options">{[['正規表現',regex,setRegex],['大文字小文字',matchCase,setMatchCase],['単語単位',whole,setWhole],['現在のファイル',scope,setScope],['置換候補',showReplace,setShowReplace]].map(([label,value,set])=><label key={label as string}><input type="checkbox" checked={value as boolean} onChange={e=>{invalidateSearch();(set as (v:boolean)=>void)(e.target.checked);}}/>{label as string}</label>)}</div>
      <select aria-label="検索ファイル種別" value={ext} onChange={e=>{invalidateSearch();setExt(e.target.value);}}><option value="">すべての対応テキスト</option>{['.tex','.bib','.sty','.cls','.bst','.txt'].map(e=><option key={e}>{e}</option>)}</select>
      <div className="sidebar-controls">{button('検索',()=>void runSearch(),!query||progress||searching)}{button('中止',()=>invalidateSearch('キャンセルしました。'),!searching)}</div>
      {showReplace&&<><input aria-label="置換文字列" placeholder="置換（文字列そのまま）" maxLength={1024} value={replacement} onChange={e=>{invalidateSearch();setReplacement(e.target.value);}}/><div className="sidebar-controls">{button('置換候補',()=>void runSearch(true),!query||searching||progress)}{button('現在のファイル全件',()=>void runSearch(true,true),!query||searching||progress||disabled)}</div><small>複数ファイル一括置換は未実装。保存は Ctrl+S。</small></>}
      <small role="status">{searchNote}・大容量分割ファイルは表示中のMonaco検索をご利用ください。</small>
      {confirm&&<div className="sidebar-detail" role="alert"><strong>{name(confirm.file)}：{confirm.count} 件の置換</strong><small>変更はエディタ内のみ。Undo可能。保存前に内容をご確認ください。</small>{button('置換を適用',()=>{if(active===confirm.file&&!disabled)edit(confirm.next,confirm.expected);setConfirm(null);setSearchResult(null);},disabled||active!==confirm.file)}{button('キャンセル',()=>setConfirm(null))}</div>}
      <div className="sidebar-list">{searchResult?.hits.map((h,i)=><div key={i} className="sidebar-detail">{(i===0||searchResult.hits[i-1].id!==h.id)&&<strong>{name(h.id)}</strong>}<button className="sidebar-link" onClick={()=>jump(h,true)}>{h.line}:{h.column} {h.excerpt}</button>{h.replacement!==undefined&&<><small>{h.matched} → {h.replacement||'（削除）'}</small>{button('この1件を置換',()=>one(h),disabled||active!==h.id)}</>}</div>)}</div>
    </>}
  </div>;
}

