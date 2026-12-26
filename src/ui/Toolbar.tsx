import { Icon, IconButton } from './Icon';
import type { IconName } from './Icon';
import type { Layout, NavSection } from './types';
import { useState } from 'react';
export function Toolbar({ compiler, setCompiler, layout, togglePane, settings, projectName='サンプル論文', openProject, sampleProject, projectBusy=false,saveAll,build,buildRunning=false,cancelBuild }: { compiler: string; setCompiler: (v: string) => void; layout: Layout; togglePane: (key: 'explorer' | 'editor' | 'preview') => void; settings: () => void; projectName?:string; openProject?:()=>void;sampleProject?:()=>void;projectBusy?:boolean;saveAll?:()=>void;build?:()=>void;buildRunning?:boolean;cancelBuild?:()=>void }) {
  const [projectMenu,setProjectMenu]=useState(false);
  return <header className="toolbar"><div className="toolbar-content">
    <div className="brand" title="ArcanaTeX"><span className="brand-mark"><Icon name="logo" size={36}/></span><span>ArcanaTeX</span></div>
    <div className="project-selector"><button type="button" className="project-name" disabled={projectBusy} aria-expanded={projectMenu} title="プロジェクトを切り替える" onClick={()=>setProjectMenu(!projectMenu)}><span className="project-label">プロジェクト：</span><strong>{projectName}</strong><Icon name="chevronDown" size={13}/></button>{projectMenu&&<div className="add-menu project-menu"><button onClick={()=>{setProjectMenu(false);openProject?.();}}><Icon name="folderOpen" size={17}/>ローカルフォルダを開く</button><button onClick={()=>{setProjectMenu(false);sampleProject?.();}}><Icon name="file" size={17}/>サンプルプロジェクト</button></div>}</div>
    <div className="toolbar-actions">
      <button className="action-button" disabled={!saveAll||projectBusy} onClick={saveAll} title={saveAll?'未保存ファイルの全保存（Ctrl+S）':'読み取り専用またはサンプル'}><Icon name="save"/> <span>SAVE ALL</span></button>
      <button className="action-button primary" disabled={buildRunning?!cancelBuild:!build||projectBusy} onClick={buildRunning?cancelBuild:build} title={buildRunning?"コンパイル中断":"保存してコンパイル"}><Icon name={buildRunning?"close":"play"}/> <span>{buildRunning?"CANCEL":"BUILD"}</span></button>
      <div className="compiler"><label htmlFor="compiler">コンパイラ：</label><select id="compiler" value={compiler} onChange={e => setCompiler(e.target.value)} title="選択表示のみ。ビルドは未実装">
        <option>pLaTeX + pbibtex + dvipdfmx</option><option>upLaTeX + upbibtex + dvipdfmx</option><option>プロジェクトの latexmkrc</option><option>pdfLaTeX</option><option>LuaLaTeX</option><option>XeLaTeX</option>
      </select></div>
      <button className="action-button sync" disabled title="同期機能は未実装"><Icon name="upload" size={17}/><span>PUSH ↑</span></button>
      <button className="action-button sync" disabled title="同期機能は未実装"><Icon name="download" size={17}/><span>PULL ↓</span></button>
      <button className="action-button settings-button" onClick={settings} title="UI設定"><Icon name="settings" size={18}/><span>設定</span></button>
    </div>
    <div className="layout-actions" aria-label="パネル表示切替">
      <IconButton icon="sidebar" label="エクスプローラー表示切替" active={layout.explorer} onClick={() => togglePane('explorer')}/>
      <IconButton icon="editor" label="エディタ表示切替" active={layout.editor} onClick={() => togglePane('editor')}/>
      <IconButton icon="preview" label="右側パネル表示切替" active={layout.preview} onClick={() => togglePane('preview')}/>
    </div>
  </div></header>;
}
const sections: { id: NavSection; icon: IconName; label: string }[] = [
  { id: 'files', icon: 'folder', label: 'ファイル' }, { id: 'outline', icon: 'outline', label: '構成' },
  { id: 'images', icon: 'image', label: '画像' }, { id: 'references', icon: 'book', label: '参考文献' },
  { id: 'search', icon: 'search', label: '検索' }, { id: 'telemetry', icon: 'layers', label: '統計' }, { id: 'history', icon: 'history', label: '履歴' },
  { id: 'snippets', icon: 'snippet', label: 'スニペット' },
];
export function ActivityRail({ active, open, select }: { active: NavSection; open: boolean; select: (nav: NavSection) => void }) {
  return <nav className="activity-rail" aria-label="機能切替">
    <div className="rail-main">{sections.map(s => <button key={s.id} type="button" title={s.label} className={'rail-button' + (active === s.id && open ? ' selected' : '')} aria-pressed={active === s.id && open} onClick={() => select(s.id)}><Icon name={s.icon} size={27}/><span>{s.label}</span></button>)}</div>
    <button type="button" className={'rail-button rail-settings' + (active === 'settings' && open ? ' selected' : '')} aria-pressed={active === 'settings' && open} onClick={() => select('settings')} title="UI設定"><Icon name="settings" size={26}/><span>設定</span></button>
  </nav>;
}
