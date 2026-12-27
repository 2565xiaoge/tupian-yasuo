import { h, Component } from 'preact';

import { linkRef } from 'shared/prerendered-app/util';
import logo from 'data-url-text:./imgs/logo.svg';
import artworkURL from 'url:./imgs/demos/demo-artwork.jpg';
import screenURL from 'url:./imgs/demos/demo-device-screen.png';
import photoURL from 'url:./imgs/demos/demo-large-photo.jpg';
import artworkPreview from 'data-url:./imgs/demos/icon-demo-artwork.jpg';
import screenPreview from 'data-url:./imgs/demos/icon-demo-device-screen.jpg';
import photoPreview from 'data-url:./imgs/demos/icon-demo-large-photo.jpg';
import * as style from './style.css';
import type SnackBarElement from 'shared/custom-els/snack-bar';
import 'shared/custom-els/snack-bar';
import { imageAccept, isImageFile } from 'shared/image-files';

const examples = [
  {
    label: '插画',
    url: artworkURL,
    preview: artworkPreview,
    name: 'artwork.jpg',
    type: 'image/jpeg',
  },
  {
    label: '屏幕截图',
    url: screenURL,
    preview: screenPreview,
    name: 'screen.png',
    type: 'image/png',
  },
  {
    label: '摄影',
    url: photoURL,
    preview: photoPreview,
    name: 'photo.jpg',
    type: 'image/jpeg',
  },
];
interface Props {
  onFile?: (files: File[]) => void;
  showSnack?: SnackBarElement['showSnackbar'];
}
interface State {
  beforeInstallEvent?: BeforeInstallPromptEvent;
  loadingExample?: string;
  failedExample?: string;
  installing?: boolean;
}

export default class Intro extends Component<Props, State> {
  state: State = {};
  private fileInput?: HTMLInputElement;
  private exampleRequest?: AbortController;

  componentDidMount() {
    window.addEventListener(
      'beforeinstallprompt',
      this.onBeforeInstallPromptEvent,
    );
    window.addEventListener('appinstalled', this.onAppInstalled);
  }

  componentWillUnmount() {
    this.exampleRequest?.abort();
    window.removeEventListener(
      'beforeinstallprompt',
      this.onBeforeInstallPromptEvent,
    );
    window.removeEventListener('appinstalled', this.onAppInstalled);
  }

  private onFileChange = (event: Event): void => {
    const fileInput = event.target as HTMLInputElement;
    const files = fileInput.files;
    if (!files || files.length === 0) return;
    const fileList: File[] = [];
    for (let j = 0; j < files.length; j++) {
      if (isImageFile(files[j])) fileList.push(files[j]);
    }
    const skipped = files.length - fileList.length;
    this.fileInput!.value = '';
    if (skipped)
      this.props.showSnack!('已跳过非图片文件 ' + skipped + ' 个');
    if (!fileList.length) return;
    this.props.onFile!(fileList);
  };

  private onOpenClick = () => {
    this.exampleRequest?.abort();
    this.setState({ loadingExample: undefined, failedExample: undefined });
    this.fileInput!.click();
  };

