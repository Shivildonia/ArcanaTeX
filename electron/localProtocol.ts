import path from 'node:path';
import { lstat, readFile, realpath } from 'node:fs/promises';

export const SCHEME = 'arcanatex';
export const UI_URL = 'arcanatex://ui/index.html';
export const EDITOR_URL = 'arcanatex://editor/editor.html';
export const PDF_URL = 'arcanatex://pdf/pdf.html';

const COMMON = "default-src 'none'; script-src 'self'; img-src 'self'; font-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none';";
export const UI_CSP = COMMON + " style-src 'self'; worker-src 'none'; frame-src arcanatex://editor arcanatex://pdf; frame-ancestors 'none';";
export const EDITOR_CSP = COMMON + " style-src 'self' 'unsafe-inline'; worker-src 'self'; frame-src 'none'; frame-ancestors arcanatex://ui;";
export const PDF_CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; worker-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; frame-ancestors arcanatex://ui;";

const mimeTypes: Record<string,string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.ttf': 'font/ttf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.wasm': 'application/wasm',
  '.bcmap':'application/octet-stream', '.pfb':'application/octet-stream', '.icc':'application/octet-stream', '.otf':'font/otf',
};
export type Route = { host: 'ui' | 'editor' | 'pdf'; relative: string; contentType: string; document: boolean };
const PDF_RESOURCE=/^\/pdf-resources\/(?:pdf(?:\.worker)?\.mjs|(?:cmaps|standard_fonts|iccs)\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)$/;
export function parseLocalRoute(input: string): Route | null {
  // Only built app files, no filesystem path supplied via arbitrary URL.
  // Reject unusual encodings and traversal before URL normalization.
  if (!/^arcanatex:\/\/(ui|editor|pdf)\/(?:index\.html|editor\.html|pdf\.html|assets\/[A-Za-z0-9_-][A-Za-z0-9_.-]*|pdf-resources\/(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*\/)?[A-Za-z0-9_-][A-Za-z0-9_.-]*)$/.test(input)||input.includes('..')) return null;
  let url: URL;
  try { url = new URL(input); } catch { return null; }
  if (url.protocol !== SCHEME+':' || url.username || url.password || url.port || url.search || url.hash) return null;
  const host = url.hostname;
  if (host !== 'ui' && host !== 'editor' && host !== 'pdf') return null;
  if (url.pathname === (host === 'ui' ? '/index.html' : host === 'editor' ? '/editor.html' : '/pdf.html')) {
    return { host, relative: url.pathname.slice(1), contentType: mimeTypes['.html'], document: true };
  }
  if (!/^\/assets\/[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(url.pathname) && !(host==='pdf'&&PDF_RESOURCE.test(url.pathname))) return null;
  const extension = path.posix.extname(url.pathname).toLowerCase();
  const contentType = mimeTypes[extension];
  if (!contentType || extension === '.html') return null;
  return { host, relative: url.pathname.slice(1), contentType, document: false };
}
function inside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative !== '' && relative !== '..' && !relative.startsWith('..'+path.sep) && !path.isAbsolute(relative);
}
export async function createLocalHandler(distDirectory: string) {
  const distStat = await lstat(distDirectory);
  if (!distStat.isDirectory() || distStat.isSymbolicLink()) throw new Error('Unsafe packaged asset directory');
  const root = await realpath(distDirectory);
  const pdfBundles=new Set<string>();try{const file=path.join(root,'pdf-bundles.json'),s=await lstat(file);if(!s.isFile()||s.isSymbolicLink()||s.size>100000)throw Error('Invalid bundle manifest');const a:unknown=JSON.parse(await readFile(file,'utf8'));if(!Array.isArray(a)||a.length>200||!a.every(x=>typeof x==='string'&&/^assets\/[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(x)&&!x.includes('..')))throw Error('Invalid bundle manifest');for(const x of a)pdfBundles.add(x);}catch{/* Missing bundle manifest fails closed for the PDF origin. */}
  const pdfAssets=new Set<string>();try{const file=path.join(root,'pdf-assets.json');const s=await lstat(file);if(!s.isFile()||s.isSymbolicLink()||s.size>100000)throw Error('Invalid PDF manifest');const a:unknown=JSON.parse(await readFile(file,'utf8'));if(!Array.isArray(a)||a.length>2000||!a.every(x=>typeof x==='string'&&PDF_RESOURCE.test('/'+x)&&!x.includes('..')))throw Error('Invalid PDF manifest');for(const x of a)pdfAssets.add(x);}catch{/* Until PDF assets are built, all PDF library routes fail closed. */}
  return async (request: Request): Promise<Response> => {
    const route = parseLocalRoute(request.url);
    if (!route || (request.method !== 'GET' && request.method !== 'HEAD')) {
      return new Response('Forbidden', { status: 403, headers: { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' } });
    }
    try {
      const filename = path.join(root, route.relative);
      if (!inside(root, filename)) throw new Error('Invalid asset path');
      if (!route.document) {
        if(route.relative.startsWith('pdf-resources/')&&!pdfAssets.has(route.relative))throw Error('Unlisted PDF asset');
        if(route.host==='pdf'&&route.relative.startsWith('assets/')&&!pdfBundles.has(route.relative))throw Error('Unlisted PDF bundle');
        let dir=root;for(const part of route.relative.split('/').slice(0,-1)){dir=path.join(dir,part);const s=await lstat(dir);if(!s.isDirectory()||s.isSymbolicLink())throw Error('Invalid assets directory');}
      }
      const stats = await lstat(filename);
      if (!stats.isFile() || stats.isSymbolicLink()) throw new Error('Invalid asset file');
      const canonical = await realpath(filename);
      if (!inside(root, canonical)) throw new Error('Asset outside package');
      const headers = new Headers({
        'Content-Type': route.contentType,
        'Content-Security-Policy': route.host === 'ui' ? UI_CSP : route.host==='editor'?EDITOR_CSP:PDF_CSP,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=()',
      });
      // HTML frame embedding is restricted by CSP frame-ancestors. Other resources
      // are same-origin; only compiled dist assets are exposed on either host.
      if (!route.document) headers.set('Cross-Origin-Resource-Policy','same-origin');
      if (request.method === 'HEAD') return new Response(null, { status: 200, headers });
      const bytes = await readFile(canonical);
      return new Response(new Uint8Array(bytes), { status: 200, headers });
    } catch {
      return new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' } });
    }
  };
}
