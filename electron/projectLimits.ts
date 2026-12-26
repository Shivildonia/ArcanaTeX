// Size limits are byte-based on disk (including BOM), not JS UTF-16 length.
export const MiB=1024*1024;
export const MAX_FILE_BYTES=64*MiB;
export const LARGE_FILE_BYTES=16*MiB;
export const MAX_SESSION_BYTES=128*MiB;
export const MAX_DOCUMENTS=32;
export const MAX_HEADER_BYTES=8*MiB;
export const PAGE_BYTES=64*1024;
export const PAGE_LINES=4096;