  private onExampleClick = async (example: typeof examples[number]) => {
    this.exampleRequest?.abort();
    const request = new AbortController();
    this.exampleRequest = request;
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      request.abort();
    }, 30000);
    const retry = this.state.failedExample === example.name;
    const cache = Promise.resolve().then(() => navigator.serviceWorker?.controller && 'caches' in window
      ? caches.open('tupian-examples-v2') : undefined).catch(() => undefined);
    this.setState({ loadingExample: example.name, failedExample: undefined });
    try {
      const response = await fetch(example.url, { signal: request.signal, cache: retry ? 'reload' : 'default' });
      if (!response.ok || response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== example.type) throw new Error('Example unavailable');
      const data = await response.blob();
      if (request.signal.aborted || this.exampleRequest !== request) return;
      if (!data.size) throw new Error('示例图片为空');
      const image = new Image();
      const url = URL.createObjectURL(data);
      const stop = () => image.removeAttribute('src');
      request.signal.addEventListener('abort', stop);
      try {
        await new Promise<void>((resolve, reject) => {
          image.onload = () => resolve();
          image.onerror = () => reject(new Error('无法解码示例图片'));
          request.signal.addEventListener('abort', () => reject(new Error('已取消')), { once: true });
          image.src = url;
        });
        if (request.signal.aborted || this.exampleRequest !== request) return;
        if (image.decode) await image.decode();
        if (request.signal.aborted || this.exampleRequest !== request) return;
        if (!image.naturalWidth || !image.naturalHeight) throw new Error('示例尺寸无效');
      } finally {
        request.signal.removeEventListener('abort', stop);
        URL.revokeObjectURL(url);
      }
      cache?.then(store => store?.put(example.url, new Response(data, {
        headers: { 'Content-Type': example.type },
      }))).catch(() => {});
      this.props.onFile?.([
        new File([data], example.name, { type: example.type }),
      ]);
    } catch {
      if (this.exampleRequest === request && (!request.signal.aborted || timedOut)) {
        cache?.then(store => store?.delete(example.url)).catch(() => {});
        this.setState({ failedExample: example.name });
        this.props.showSnack?.('示例图片加载失败，请重试或选择自己的图片');
      }
    } finally {
      clearTimeout(timeout);
      if (this.exampleRequest === request && (!request.signal.aborted || timedOut))
        this.setState({ loadingExample: undefined });
    }
  };

  private onBeforeInstallPromptEvent = (event: BeforeInstallPromptEvent) => {
    event.preventDefault();
    this.setState({ beforeInstallEvent: event });
  };

  private onInstallClick = async () => {
    const beforeInstallEvent = this.state.beforeInstallEvent;
    if (!beforeInstallEvent) return;
    this.setState({ installing: true, beforeInstallEvent: undefined });
    try {
      await beforeInstallEvent.prompt();
      const choice = await beforeInstallEvent.userChoice;
      if (choice.outcome === 'dismissed') this.props.showSnack?.('已取消安装');
    } catch {
      this.props.showSnack?.('无法打开安装提示，请在浏览器菜单中安装');
    } finally {
      this.setState({ installing: false });
    }
  };

  private onAppInstalled = () => {
    this.setState({ beforeInstallEvent: undefined });
  };

  render({}, { beforeInstallEvent, loadingExample }: State) {
    return (
      <div class={style.intro}>
        <input
          class={style.hide}
          ref={linkRef(this, 'fileInput')}
          type="file"
          multiple
          accept={imageAccept}
          aria-label="图片文件"
          onChange={this.onFileChange}
        />
        <header class={style.header}>
          <h1 class={style.logoContainer}>
            <img class={style.logo} src={logo} alt="" width="40" height="40" />
            <span>在线图片压缩</span>
          </h1>
          {(beforeInstallEvent || this.state.installing) && (
            <button disabled={this.state.installing} class={style.installBtn} onClick={this.onInstallClick}>
              {this.state.installing ? '等待确认…' : '安装'}
            </button>
          )}
        </header>
        <main class={style.main}>
          <div class={style.workspace}>
            <div class={style.loadImg}>
              <button
                class={style.loadImgContent}
                onClick={this.onOpenClick}
                aria-label="选择图片"
                title="选择图片"
                type="button"
                aria-describedby="image-formats"
              >
                <svg class={style.sample} viewBox="0 0 196 112" aria-hidden="true">
                  <g transform="rotate(-9 96 58)">
                    <rect x="21" y="13" width="133" height="84" rx="10" fill="#79b6a3" />
                    <path d="M21 31h133" stroke="#427e72" stroke-width="3" />
                  </g>
                  <rect x="41" y="17" width="133" height="86" rx="11" fill="#fff" stroke="#273f39" stroke-width="2.5" />
                  <path d="M49 25h117v70H49z" fill="#bfe3f4" />
                  <circle cx="73" cy="44" r="11" fill="#ffb454" />
                  <path d="M49 78 86 52l21 14v29H49z" fill="#3b8878" />
                  <path d="M49 88q29-2 58-33v40H49z" fill="#194d46" />
                  <path d="M107 66h10V55h10V45h10V35h9v10h10v10h10v40h-59z" fill="#498b80" />
                  <path d="M107 55h10v10h10v10h20V65h19v30h-59z" fill="#20544f" />
                  <path d="M107 10v101" stroke="#fff" stroke-width="4" />
                  <circle cx="107" cy="64" r="13" fill="#b62153" stroke="white" stroke-width="2" />
                  <path d="m103 60-4 4 4 4m8-8 4 4-4 4" fill="none" stroke="white" stroke-width="2" />
                </svg>
                <span class={style.loadBtn}>
                  <svg
                    viewBox="0 0 24 24"
                    class={style.loadIcon}
                    aria-hidden="true"
                  >
                    <path d="M19 7v3h-2V7h-3V5h3V2h2v3h3v2h-3zm-3 4V8h-3V5H5a2 2 0 00-2 2v12c0 1.1.9 2 2 2h12a2 2 0 002-2v-8h-3zM5 19l3-4 2 3 3-4 4 5H5z" />
                  </svg>
                  <span>选择图片</span>
                </span>
                <span id="image-formats" class={style.formats}>
                  <strong>可多选或拖入，选多张后进入批量队列</strong>
                  常用格式 JPEG、PNG、WebP、GIF、AVIF、SVG<br />
                  也可尝试 JPEG XL、QOI 和 WebP v2
                </span>
              </button>
            </div>
            <p class={style.privacy}>
              <svg viewBox="0 0 24 24" aria-hidden="true" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2">
                <rect x="5" y="10" width="14" height="11" rx="2" />
                <path d="M8 10V7a4 4 0 0 1 8 0v3m-4 4v3" />
              </svg>
              图片仅在本机处理，不会上传
            </p>
            <section class={style.examples} aria-labelledby="example-title">
              <h2 id="example-title">试用示例图片</h2>
              <div class={style.exampleList}>
                {examples.map((example) => (
                  <button
                    key={example.name}
                    class={style.exampleBtn}
                    type="button"
                    onClick={() => this.onExampleClick(example)}
                    disabled={!!loadingExample}
                    aria-label={`压缩${example.label}示例`}
                    aria-busy={loadingExample === example.name}
                  >
                    <img
                      src={example.preview}
                      alt=""
                      width="200"
                      height="200"
                    />
                    <span>
                      {loadingExample === example.name
                        ? '加载中'
                        : this.state.failedExample === example.name ? '重试' + example.label : example.label}
                    </span>
                  </button>
                ))}
              </div>
              {loadingExample && <button class={style.installBtn} onClick={() => {
                this.exampleRequest?.abort();
                this.setState({ loadingExample: undefined });
              }}>取消加载</button>}
              <span class={style.srOnly} role="status">
                {loadingExample ? '正在加载示例图片' : this.state.failedExample ? '示例加载失败，可重试' : ''}
              </span>
            </section>
          </div>
        </main>
      </div>
    );
  }
}
