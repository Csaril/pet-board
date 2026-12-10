import type { SheetCharacteristicKey } from '../../../src/shared/board.js';
import type { SystemServerModule } from '../../system-contract.js';

/**
 * CoC-7th server placeholder.
 *
 * The module is a real lazy entrypoint with its own production file, but this
 * stage implements no rules, characteristics, skills, rolls or sheet commands.
 * `advancedSheet: false` keeps creation, assignment and common fields in core.
 */
export const systemServerModule: SystemServerModule = {
  id: 'coc-7th',
  version: '1.0.0',
  advancedSheet: false,
  sheetDefaults() {
    return { characteristics: {} as Record<SheetCharacteristicKey, number>, fate: 0 };
  },
};
