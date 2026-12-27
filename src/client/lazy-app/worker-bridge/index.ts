import { wrap } from 'comlink';
import { BridgeMethods, methodNames } from './meta';
import workerURL from 'omt:../../../features-worker';
import type { ProcessorWorkerApi } from '../../../features-worker';
import { abortable } from '../util';

/** How long the worker should be idle before terminating. */
const workerTimeout = 10_000;

interface WorkerBridge extends BridgeMethods {}

class WorkerBridge {
  constructor(private readonly offlineProbe = false) {}

  protected _queue = Promise.resolve() as Promise<unknown>;
  /** Worker instance associated with this processor. */
  protected _worker?: Worker;
  /** Comlinked worker API. */
  protected _workerApi?: ProcessorWorkerApi;
  /** ID from setTimeout */
  protected _workerTimeout?: number;

  protected _terminateWorker() {
    if (!this._worker) return;
    this._worker.terminate();
    this._worker = undefined;
    this._workerApi = undefined;
  }

  dispose() {
    clearTimeout(this._workerTimeout);
    this._terminateWorker();
  }

  protected _startWorker() {
    const url = new URL(workerURL, location.href);
    if (this.offlineProbe) url.searchParams.set('offline-probe', '1');
    this._worker = new Worker(url.href);
    this._workerApi = wrap<ProcessorWorkerApi>(this._worker);
  }
}

for (const methodName of methodNames) {
  WorkerBridge.prototype[methodName] = function (
    this: WorkerBridge,
    signal: AbortSignal,
    ...args: any
  ) {
    this._queue = this._queue
      // Ignore any errors in the queue
      .catch(() => {})
      .then(async () => {
        if (signal.aborted) throw new DOMException('AbortError', 'AbortError');

        clearTimeout(this._workerTimeout);
        const starting = !this._worker;
        if (starting) this._startWorker();
        const worker = this._worker!;
        let timer = 0;
        let fail!: (error: Error) => void;
        const failure = new Promise<never>((_, reject) => { fail = reject; });
        const onError = () => fail(new Error('处理模块加载或通信失败，请重试'));
        const onReady = (event: MessageEvent) => {
          if (event.data !== 'processor-ready') return;
          clearTimeout(timer);
          timer = window.setTimeout(() => fail(new Error('处理超时，请缩小图片后重试')), 600000);
        };
        worker.addEventListener('error', onError);
        worker.addEventListener('messageerror', onError);
        worker.addEventListener('message', onReady);
        timer = window.setTimeout(() => fail(new Error(starting ?
          '处理模块启动超时，请检查网络后重试' : '处理超时，请缩小图片后重试')),
          starting ? 30000 : 600000);
        try {
          return await abortable(signal, Promise.race([
            failure, (this._workerApi as any)[methodName](...args),
          ]));
        } catch (err) {
          // A fresh execution context also discards failed WASM initialization promises.
          this._terminateWorker();
          throw err;
        } finally {
          clearTimeout(timer);
          worker.removeEventListener('error', onError);
          worker.removeEventListener('messageerror', onError);
          worker.removeEventListener('message', onReady);
          if (this._worker === worker)
            this._workerTimeout = window.setTimeout(() => this._terminateWorker(), workerTimeout);
        }
      });

    return this._queue;
  } as any;
}

export default WorkerBridge;
