import { masterBus } from '../../../core/MasterBus';
import { WEB_ORIGIN } from '../../../lib/appBase';
import { openInBrowser } from '../../../lib/openExternal';
import type { Leak } from '../../../services/playerHud/leaks/detectLeaks';
import { trainingPathForLeak } from '../../../services/playerHud/leaks/leakTraining';

/** Open a training page: beside the tables when the player is seated, otherwise in the browser. */
export function openLeakTraining(leak: Leak): void {
  const path = trainingPathForLeak(leak.id);
  if (Number(document.body?.dataset.caLiveTables ?? '0') > 0) {
    masterBus.emit('OPEN_HUB_TAB', { path });
    return;
  }
  openInBrowser(`${WEB_ORIGIN}${path}`, 'noopener,noreferrer');
}
