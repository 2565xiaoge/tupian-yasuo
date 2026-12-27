import * as style from './style.css';

type Choice = 'append' | 'replace' | 'leave' | 'cancel';

interface QueueDialog extends HTMLElement {
  showModal(): void;
  close(): void;
}

function supportsModal(element: HTMLElement): element is QueueDialog {
  const dialog: Partial<QueueDialog> = element;
  return typeof dialog.showModal === 'function' && typeof dialog.close === 'function';
}

/** Use a modal so keyboard navigation stays in the decision while work continues. */
export function chooseQueueAction(count: number, incoming = 0): Promise<Choice> {
  const title = incoming ? '如何处理新拖入的 ' + incoming + ' 张图片？' : '离开批量压缩？';
  const message = '当前队列有 ' + count + ' 张图片。' +
    (incoming ? '替换会清除现有队列、压缩结果和 ZIP。' : '离开会停止处理，未下载的结果和 ZIP 将丢失。');
  const element = document.createElement('dialog');
  if (!supportsModal(element)) {
    if (incoming && confirm('将新图片追加到当前队列？取消后可选择替换。'))
      return Promise.resolve('append');
    return Promise.resolve(confirm(message + (incoming ? '确定替换？' : '确定离开？'))
      ? incoming ? 'replace' : 'leave' : 'cancel');
  }
  const dialog: QueueDialog = element;
  dialog.className = style.decision;
  const heading = document.createElement('h2');
  heading.id = 'queue-question';
  heading.textContent = title;
  const body = document.createElement('p');
  body.id = 'queue-consequence';
  body.textContent = message;
  dialog.setAttribute('aria-labelledby', heading.id);
  dialog.setAttribute('aria-describedby', body.id);
  const actions = document.createElement('div');
  dialog.append(heading, body, actions);
  return new Promise(resolve => {
    let choice: Choice = 'cancel';
    function add(label: string, action: Choice) {
      const button = document.createElement('button');
      button.textContent = label;
      button.onclick = () => {
        choice = action;
        dialog.close();
      };
      actions.append(button);
    }
    if (incoming) add('追加到队列', 'append');
    add(incoming ? '取消' : '继续处理', 'cancel');
    if (incoming) add('替换队列', 'replace');
    else add('放弃并离开', 'leave');
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(choice);
    }, { once: true });
    document.body.append(dialog);
    dialog.showModal();
  });
}
