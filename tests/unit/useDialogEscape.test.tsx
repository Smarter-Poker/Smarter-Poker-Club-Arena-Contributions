import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useDialogEscape } from '../../src/hooks/useDialogEscape';

function Dialog({ onClose }: { onClose: () => void }) {
  useDialogEscape(true, onClose);
  return <div role="dialog" />;
}

/**
 * Escape pressed the moment a dialog is in the document must close it. `act`
 * flushes passive effects and would hide the gap, so React runs here as it
 * does in a browser.
 */
describe('useDialogEscape', () => {
  const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previousActEnvironment = env.IS_REACT_ACT_ENVIRONMENT;
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    env.IS_REACT_ACT_ENVIRONMENT = false;
    container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
  });

  afterEach(async () => {
    root.unmount();
    await new Promise((resolve) => setTimeout(resolve, 0));
    container.remove();
    env.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
  });

  it('hears Escape as soon as the dialog is in the document', async () => {
    const onClose = vi.fn();
    const pressed = new Promise<void>((resolve) => {
      const observer = new MutationObserver(() => {
        observer.disconnect();
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
        resolve();
      });
      observer.observe(container, { childList: true });
    });

    root.render(<Dialog onClose={onClose} />);
    await pressed;

    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
