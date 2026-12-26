import type { ProjectAPI, ProjectEntry, ProjectInfo, TextDocument, ProjectResult } from '../../electron/projectTypes';
export type { ProjectEntry, ProjectInfo, TextDocument, ProjectResult };
declare global { interface Window { arcanaProject?: ProjectAPI; arcanaPdfNavigation?:import('../../electron/buildTypes').PdfNavigationAPI; arcanaDetachedPdf?:import('../../electron/buildTypes').DetachedPdfAPI; arcanaBuild?:import('../../electron/buildTypes').BuildAPI; arcanaSession?:import('../../electron/sessionTypes').SessionAPI; arcanaTexSettings?:import('../../electron/texTypes').TexSettingsAPI; arcanaExit?:{onRequest(callback:(id:string,aborted:boolean)=>void):()=>void;reply(id:string,allow:boolean|'choice'|'processing'):Promise<boolean>} } }
const messages:Record<string,string>={
  IMAGE_SOURCE_DENIED:'画像の取り込み元が許可範囲外です。',
  INVALID_IMAGE:'対応する画像形式として確認できませんでした。',
  INVALID_NAME:'ファイル名または拡張子が無効です。',
  SAVE_REPLACE_REFUSED:'同名ファイルがあるか、安全な操作ができません。上書きは行いません。',
  SPECIAL_FILE_METADATA:'特殊な属性または追加データを含むファイルの操作を拒否しました。',
  SECURITY_METADATA_UNVERIFIED:'ファイルの権限情報を安全に維持できないため中止しました。管理者として起動している場合は、通常のユーザー権限で開き直してください。',
  SAVE_VERIFY_FAILED:'ファイルの整合性を確認できません。再取得して状態を確認してください。', SESSION_LIMIT:"\u958b\u3044\u3066\u3044\u308b\u30bf\u30d6\u304c\u4e0a\u9650\u3067\u3059\u3002\u5408\u8a08 128 MiB / 32 \u30d5\u30a1\u30a4\u30eb\u307e\u3067\u3002\u4e0d\u8981\u306a\u30bf\u30d6\u3092\u9589\u3058\u3066\u518d\u8a66\u884c\u3057\u3066\u304f\u3060\u3055\u3044\u3002",
  PROJECT_ROOT_DENIED:'選択したプロジェクトの許可範囲外、またはアプリの管理領域へのアクセスを拒否しました。',
  LOCAL_ROOT_REQUIRED:'ローカル固定ドライブ上の通常のフォルダを選択してください。Gドライブ・UNC・ドライブ直下は非対応です。',
  LOCAL_FIXED_DRIVE_REQUIRED:'ローカル固定ドライブ以外は開けません。', STATE_ROOT_UNAVAILABLE:'バックアップまたは復旧領域が利用できません。保存を中止しました。',
  IPC_DENIED:'操作が許可されませんでした。', STALE_PROJECT:'プロジェクトが切り替わりました。', ROOT_CHANGED:'フォルダの実体が変更されました。開き直してください。',
  FILE_TOO_LARGE:'読み込み上限（64 MiB）を超えています。', INVALID_UTF8:'UTF-8ではないため読み込みを中止しました。文字コードの自動変換は行いません。', BINARY_CONTENT:'バイナリの可能性があるため表示を拒否しました。',
  LINK_OR_OFFLINE:'リンクまたはオフラインファイルの読み込みを拒否しました。', HARD_LINK:'ハードリンクを拒否しました。', OPEN_REFUSED:'ファイルを安全に開けませんでした（リンク・消失・アクセス制限等）。',
  PATH_CHANGED:'ファイルの位置が変更されたため読み込みを中止しました。', FILE_CHANGED:'ファイルの内容が変更されたため読み込みを中止しました。',
  TOO_MANY_ENTRIES:'一覧上限を超えています。', DEPTH_LIMIT:'階層上限を超えています。', BUSY:'別の操作が進行中です。', HELPER_FAILED:'Windows読み込み処理を起動できませんでした。',
};
export const projectError=(code:string)=>messages[code]??'安全に読み込めなかったため操作を中止しました。';
