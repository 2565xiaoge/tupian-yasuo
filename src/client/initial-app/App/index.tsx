import type { FileDropEvent } from 'file-drop-element';
import type SnackBarElement from 'shared/custom-els/snack-bar';
import type { SnackOptions } from 'shared/custom-els/snack-bar';

import { h, Component } from 'preact';

import { linkRef } from 'shared/prerendered-app/util';
import * as style from './style.css';
import 'add-css:./style.css';
import 'file-drop-element';
import { chooseQueueAction } from './queue-dialog';
import 'shared/custom-els/snack-bar';
import Intro from 'shared/prerendered-app/Intro';
import { isImageFile } from 'shared/image-files';
import type BatchEditor from 'client/lazy-app/Batch';
import 'shared/custom-els/loading-spinner';

const ROUTE_EDITOR = '/editor';

interface Props {}

interface State {
  awaitingShareTarget: boolean;
  files: File[];
  isEditorOpen: boolean;
  Compress?: typeof import('client/lazy-app/Compress').default;
  Batch?: typeof import('client/lazy-app/Batch').default;
  compressError?: string;
  batchError?: string;
}

export default class App extends Component<Props, State> {
  state: State = {
    awaitingShareTarget: new URL(location.href).searchParams.has(
      'share-target',
    ),
    isEditorOpen: false,
    files: [],
    Compress: undefined,
    Batch: undefined,
  };

  snackbar?: SnackBarElement;
  /** True while the batch view is compressing or packaging. */
  private batchBusy = false;

  private share = new AbortController();
  private batch?: BatchEditor;
  private queue?: File[];
  private generation = 0;
  private deciding = false;

  componentDidMount() {
    const token = new URL(location.href).searchParams.get('share-target');
    const { signal } = this.share;
    import('client/lazy-app/sw-bridge').then(async ({ offliner, getSharedImages }) => {
      offliner(this.showSnack, () => !this.state.isEditorOpen && !this.state.awaitingShareTarget)
        .catch(() => this.showSnack('离线缓存暂时不可用'));
      if (token === null || signal.aborted) return;
      const files = await getSharedImages(token, signal);
      if (signal.aborted) return;
      this.accept(files);
    }).catch(() => {
      if (signal.aborted) return;
      if (token !== null) this.cancelShare();
      this.showSnack(token === null ? '离线功能暂时不可用' : '分享已过期或未收到图片，请重新选择');
    });
    window.addEventListener('popstate', this.onPopState);
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('beforeunload', this.beforeUnload);
  }

  private cancelShare = () => {
    this.share.abort();
    history.replaceState(null, '', '/');
    this.setState({ awaitingShareTarget: false }, this.focusHome);
  };

  private focusHome = () => {
    document.querySelector<HTMLButtonElement>('button[aria-label="选择图片"]')?.focus();
  };

  private beforeUnload = (event: BeforeUnloadEvent) => {
    if (!this.state.isEditorOpen || !this.batch || !this.queue?.length) return;
    event.preventDefault();
    event.returnValue = '';
  };

  private load = async () => {
    const id = ++this.generation;
    const many = !!this.queue;
    this.setState({ batchError: undefined, compressError: undefined });
    try {
      if (many) {
        const module = await import('client/lazy-app/Batch');
        if (id === this.generation) this.setState({ Batch: module.default });
      } else {
        const module = await import('client/lazy-app/Compress');
        if (id === this.generation) this.setState({ Compress: module.default });
      }
    } catch {
      if (id !== this.generation) return;
      const message = '编辑器加载失败。图片仍在本页，请检查网络后重试。';
      this.setState({ batchError: message, compressError: message }, () => {
        document.getElementById('retry-editor')?.focus();
      });
    }
  };

  componentWillUnmount() {
    this.share.abort();
    ++this.generation;
    window.removeEventListener('beforeunload', this.beforeUnload);
    window.removeEventListener('popstate', this.onPopState);
    window.removeEventListener('keydown', this.onKeyDown);
  }

  private onKeyDown = (event: KeyboardEvent) => {
    if (this.deciding || event.defaultPrevented || event.repeat) return;
    if (event.key === 'Escape' && this.state.awaitingShareTarget) return this.cancelShare();
    if (
      event.key === 'Escape' &&
      this.state.isEditorOpen &&
      !(
        event.target instanceof HTMLElement &&
        event.target.closest('input,select,textarea,[contenteditable]')
      )
    ) {
      history.back();
    }
  };

  private onFileDrop = ({ files }: FileDropEvent) => {
    if (files?.length) this.accept(Array.from(files));
  };

