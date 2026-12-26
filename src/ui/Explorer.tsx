import { useMemo, useState, useEffect } from 'react';
import { Icon, IconButton } from './Icon';
import type {TexSettingsView} from '../../electron/texTypes';
import { SAMPLE_FILES } from './sample';
import type { Layout, NavSection, SampleFile } from './types';

const titles: Record<NavSection, string> = { files: 'ファイルエクスプローラ', outline: 'ドキュメント構成', images: '画像管理', references: '参考文献', search: '検索', history: '保存履歴', snippets: 'スニペット', telemetry:'DOCUMENT TELEMETRY', settings: 'UI設定' };
function fileIcon(f: SampleFile) { return f.kind === 'image' ? 'image' : f.kind === 'config' ? 'settings' : 'file'; }
export function Explorer({ section, active, openFile, collapse, layout, toggle, reset }: { section: NavSection; active: string; openFile: (file: string, line?: number) => void; collapse: () => void; layout: Layout; toggle: (key: 'editor' | 'preview' | 'pdf' | 'telemetry' | 'diagnostics') => void; reset: () => void }) {
  const [rootExpanded, setRootExpanded] = useState(true);
  const [imagesExpanded, setImagesExpanded] = useState(true);
  const [query, setQuery] = useState('');
  const [tex,setTex]=useState<TexSettingsView|null>(null),[texBusy,setTexBusy]=useState(false);
  useEffect(()=>{if(section!=='settings')return;let alive=true;void window.arcanaTexSettings?.status().then(v=>{if(alive)setTex(v);}).catch(()=>{});return()=>{alive=false;};},[section]);
  const chooseTex=async()=>{if(texBusy||!window.arcanaTexSettings)return;setTexBusy(true);try{const v=await window.arcanaTexSettings.choose();if(v)setTex(v);else setTex(t=>t?{...t,message:'変更できませんでした。ビルド終了後に再試行してください。'}:t);}catch{}finally{setTexBusy(false);}};

  const matches = useMemo(() => {
    const q = query.trim().toLocaleLowerCase();
    if (!q) return [];
    return SAMPLE_FILES.flatMap(file => (file.text ?? '').split('\n').flatMap((line, i) => line.toLocaleLowerCase().includes(q) ? [{ file: file.name, line: i + 1, text: line }] : [])).slice(0, 60);
  }, [query]);
  const fileRow = (file: SampleFile, nested = false) => <button className={'file-row' + (active === file.name ? ' chosen' : '') + (nested ? ' nested' : '')} key={file.name} title={file.name} onClick={() => openFile(file.name)}><Icon name={fileIcon(file)} size={18}/><span>{nested ? file.name.split('/').at(-1) : file.name}</span></button>;
  return <aside className="explorer panel" aria-label={titles[section]}>
    <div className="panel-heading"><h2>{titles[section]}</h2><IconButton icon="sidebar" label="サイドパネルを閉じる" onClick={collapse}/></div>
    {section === 'files' ? <>
      <div className="explorer-tools"><span className="mini-label">サンプル</span><div><IconButton icon="filePlus" label="ファイル作成（未実装）" disabled/><IconButton icon="folderPlus" label="フォルダ作成（未実装）" disabled/><IconButton icon="refresh" label="ツリー再展開" onClick={() => {setRootExpanded(true); setImagesExpanded(true);}}/><IconButton icon="list" label="全フォルダを折りたたむ" onClick={() => setImagesExpanded(false)}/></div></div>
      <div className="tree-scroll">
        <button className="folder-row root-folder" onClick={() => setRootExpanded(!rootExpanded)} aria-expanded={rootExpanded}><Icon name={rootExpanded ? 'chevronDown' : 'chevronRight'} size={13}/><Icon name={rootExpanded ? 'folderOpen' : 'folder'} size={19}/><strong>サンプル論文</strong></button>
        {rootExpanded && <><button className="folder-row child-folder" onClick={() => setImagesExpanded(!imagesExpanded)} aria-expanded={imagesExpanded}><Icon name={imagesExpanded ? 'chevronDown' : 'chevronRight'} size={13}/><Icon name={imagesExpanded ? 'folderOpen' : 'folder'} size={19}/><span>img</span></button>
          {imagesExpanded && SAMPLE_FILES.filter(f => f.kind === 'image').map(f => fileRow(f, true))}
          {SAMPLE_FILES.filter(f => f.kind !== 'image').map(f => fileRow(f))}
        </>}
      </div>
      <div className="drop-placeholder" title="外部ファイルの取り込みはPhase 2で実装"><Icon name="download" size={23}/><div>ファイルをドラッグ＆ドロップ<small>取り込みは未実装</small></div></div>
    </> : <div className="explorer-content">
      {section === 'outline' && <><div className="section-caption">サンプル文書</div>{SAMPLE_FILES.filter(f => f.name.startsWith('ch')).flatMap(f => (f.text ?? '').split('\n').flatMap((line, i) => { const m = line.match(/^\\(chapter|section)\{([^}]+)\}/); return m ? <button key={f.name+i} className={'outline-row '+m[1]} onClick={() => openFile(f.name, i+1)}><Icon name={m[1] === 'chapter' ? 'book' : 'chevronRight'} size={15}/><span>{m[2]}</span></button> : []; }))}</>}
      {section === 'images' && <><div className="section-caption">サンプル画像（実ファイルなし）</div>{SAMPLE_FILES.filter(f => f.kind === 'image').map(f => <button className="item-card" key={f.name} onClick={() => openFile(f.name)}><Icon name="image" size={28}/><div><strong>{f.name.split('/').at(-1)}</strong><small>{f.size} · 表示見本</small></div></button>)}</>}
      {section === 'references' && <><div className="section-caption">サンプル文献</div><button className="item-card" onClick={() => openFile('reference.bib', 1)}><Icon name="book"/><div><strong>１ · Sample Document Design</strong><small>2026 · Example Author</small></div></button><button className="item-card" onClick={() => openFile('reference.bib', 7)}><Icon name="book"/><div><strong>２ · A Sample of Document Structure</strong><small>2026 · Example Researcher</small></div></button></>}
      {section === 'search' && <><label className="search-field"><Icon name="search" size={17}/><input aria-label="サンプルソース検索" placeholder="サンプル内を検索" value={query} onChange={e => setQuery(e.target.value)}/></label><div className="section-caption">{query ? matches.length+' 件（サンプル）' : '検索語を入力'}</div>{matches.map((m, i) => <button className="search-result" key={i} onClick={() => openFile(m.file, m.line)}><small>{m.file}:{m.line}</small><span>{m.text}</span></button>)}</>}
      {section === 'telemetry' && <div className="empty-side">プロジェクトを開くと文書統計を表示します。</div>}
      {section === 'history' && <div className="empty-side"><Icon name="history" size={34}/><strong>保存履歴はありません</strong><span>ファイル保存・バックアップはPhase 2で実装します。</span></div>}
      {section === 'snippets' && <><div className="section-caption">スニペット見本（挿入未実装）</div>{['fig','tbl','eq','sec','subsec','cite'].map(name => <div className="snippet-row" key={name}><Icon name="snippet" size={17}/><code>{name}</code></div>)}</>}
      {section === 'settings' && <><div className="section-caption">レイアウト</div>{([{ key: 'editor', label: 'エディタ' },{ key: 'preview', label: '右側パネル' },{ key: 'pdf', label: 'PDFプレビュー' },{ key: 'diagnostics', label: '問題・ビルドログ' }] as const).map(item => <label key={item.key} className="setting-row"><span>{item.label}</span><input type="checkbox" checked={layout[item.key]} onChange={() => toggle(item.key)}/></label>)}<button className="setting-reset" onClick={reset}>標準レイアウトに戻す</button><div className="section-caption separated">TeX Live</div><div className="info-text tex-install-path" title={tex?.root}>{tex?.root??"設定確認中…"}</div><div className="info-text" role="status">{tex?.release?("TeX Live "+tex.release+" · "):""}{tex?.message}</div><button className="setting-reset" disabled={texBusy||!window.arcanaTexSettings} onClick={()=>void chooseTex()}>{texBusy?"構成検証中…":"インストール先を変更"}</button><div className="section-caption separated">安全設定</div><div className="info-text"><Icon name="lock" size={16}/> 標準：制限付きShell Escape<br/>コンパイル設定はBUILDで選択します。</div></>}
    </div>}
  </aside>;
}
