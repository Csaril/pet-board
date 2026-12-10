import { COC_7TH_SHEET_SCHEMA_VERSION } from './schema.js';

/**
 * Trusted CoC-7th metadata.
 *
 * This file contains no client or server implementation. The core registry may
 * import it safely, while the actual module code stays behind the explicit
 * lazy loaders. The id, version and schema are the only values the core needs.
 */
export const COC_7TH_SYSTEM_ID = 'coc-7th';
export const COC_7TH_SYSTEM_VERSION = '1.0.0';
export const COC_7TH_SYSTEM_NAME = 'Зов Ктулху — 7-я редакция';
export { COC_7TH_SHEET_SCHEMA_VERSION };