  private accept = async (files: File[]) => {
    if (this.deciding) return;
    if (this.batchBusy) {
      this.showSnack('正在处理图片，请先取消或等待完成后再拖入新图片');
      return;
    }
    const selected = files.filter(isImageFile);
    const skipped = files.length - selected.length;
    if (skipped) this.showSnack('已跳过非图片文件 ' + skipped + ' 个');
    if (this.state.awaitingShareTarget) this.cancelShare();
    if (!selected.length) return;
    if (this.batch && this.queue?.length) {
      this.deciding = true;
      const choice = await chooseQueueAction(this.queue.length, selected.length);
      this.deciding = false;
      if (choice === 'append') this.batch.append(selected);
      if (choice !== 'replace') return;
    } else if (this.batch) {
      this.batch.append(selected);
      return;
    }
    this.queue = selected.length > 1 ? selected : undefined;
    this.openEditor();
    this.setState({ files: selected }, this.load);
  };

  private showSnack = (
    message: string,
    options: SnackOptions = {},
  ): Promise<string> => {
    if (!this.snackbar) throw Error('Snackbar missing');
    return this.snackbar.showSnackbar(message, options);
  };

  private onBatchBusyChange = (busy: boolean) => {
    this.batchBusy = busy;
  };

  private onPopState = async () => {
    if (this.deciding) {
      if (location.pathname !== ROUTE_EDITOR) history.pushState(null, '', ROUTE_EDITOR);
      return;
    }
    if (location.pathname === ROUTE_EDITOR) {
      if (this.state.isEditorOpen) return;
      const files = this.queue || this.state.files;
      if (!files.length) {
        history.replaceState(null, '', '/');
        return;
      }
      this.setState({ files, isEditorOpen: true }, this.load);
      return;
    }
    if (this.batch && this.queue?.length) {
      this.deciding = true;
      const choice = await chooseQueueAction(this.queue.length);
      this.deciding = false;
      if (location.pathname === ROUTE_EDITOR) return;
      if (choice !== 'leave') {
        history.pushState(null, '', ROUTE_EDITOR);
        return;
      }
    }
    this.generation++;
    this.setState({ isEditorOpen: false }, this.focusHome);
  };

  private openEditor = () => {
    if (this.state.isEditorOpen) return;
    // Change path, but preserve query string.
    const editorURL = new URL(location.href);
    editorURL.pathname = ROUTE_EDITOR;
    history.pushState(null, '', editorURL.href);
    this.setState({ isEditorOpen: true });
  };

  render(
    {}: Props,
    { files, isEditorOpen, Compress, Batch, awaitingShareTarget }: State,
  ) {
    const showSpinner =
      awaitingShareTarget ||
      (isEditorOpen && (this.queue ? !Batch : !Compress));
    const loadError =
      this.queue ? this.state.batchError : this.state.compressError;

    return (
      <div class={style.app}>
        <file-drop onDragOver={(event: DragEvent) => {
          // File names are inaccessible during dragover. Omit uncertain counts.
          const items = Array.from(event.dataTransfer?.items || []).filter(item => item.kind === 'file');
          const count = items.length && items.every(item => item.type.startsWith('image/'))
            ? ' · ' + items.length + ' 张图片' : '';
          (event.currentTarget as HTMLElement).style.setProperty('--drop-caption',
            '"' + (this.batchBusy ? '请等待当前任务完成' : (this.batch ? '松开可追加或替换' : '松开以打开图片') +
              count) + '"');
        }} onfiledrop={this.onFileDrop} class={style.drop}>
          {showSpinner ? (
            loadError ? (
              <div class={style.loadError} role="alert">
                <p>{loadError}</p>
                <button id="retry-editor" onClick={this.load}>重试</button>
                <button onClick={() => history.back()}>返回选图</button>
              </div>
            ) : (
              <div class={style.loadError}>
                <loading-spinner class={style.appLoader} />
                <p role="status">{awaitingShareTarget ? '正在接收分享图片…' :
                  '正在加载编辑器 · ' + (files.length === 1 ? files[0].name : files.length + ' 张')}</p>
                <button onClick={awaitingShareTarget ? this.cancelShare : () => history.back()}>返回选图</button>
              </div>
            )
          ) : isEditorOpen ? (
            this.queue && Batch ? (
              <Batch
                ref={linkRef(this, 'batch')}
                onFilesChange={files => { this.queue = files; }}
                files={files}
                showSnack={this.showSnack}
                onBack={() => history.back()}
                onBusyChange={this.onBatchBusyChange}
              />
            ) : Compress && files.length > 0 ? (
              <Compress
                files={[files[0]]}
                showSnack={this.showSnack}
                onBack={() => history.back()}
              />
            ) : null
          ) : (
            <Intro onFile={this.accept} showSnack={this.showSnack} />
          )}
          <snack-bar ref={linkRef(this, 'snackbar')} />
        </file-drop>
      </div>
    );
  }
}
