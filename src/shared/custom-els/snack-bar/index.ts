import * as style from './styles.css';
import 'add-css:./styles.css';

// So it doesn't cause an error when running in node
const HTMLEl = (__PRERENDER__
  ? Object
  : HTMLElement) as unknown as typeof HTMLElement;

export interface SnackOptions {
  timeout?: number;
  actions?: string[];
}

function createSnack(
  message: string,
  options: SnackOptions,
): [Element, Promise<string>, () => void] {
  const { timeout = 4500, actions = ['关闭'] } = options;

  const el = document.createElement('div');
  el.className = style.snackbar;
  el.setAttribute('aria-live', 'polite');
  el.setAttribute('aria-atomic', 'true');
  el.setAttribute('aria-hidden', 'false');

  const text = document.createElement('div');
  text.className = style.text;
  text.textContent = message;
  el.appendChild(text);

  let dismiss!: () => void;
  const result = new Promise<string>((resolve) => {
    let timeoutId: number;
    dismiss = () => { clearTimeout(timeoutId); resolve(''); };

    // Add action buttons
    for (const action of actions) {
      const button = document.createElement('button');
      button.className = style.button;
      button.textContent = action;
      button.addEventListener('click', () => {
        clearTimeout(timeoutId);
        resolve(action);
      });
      el.appendChild(button);
    }

    // Add timeout
    if (timeout) {
      timeoutId = self.setTimeout(() => resolve(''), timeout);
    }
  });

  return [el, result, dismiss];
}

export default class SnackBarElement extends HTMLEl {
  private _snackbars: [
    string,
    SnackOptions,
    (action: Promise<string>) => void,
  ][] = [];
  private _processingQueue = false;
  private _dismiss?: () => void;

  /**
   * Show a snackbar. Returns a promise for the name of the action clicked, or an empty string if no
   * action is clicked.
   */
  showSnackbar(message: string, options: SnackOptions = {}): Promise<string> {
    if (!options.actions && this._snackbars.some(([text]) => text === message))
      return Promise.resolve('');
    return new Promise<string>((resolve) => {
      // An actionable message should not wait behind a series of passive updates.
      if (options.actions && this._snackbars.length) {
        const next = this._snackbars.findIndex(([, item], i) => i > 0 && !item.actions);
        this._snackbars.splice(next < 0 ? this._snackbars.length : next, 0, [message, options, resolve]);
        if (!this._snackbars[0][1].actions) this._dismiss?.();
      } else {
        this._snackbars.push([message, options, resolve]);
      }
      if (!this._processingQueue) this._processQueue();
    });
  }

  private async _processQueue() {
    this._processingQueue = true;

    while (this._snackbars[0]) {
      const [message, options, resolver] = this._snackbars[0];
      const [el, result, dismiss] = createSnack(message, options);
      this._dismiss = dismiss;
      // Pass the result back to the original showSnackbar call.
      resolver(result);
      this.appendChild(el);

      // Wait for the user to click an action, or for the snack to timeout.
      await result;
      this._dismiss = undefined;
      el.setAttribute('inert', '');

      // Transition the snack away.
      el.setAttribute('aria-hidden', 'true');
      await new Promise<void>((resolve) => {
        const done = () => resolve();
        if (matchMedia('(prefers-reduced-motion: reduce)').matches) return done();
        el.addEventListener('animationend', done, { once: true });
        el.addEventListener('animationcancel', done, { once: true });
        window.setTimeout(done, 350);
      });
      el.remove();

      this._snackbars.shift();
    }

    this._processingQueue = false;
  }
}

if (!__PRERENDER__) customElements.define('snack-bar', SnackBarElement);

