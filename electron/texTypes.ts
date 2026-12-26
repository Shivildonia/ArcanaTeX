export type TexInstallInfo={root:string;release:string;fingerprint:string};
export type TexSettingsView={root:string;release:string|null;approved:boolean;message:string};
export type TexSettingsAPI={status():Promise<TexSettingsView|null>;choose():Promise<TexSettingsView|null>};
