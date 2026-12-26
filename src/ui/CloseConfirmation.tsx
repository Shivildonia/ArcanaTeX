import { useLayoutEffect,useRef } from 'react';
export type CloseChoice='save'|'discard'|'cancel';
export function CloseConfirmation({count,scope,sampleOnly,choose}:{count:number;scope:string;sampleOnly:boolean;choose:(value:CloseChoice)=>void}){
  const dialog=useRef<HTMLDialogElement>(null);
  const cancel=useRef<HTMLButtonElement>(null);
  useLayoutEffect(()=>{const d=dialog.current;if(d&&!d.open){d.showModal();cancel.current?.focus();}return()=>{if(d?.open)d.close();};},[]);
  return <dialog ref={dialog} className="close-confirmation" aria-labelledby="close-title" aria-describedby="close-detail" onCancel={e=>{e.preventDefault();choose('cancel');}}>
    <h2 id="close-title">未保存の変更があります</h2>
    <p id="close-detail">{count} 件のファイルが未保存です。{scope}前に保存しますか？</p>
    {!sampleOnly&&scope==='タブを閉じる'&&<p>保存を選ぶと、SAVE ALL と同様に他の未保存ファイルも保存します。</p>}
    <p>{sampleOnly?'サンプルには保存先がありません。キャンセルすると編集を維持し、保存せず閉じるとサンプルの変更を破棄します。':'保存せず閉じる場合も、確認済みの自動復旧記録は保持します。原本には書き込みません。'}</p>
    <div className="close-confirmation-actions">
      <button type="button" className="action-button primary" disabled={sampleOnly} onClick={()=>choose('save')}>{scope==='終了'?'保存して終了':'保存して続行'}</button>
      <button type="button" className="action-button" onClick={()=>choose('discard')}>{scope==='終了'?'保存せず終了':'保存せず続行'}</button>
      <button type="button" ref={cancel} className="action-button" onClick={()=>choose('cancel')}>キャンセル</button>
    </div>
  </dialog>;
}
