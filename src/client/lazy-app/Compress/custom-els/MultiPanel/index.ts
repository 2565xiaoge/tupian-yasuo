import * as style from './styles.css';
import 'add-css:./styles.css';

export default class MultiPanel extends HTMLElement {
  private buttons() {
    return Array.from(this.querySelectorAll<HTMLButtonElement>('[data-panel-toggle]'));
  }

  connectedCallback() {
    this.addEventListener('click', this.onClick);
    this.addEventListener('keydown', this.onKey);
    this.setupPanels();
    // Some renderers connect the element before inserting its children.
    if (!this.children.length) queueMicrotask(() => this.setupPanels());
  }

  private setupPanels() {
    if (!this.isConnected) return;
    this.buttons().forEach((button, i) => {
      const content = this.children[i * 2 + 1] as HTMLElement;
      button.id = 'side-toggle-' + i;
      content.id = 'side-options-' + i;
      content.classList.add(style.panelContent);
      content.setAttribute('aria-labelledby', button.id);
      button.setAttribute('aria-controls', content.id);
      this.expand(button, false);
    });
  }

  disconnectedCallback() {
    this.removeEventListener('click', this.onClick);
    this.removeEventListener('keydown', this.onKey);
  }

  private expand(button: HTMLButtonElement, open: boolean) {
    const content = this.querySelector<HTMLElement>('#' + button.getAttribute('aria-controls'));
    if (!content) return;
    if (!open && content.contains(document.activeElement)) button.focus();
    button.setAttribute('aria-expanded', String(open));
    content.toggleAttribute('inert', !open);
    content.hidden = !open;
    if (open) content.scrollIntoView({ block: 'nearest' });
  }

  private onClick = (event: MouseEvent) => {
    const button = (event.target as Element).closest<HTMLButtonElement>('[data-panel-toggle]');
    if (!button) return;
    const open = button.getAttribute('aria-expanded') !== 'true';
    for (const other of this.buttons()) {
      if (other !== button && this.hasAttribute('open-one-only')) this.expand(other, false);
    }
    this.expand(button, open);
  };

  private onKey = (event: KeyboardEvent) => {
    const buttons = this.buttons();
    const i = buttons.indexOf(event.target as HTMLButtonElement);
    if (i === -1 || event.altKey || event.ctrlKey || event.metaKey) return;
    const last = buttons.length - 1;
    const targets: Record<string, number> = {
      ArrowLeft: Math.max(0, i - 1), ArrowUp: Math.max(0, i - 1),
      ArrowRight: Math.min(last, i + 1), ArrowDown: Math.min(last, i + 1),
      Home: 0, End: last,
    };
    if (!(event.key in targets)) return;
    event.preventDefault();
    buttons[targets[event.key]].focus();
  };
}

customElements.define('multi-panel', MultiPanel);
