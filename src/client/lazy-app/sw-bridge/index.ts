import type SnackBarElement from 'shared/custom-els/snack-bar';
import swUrl from 'service-worker:sw';

type Notify = SnackBarElement['showSnackbar'];
let notify: Notify | undefined;
let readyVersion: string | undefined;
let verify: (() => Promise<string[]>) | undefined;
let checking = false;
let caching: { controller: ServiceWorker; refresh: boolean } | undefined;

type CacheAction = 'check-cache' | 'cache-all' | 'refresh-codecs';
function requestCache(controller: ServiceWorker, action: CacheAction): Promise<string> {
  return new Promise((resolve, reject) => {
    const { port1, port2 } = new MessageChannel();
    const finish = (version?: string, missing = '') => {
      clearTimeout(timer);
      port1.close();
      if (version) resolve(version);
      else reject(new Error(missing ? '请检查 ' + missing : '请检查网络或存储空间'));
    };
    // A repair can wait for an 85s fill before starting its own transfers.
    const timer = window.setTimeout(() => finish(), action === 'check-cache' ? 30000 : 210000);
    port1.onmessage = ({ data }) => finish(data?.ready ? data.version : undefined, data?.missing);
    port1.onmessageerror = () => finish();
    try {
      controller.postMessage(action, [port2]);
    } catch {
      finish();
    }
  });
}

function offerRepair(controller: ServiceWorker, message: string) {
  readyVersion = undefined;
  notify?.(message, { actions: ['重试', '关闭'], timeout: 12000 })
    .then(choice => {
      if (choice === '重试' && controller === navigator.serviceWorker.controller)
        mainAppLoaded(undefined, true);
    });
}

async function offerCheck(controller: ServiceWorker, version: string) {
  const current = () => controller === navigator.serviceWorker.controller && readyVersion === version;
  const action = await notify?.('离线资源已缓存，可检查各格式是否可用', {
    actions: ['检查格式', '关闭'], timeout: 8000,
  });
  if (action !== '检查格式' || checking || !verify || !current()) return;
  checking = true;
  try {
    notify?.('正在核对离线资源并用小图检查编解码器…');
    const checkManifest = async () => {
      const checked = await requestCache(controller, 'check-cache');
      if (checked !== version) throw new Error('版本已变化，请刷新页面');
      return current();
    };
    if (!(await checkManifest())) return;
    const failed = await verify();
    if (!current() || !(await checkManifest())) return;
    if (failed.length) offerRepair(controller, '未通过检查的格式有 ' + failed.join('、'));
    else notify?.('当前版本离线资源齐全，7 种格式均通过编解码检查');
  } catch (error) {
    if (current()) offerRepair(controller, '离线检查未完成，' +
      (error instanceof Error ? error.message : '请重试'));
  } finally {
    checking = false;
  }
}

export function getSharedImages(token: string, signal: AbortSignal): Promise<File[]> {
  return new Promise((resolve, reject) => {
    const controller = navigator.serviceWorker?.controller;
    if (!token || !controller || signal.aborted) return reject(new Error('分享不存在或已过期'));
    const { port1, port2 } = new MessageChannel();
    const finish = (files?: File[]) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      port1.postMessage('received');
      port1.close();
      if (files?.length) resolve(files);
      else reject(new Error('没有收到分享图片'));
    };
    const cancel = () => finish();
    const timer = window.setTimeout(cancel, 30000);
    signal.addEventListener('abort', cancel);
    port1.onmessage = event => finish(event.data);
    port1.onmessageerror = cancel;
    try {
      controller.postMessage({ action: 'receive-share', token }, [port2]);
    } catch {
      cancel();
    }
  });
}

export async function offliner(showSnack: Notify, canReload: () => boolean) {
  notify = showSnack;
  if (!('serviceWorker' in navigator)) return;
  const sw = navigator.serviceWorker;
  let controlled = !!sw.controller;
  let approved = false;
  sw.addEventListener('controllerchange', () => {
    readyVersion = undefined;
    if (controlled && approved && canReload()) {
      location.reload();
      return;
    }
    showSnack(controlled ? '新版本已启用，当前工作已保留，完成后可刷新' : '界面已缓存');
    controlled = true;
    approved = false;
    if (verify) mainAppLoaded();
  });
  const reg = __PRODUCTION__ ? await sw.register(swUrl) : await sw.getRegistration();
  if (!reg) return;
  const offer = async () => {
    if (!reg.waiting || !sw.controller) return;
    const worker = reg.waiting;
    const action = await showSnack('有新版本可用', { actions: ['刷新', '稍后'], timeout: 15000 });
    if (action !== '刷新') return;
    if (!canReload()) {
      showSnack('请先保存工作并返回首页，再刷新更新');
      return;
    }
    if (reg.waiting !== worker) return;
    approved = true;
    worker.postMessage('skip-waiting');
  };
  const watch = () => {
    const worker = reg.installing;
    worker?.addEventListener('statechange', () => {
      if (worker.state === 'installed') offer();
    });
  };
  watch();
  reg.addEventListener('updatefound', watch);
  offer();
  window.addEventListener('online', () => { if (verify) mainAppLoaded(); });
}

export function mainAppLoaded(check?: () => Promise<string[]>, refresh = false) {
  if (check) verify = check;
  const controller = navigator.serviceWorker?.controller;
  if (!controller || (caching?.controller === controller && (!refresh || caching.refresh))) return;
  const task = { controller, refresh };
  caching = task;
  if (refresh) readyVersion = undefined;
  const current = () => caching === task && controller === navigator.serviceWorker.controller;
  requestCache(controller, refresh ? 'refresh-codecs' : 'cache-all').then(version => {
    if (!current()) return;
    if (version !== readyVersion) offerCheck(controller, version);
    readyVersion = version;
  }, error => {
    if (current()) offerRepair(controller, '离线资源尚未备齐，' + error.message);
  }).finally(() => {
    if (caching === task) caching = undefined;
  });
}
