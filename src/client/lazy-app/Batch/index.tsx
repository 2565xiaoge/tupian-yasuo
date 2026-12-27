import { h, Component } from 'preact';
import * as style from './style.css';
import 'add-css:./style.css';
import type SnackBarElement from 'shared/custom-els/snack-bar';
import { verifyCodecs } from '../util/verify-codecs';
import { checkSize, withFileBudget } from '../util/size';
import { imageAccept, isImageFile, isSvg, frameHint, splitFilename } from 'shared/image-files';
import { AddIcon, Arrow, DownloadIcon, ExpandIcon, RemoveIcon } from '../icons';
import { encoderMap, EncoderType } from '../feature-meta';
import { assertSignal, blobToImg } from '../util';
import { decodeImage, processSvg } from '../util/image';
import {
  builtinResize,
  drawableToImageData,
  flattenAlpha,
} from '../util/canvas';
import WorkerBridge from '../worker-bridge';
import prettyBytes from '../Compress/Results/pretty-bytes';
import { createZip, volumes } from './zip';

interface Props {
  files: File[];
  showSnack: SnackBarElement['showSnackbar'];
  onBack: () => void;
  /** Keep the original file list in sync for history navigation. */
  onFilesChange(files: File[]): void;
  onBusyChange?: (busy: boolean) => void;
}

interface BatchItem {
  id: number;
  file: File;
  /** undefined: thumbnail pending, '': no preview available. */
  previewUrl?: string;
  compressed?: File;
  settingsKey?: string;
  dimensions?: string;
  stale?: boolean;
  keptOriginal?: boolean;
  processing: boolean;
  error?: string;
  downloadUrl?: string;
}

type OutputFormat = 'image/jpeg' | 'image/webp' | 'image/png';
type ResizeMode = 'longEdge' | 'width';

interface BatchSettings {
  format: OutputFormat;
  quality: number;
  maxSize: number;
  useResize: boolean;
  resizeMode: ResizeMode;
  keepOriginal: boolean;
}

interface State extends BatchSettings {
  items: BatchItem[];
  processing: boolean;
  packaging: boolean;
  archiveProgress: number;
  archives?: { url: string; name: string }[];
  saveFailed?: boolean;
  archiveError?: string;
  cancelStage?: string;
  sizeDraft?: string;
  showSettings: boolean;
  cancelled: boolean;
}

type CompressScope = 'all' | 'pending' | number[];

const encoders: Record<OutputFormat, EncoderType> = {
  'image/jpeg': 'mozJPEG',
  'image/webp': 'webP',
  'image/png': 'oxiPNG',
};
const formatExts: Record<OutputFormat, string> = {
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/png': '.png',
};
const settingsKey = 'batchSettings';
const thumbWidth = 112;
const maxSizeLimit = 10000;

const defaultSettings: BatchSettings = {
  format: 'image/webp',
  quality: encoderMap.webP.meta.defaultOptions.quality,
  maxSize: 1920,
  useResize: false,
  resizeMode: 'longEdge',
  keepOriginal: false,
};

function validSize(value: number): boolean {
  return Number.isInteger(value) && value >= 1 && value <= maxSizeLimit;
}

function loadSettings(): BatchSettings {
  const result = { ...defaultSettings };
  try {
    if (typeof localStorage === 'undefined') return result;
    const raw = localStorage.getItem(settingsKey);
    if (!raw) return result;
    const saved = JSON.parse(raw);
    if (!saved || typeof saved !== 'object') return result;
    if (Object.prototype.hasOwnProperty.call(encoders, saved.format))
      result.format = saved.format;
    if (
      Number.isInteger(saved.quality) &&
      saved.quality >= 1 &&
      saved.quality <= 100
    )
      result.quality = saved.quality;
    if (validSize(saved.maxSize)) result.maxSize = saved.maxSize;
    if (typeof saved.useResize === 'boolean')
      result.useResize = saved.useResize;
    if (saved.resizeMode === 'width' || saved.resizeMode === 'longEdge')
      result.resizeMode = saved.resizeMode;
    if (typeof saved.keepOriginal === 'boolean')
      result.keepOriginal = saved.keepOriginal;
  } catch {
    // Unreadable or corrupt storage falls back to built-in defaults.
  }
  return result;
}

function fingerprint(s: BatchSettings) {
  return JSON.stringify([s.format, s.format === 'image/png' ? null : s.quality,
    s.useResize ? [s.maxSize, s.resizeMode] : null, s.keepOriginal]);
}

function pickSettings(source: BatchSettings): BatchSettings {
  const { format, quality, maxSize, useResize, resizeMode, keepOriginal } =
    source;
  return { format, quality, maxSize, useResize, resizeMode, keepOriginal };
}

/** Output dimensions, or undefined when no resize is needed. */
function targetSize(
  width: number,
  height: number,
  settings: BatchSettings,
): { width: number; height: number } | undefined {
  if (!settings.useResize) return;
  const edge =
    settings.resizeMode === 'width' ? width : Math.max(width, height);
  if (edge <= settings.maxSize) return;
  const scale = settings.maxSize / edge;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** Parallel encoders: half the cores, 1–2, reduced on low-memory devices. */
function defaultConcurrency(): number {
  if (typeof navigator === 'undefined') return 1;
  const cores = navigator.hardwareConcurrency || 2;
  let limit = Math.max(1, Math.min(2, Math.floor(cores / 2)));
  const memory = (navigator as any).deviceMemory as number | undefined;
  if (memory && memory <= 4) limit = 1;
  return limit;
}

function canMakeThumbnails(): boolean {
  return (
    typeof document !== 'undefined' && typeof document.createElement === 'function'
  );
}

async function makeThumbnail(file: File, signal: AbortSignal): Promise<Blob> {
  const bitmap = isSvg(file) ? await processSvg(signal, file) :
    typeof createImageBitmap === 'function' ? await createImageBitmap(file) : await blobToImg(file);
  const scale = Math.min(1, thumbWidth / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  try {
    assertSignal(signal);
    checkSize(bitmap.width, bitmap.height);
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('无法创建画布');
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/webp', 0.8),
    );
    if (!blob) throw new Error('缩略图生成失败');
    return blob;
  } finally {
    if ('close' in bitmap) bitmap.close();
    canvas.width = canvas.height = 1;
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error && err.message ? err.message : '处理失败';
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

function archiveFileName(date: Date): string {
  return `compressed-images-${date.getFullYear()}${pad(
    date.getMonth() + 1,
  )}${pad(date.getDate())}-${pad(date.getHours())}${pad(
    date.getMinutes(),
  )}${pad(date.getSeconds())}.zip`;
}

function sizeLabel(size: number) {
  const pretty = prettyBytes(size);
  return `${pretty.value} ${pretty.unit}`;
}

export default class Batch extends Component<Props, State> {
  private positions = new Map<number, number>();
  private pendingThumbs = new Map<number, string>();
  private thumbFrame = 0;
  private saveTimer = 0;
  private nextId = 0;
  private controller = new AbortController();
  private mounted = true;
  private fileInput?: HTMLInputElement;
  private readonly concurrency = defaultConcurrency();
  private readonly bridges: WorkerBridge[] = Array.from(
    { length: this.concurrency },
    () => new WorkerBridge(),
  );
  /** Every object URL this component owns, so none can leak. */
  private readonly urls = new Set<string>();
  private thumbQueue = new Set<number>();
  private visible = new Set<number>();
  private visibility?: IntersectionObserver;
  private thumbsRunning = false;
  private previews = new AbortController();
  private lastBusy = false;

  state: State = {
    ...loadSettings(),
    items: this.createItems(this.props.files),
    processing: false,
    packaging: false,
    archiveProgress: 0,
    showSettings: false,
    cancelled: false,
  };

  private indexItems() {
    this.positions = new Map(this.state.items.map((item, i) => [item.id, i]));
  }

  componentDidMount() {
    this.indexItems();
    if (typeof IntersectionObserver !== 'undefined') {
      this.visibility = new IntersectionObserver(entries => {
        for (const entry of entries) {
          const id = Number((entry.target as HTMLElement).dataset.item);
          if (entry.isIntersecting) this.visible.add(id);
          else this.visible.delete(id);
        }
      }, { rootMargin: '200px' });
      this.observeItems();
    }
    import('../sw-bridge')
      .then(({ mainAppLoaded }) => mainAppLoaded(verifyCodecs))
      .catch(() => {});
  }

  private observeItems() {
    if (!this.visibility) return;
    this.visibility.disconnect();
    this.visible.clear();
    (this.base as HTMLElement).querySelectorAll('[data-item]').forEach(el => this.visibility!.observe(el));
  }

  componentDidUpdate(_: Props, prev: State) {
    if (prev.items.length !== this.state.items.length ||
        prev.items[0]?.id !== this.state.items[0]?.id) {
      this.indexItems();
      this.observeItems();
      this.props.onFilesChange(this.state.items.map(item => item.file));
    }
    const busy = this.state.processing || this.state.packaging;
    if (busy === this.lastBusy) return;
    this.lastBusy = busy;
    if (this.props.onBusyChange) this.props.onBusyChange(busy);
  }

  componentWillReceiveProps(next: Props) {
    if (next.files === this.props.files) return;
    this.controller.abort();
    this.previews.abort();
    this.previews = new AbortController();
    this.revokeAll();
    this.pendingThumbs.clear();
    this.thumbQueue.clear();
    this.setState({
      items: this.createItems(next.files),
      processing: false,
      packaging: false,
      archives: undefined, archiveError: undefined,
      cancelled: false,
    });
  }

  componentWillUnmount() {
    this.mounted = false;
    this.previews.abort();
    this.controller.abort();
    this.bridges.forEach(bridge => bridge.dispose());
    this.visibility?.disconnect();
    clearTimeout(this.saveTimer);
    if (this.saveTimer) this.persist();
    cancelAnimationFrame(this.thumbFrame);
    this.thumbQueue.clear();
    this.revokeAll();
    if (this.lastBusy && this.props.onBusyChange)
      this.props.onBusyChange(false);
  }

  private createUrl(blob: Blob): string {
    const url = URL.createObjectURL(blob);
    this.urls.add(url);
    return url;
  }

  private revokeUrl(url?: string) {
    if (!url) return;
    URL.revokeObjectURL(url);
    this.urls.delete(url);
  }

  private revokeAll() {
    for (const url of this.urls) URL.revokeObjectURL(url);
    this.urls.clear();
  }

  private createItems(files: File[]): BatchItem[] {
    const thumbnails = canMakeThumbnails();
    const items: BatchItem[] = files.map((file) => ({
      id: this.nextId++,
      file,
      previewUrl: thumbnails ? undefined : '',
      processing: false,
    }));
    if (thumbnails) {
      for (const item of items)
        if (item.previewUrl === undefined) this.thumbQueue.add(item.id);
      setTimeout(() => this.runThumbnails(), 0);
    }
    return items;
  }

  /** Small thumbnails are generated one at a time to bound memory. */
  private async runThumbnails() {
    if (this.thumbsRunning) return;
    this.thumbsRunning = true;
    try {
      while (this.mounted && this.thumbQueue.size) {
        const id = Array.from(this.visible).find(key => this.thumbQueue.has(key)) ??
          this.thumbQueue.values().next().value!;
        this.thumbQueue.delete(id);
        const item = this.state.items[this.positions.get(id) ?? -1];
        if (!item || item.previewUrl !== undefined) continue;
        let url = '';
        try {
          const { signal } = this.previews;
          const preview = await withFileBudget(item.file, signal, () => makeThumbnail(item.file, signal));
          if (signal.aborted) continue;
          url = this.createUrl(preview);
        } catch {
          // Undecodable input keeps the neutral placeholder.
        }
        if (!this.mounted) {
          this.revokeUrl(url);
          return;
        }
        this.pendingThumbs.set(id, url);
        if (!this.thumbFrame) this.thumbFrame = requestAnimationFrame(() => {
          this.thumbFrame = 0;
          const changes = this.pendingThumbs;
          this.pendingThumbs = new Map();
          changes.forEach((previewUrl, key) => this.patchItem(key, { previewUrl }, true));
        });
      }
    } finally {
      this.thumbsRunning = false;
    }
  }

  private releaseItems(items: BatchItem[]) {
    for (const item of items) {
      this.revokeUrl(item.previewUrl);
      this.revokeUrl(item.downloadUrl);
    }
  }

  private invalidateArchive() {
    this.state.archives?.forEach(entry => this.revokeUrl(entry.url));
  }

  // The array describes membership. An individual row model keeps its identity
  // between structural updates and notifies only its own view and the counters.
  private rows = new Map<number, BatchRow>();

  private patchItem(id: number, patch: Partial<BatchItem>, thumbnail = false) {
    const items = this.state.items;
    const item = items[this.positions.get(id) ?? -1];
    if (item?.id !== id) {
      this.revokeUrl(patch.downloadUrl);
      this.revokeUrl(patch.previewUrl);
      return;
    }
    if (!thumbnail && this.counted === items) this.count(item, -1);
    Object.assign(item, patch);
    this.rows.get(id)?.forceUpdate();
    if (!thumbnail) {
      if (this.counted === items) this.count(item, 1);
      this.setState({});
    }
  }

  private persist = () => {
    this.saveTimer = 0;
    const settings = pickSettings(this.state);
    if (!validSize(settings.maxSize)) return;
    try {
      localStorage.setItem(settingsKey, JSON.stringify(settings));
      if (this.mounted) this.setState({ saveFailed: false });
    } catch {
      if (this.mounted) this.setState({ saveFailed: true });
    }
  };

  private commitSize = () => {
    const { sizeDraft, maxSize } = this.state;
    if (sizeDraft === undefined || !validSize(Number(sizeDraft))) return;
    this.setState({ sizeDraft: undefined });
    if (Number(sizeDraft) !== maxSize) this.updateSettings({ maxSize: Number(sizeDraft) });
  };

  private updateSettings(patch: Partial<BatchSettings>) {
    if (this.state.processing || this.state.packaging) return;
    const next = { ...pickSettings(this.state), ...patch };
    if (!next.useResize) this.setState({ sizeDraft: undefined });
    if (!validSize(next.maxSize)) return;
    const key = fingerprint(next);
    if (key !== fingerprint(this.state)) {
      this.invalidateArchive();
      this.setState(state => ({
        ...next, archives: undefined, archiveError: undefined, cancelled: false,
        items: state.items.map(item => {
          if (!item.compressed || item.settingsKey === key) return item;
          this.revokeUrl(item.downloadUrl);
          return { ...item, stale: true, compressed: undefined, downloadUrl: undefined,
            keptOriginal: false, dimensions: undefined };
        }),
      }));
    } else this.setState(next);
    clearTimeout(this.saveTimer);
    this.saveTimer = validSize(next.maxSize) ? window.setTimeout(this.persist, 300) : 0;
  }

  private async resizeData(
    data: ImageData,
    size: { width: number; height: number },
    signal: AbortSignal,
    bridge: WorkerBridge,
  ): Promise<ImageData> {
    // Same Lanczos3 resampler as the single-image editor; canvas as fallback.
    const workerResize = (bridge as any).resize;
    if (typeof workerResize === 'function') {
      try {
        return await workerResize.call(bridge, signal, data, {
          width: size.width,
          height: size.height,
          method: 'lanczos3',
          fitMethod: 'stretch',
          premultiply: true,
          linearRGB: true,
        });
      } catch {
        assertSignal(signal);
      }
    }
    return builtinResize(
      data,
      0,
      0,
      data.width,
      data.height,
      size.width,
      size.height,
      'high',
    );
  }

  private async compressFile(
    file: File,
    signal: AbortSignal,
    settings: BatchSettings,
    bridge: WorkerBridge = this.bridges[0],
  ) {
    let data = isSvg(file)
      ? drawableToImageData(await processSvg(signal, file))
      : await decodeImage(signal, file, bridge);
    assertSignal(signal);
    checkSize(data.width, data.height);
    const size = targetSize(data.width, data.height, settings);
    if (size) data = await this.resizeData(data, size, signal, bridge);
    assertSignal(signal);
    if (settings.format === 'image/jpeg') data = flattenAlpha(data, '#ffffff');
    assertSignal(signal);
    const encoder = encoderMap[encoders[settings.format]];
    const options =
      settings.format === 'image/png'
        ? encoder.meta.defaultOptions
        : { ...encoder.meta.defaultOptions, quality: settings.quality };
    const output = await encoder.encode(signal, bridge, data, options as any);
    assertSignal(signal);
    const name =
      (file.name.replace(/\.[^.]+$/, '') || 'image') +
      formatExts[settings.format];
    const result = new File([output], name, { type: encoder.meta.mimeType });
    // Never hand back a bigger file when the user asked to keep originals.
    if (settings.keepOriginal && !size && result.size >= file.size)
      return { compressed: file, dimensions: data.width + ' × ' + data.height };
    return { compressed: result, dimensions: data.width + ' × ' + data.height };
  }

  private onCompressAll = () => this.compress('all');

  private onCompressPending = () => this.compress('pending');

  private retryItem = (id: number) => this.compress([id]);

  private async compress(scope: CompressScope) {
    const state = this.state;
    if (state.processing || state.packaging || !state.items.length) return;
    if (state.useResize && state.sizeDraft !== undefined && validSize(Number(state.sizeDraft))) {
      this.commitSize();
      this.setState({}, () => this.compress(scope));
      return;
    }
    if (state.useResize && (state.sizeDraft !== undefined || !validSize(state.maxSize))) {
      this.setState({ showSettings: true }, () => {
        const input = document.getElementById('batch-size');
        input?.focus();
        input?.scrollIntoView({ block: 'nearest' });
      });
      return;
    }
    const targets = state.items.filter((item) =>
      scope === 'all'
        ? true
        : scope === 'pending'
        ? !item.compressed
        : scope.includes(item.id),
    );
    if (!targets.length) return;
    this.controller.abort();
    this.controller = new AbortController();
    const { signal } = this.controller;
    const settings = pickSettings(state);
    const ids = new Set(targets.map((item) => item.id));
    this.invalidateArchive();
    for (const item of targets) this.revokeUrl(item.downloadUrl);
    await new Promise<void>(resolve => this.setState((current) => ({
      items: current.items.map((item) =>
        ids.has(item.id)
          ? {
              ...item,
              compressed: undefined,
              keptOriginal: undefined,
              downloadUrl: undefined,
              error: undefined,
              processing: false,
            }
          : item,
      ),
      processing: true,
      cancelled: false,
      archives: undefined, archiveError: undefined,
    }), resolve));
    if (signal.aborted || !this.mounted) return;

    const queue = targets;
    let success = 0;
    let cursor = 0;
    const run = async (bridge: WorkerBridge) => {
      while (cursor < queue.length) {
        if (signal.aborted || !this.mounted) return;
        const { id, file } = queue[cursor++];
        this.patchItem(id, { processing: true });
        try {
          const { compressed, dimensions } = await withFileBudget(file, signal, () =>
            this.compressFile(file, signal, settings, bridge),
          );
          assertSignal(signal);
          if (!this.mounted) return;
          success++;
          this.patchItem(id, {
            compressed, dimensions, stale: false, settingsKey: fingerprint(settings),
            keptOriginal: compressed === file,
            processing: false,
            downloadUrl: this.createUrl(compressed),
          });
        } catch (err) {
          if (signal.aborted || !this.mounted) return;
          console.warn('Batch item failed:', file.name, err);
          this.patchItem(id, { processing: false, error: errorMessage(err) });
        }
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    };
    const lanes = this.bridges.slice(
      0,
      settings.format === 'image/png' || targets.some(item => item.file.size > 4000000)
        ? 1 : Math.min(this.bridges.length, queue.length),
    );
    await Promise.all(lanes.map(run));
    if (signal.aborted || !this.mounted) return;
    this.setState({ processing: false });
    this.props.showSnack(
      `批量压缩完成：成功 ${success}/${targets.length} 张`,
      { timeout: 5000 },
    );
  }

  private onCancel = () => {
    this.controller.abort();
    this.setState((state) => ({
      processing: false,
      packaging: false,
      cancelled: true,
      cancelStage: state.packaging ? '打包' : '压缩',
      items: state.items.map((item) =>
        item.processing ? { ...item, processing: false } : item,
      ),
    }));
  };

  private onAddFiles = (event: Event) => {
    if (this.state.processing || this.state.packaging) return;
    const input = event.target as HTMLInputElement;
    const selected = Array.from(input.files || []);
    input.value = '';
    const files = selected.filter(isImageFile);
    if (files.length !== selected.length)
      this.props.showSnack('已跳过非图片文件 ' + (selected.length - files.length) + ' 个');
    if (!files.length) return;
    this.append(files);
  };

  append(files: File[]) {
    if (this.state.processing || this.state.packaging) return;
    this.invalidateArchive();
    const added = this.createItems(files);
    this.setState((state) => ({
      items: [...state.items, ...added],
      archives: undefined, archiveError: undefined,
      cancelled: false,
    }));
  };

  private removeItem = (id: number) => {
    if (this.state.processing || this.state.packaging) return;
    const item = this.state.items.find((entry) => entry.id === id);
    if (!item) return;
    this.thumbQueue.delete(id);
    this.releaseItems([item]);
    this.invalidateArchive();
    this.setState((state) => ({
      cancelled: false,
      items: state.items.filter((entry) => entry.id !== id),
      archives: undefined, archiveError: undefined,
    }));
  };

  private previewFailed = (item: BatchItem) => {
    this.revokeUrl(item.previewUrl);
    this.patchItem(item.id, { previewUrl: '' }, true);
  };

  private prepareDownload = async () => {
    if (this.state.processing || this.state.packaging) return;
    const { sizeDraft, useResize, maxSize } = this.state;
    if (useResize && sizeDraft !== undefined && Number(sizeDraft) !== maxSize) return;
    const key = fingerprint(this.state);
    const files = this.state.items.flatMap((item) =>
      item.compressed && item.settingsKey === key ? [item.compressed] : [],
    );
    if (!files.length) return;
    this.controller.abort();
    this.controller = new AbortController();
    const { signal } = this.controller;
    this.setState({ packaging: true, archiveError: undefined, archiveProgress: 0, cancelled: false });
    const archives: { url: string; name: string }[] = [];
    try {
      const now = new Date();
      const groups = volumes(files);
      const bytes = (entries: File[]) => entries.reduce((sum, file) => sum + file.size, 0);
      const total = bytes(files);
      let done = 0;
      for (const [i, group] of groups.entries()) {
        const weight = total ? bytes(group) : group.length;
        const archive = await createZip(group, signal, fraction => {
          if (!signal.aborted && this.mounted)
            this.setState({ archiveProgress: (done + weight * fraction) / (total || files.length) });
        }, now, this.bridges[0]);
        done += weight;
        assertSignal(signal);
        const name = archiveFileName(now).replace('.zip', groups.length > 1 ? '-' + (i + 1) + '.zip' : '.zip');
        archives.push({ url: this.createUrl(archive), name });
      }
      this.invalidateArchive();
      this.setState({ archives, packaging: false });
    } catch (err) {
      archives.forEach(entry => this.revokeUrl(entry.url));
      if (signal.aborted || !this.mounted) return;
      this.setState({ packaging: false, archiveError: errorMessage(err) });
    }
  };

  private counted?: BatchItem[];
  private totals = { success: 0, failures: 0, running: 0, stale: 0, originalSize: 0, outputSize: 0 };

  private count(item: BatchItem, delta: number) {
    const totals = this.totals;
    if (item.compressed) {
      totals.success += delta;
      totals.originalSize += item.file.size * delta;
      totals.outputSize += item.compressed.size * delta;
    } else if (item.error) totals.failures += delta;
    else if (item.processing) totals.running += delta;
    else if (item.stale) totals.stale += delta;
  }

  private summary(items: BatchItem[]) {
    if (this.counted !== items) {
      this.totals = { success: 0, failures: 0, running: 0, stale: 0, originalSize: 0, outputSize: 0 };
      for (const item of items) this.count(item, 1);
      this.counted = items;
    }
    return this.totals;
  }

  render({ onBack }: Props, state: State) {
    const {
      items,
      format,
      quality,
      maxSize,
      useResize,
      resizeMode,
      keepOriginal,
      processing,
      packaging,
      showSettings,
      archives,
    } = state;
    const { success, failures, running, stale, originalSize, outputSize } = this.summary(items);
    const completed = success + failures;
    const pending = items.length - success;
    const sizeValue = state.sizeDraft ?? String(maxSize);
    const sizeValid = validSize(Number(sizeValue));
    const draftPending = useResize && Number(sizeValue) !== maxSize;
    const saved = originalSize ? Math.round((1 - outputSize / originalSize) * 100) : 0;
    const busy = processing || packaging;
    return (
      <section class={style.batch}>
        <header class={style.header}>
          <button
            class={style.backBtn}
            onClick={onBack}
            title="返回"
            aria-label="返回"
          >
            <Arrow />
          </button>
          <h1>批量压缩</h1>
          <span class={style.count}>{items.length} 张</span>
          <button
            class={style.settingsToggle}
            onClick={() => this.setState({ showSettings: !showSettings })}
            aria-expanded={showSettings}
            aria-controls="batch-settings"
            aria-label="压缩设置"
            title="压缩设置"
          >
            <ExpandIcon />
            <span class={style.buttonLabel}>设置</span>
          </button>
          <button
            class={style.addBtn}
            onClick={() => this.fileInput!.click()}
            disabled={busy}
            title="添加图片"
            aria-label="添加图片"
          >
            <AddIcon />
            <span class={style.buttonLabel}>添加图片</span>
          </button>
          <input
            class={style.hidden}
            type="file"
            multiple
            accept={imageAccept}
            ref={(input) => {
              this.fileInput = input || undefined;
            }}
            onChange={this.onAddFiles}
          />
        </header>
        <div class={style.workspace}>
          <aside
            id="batch-settings"
            class={`${style.controls} ${showSettings ? style.open : ''}`}
          >
            <h2>压缩设置</h2>
            <label class={style.settingItem}>
              <span>输出格式</span>
              <select
                value={format}
                onChange={(event) =>
                  this.updateSettings({
                    format: (event.target as HTMLSelectElement)
                      .value as OutputFormat,
                  })
                }
                disabled={busy}
              >
                <option value="image/jpeg">JPEG</option>
                <option value="image/webp">WebP</option>
                <option value="image/png">PNG</option>
              </select>
            </label>
            <label class={style.settingItem}>
              <span>
                质量 <strong>{format === 'image/png' ? '无损，不适用' : quality + '%'}</strong>
              </span>
              <input
                type="range"
                min="1"
                max="100"
                value={quality}
                disabled={busy || format === 'image/png'}
                onInput={(event) =>
                  this.updateSettings({
                    quality: (event.target as HTMLInputElement).valueAsNumber,
                  })
                }
              />
            </label>
            <label class={style.toggleLabel}>
              <input
                type="checkbox"
                checked={useResize}
                disabled={busy}
                onChange={() => this.updateSettings({ useResize: !useResize })}
              />
              限制最大尺寸
            </label>
            {useResize && (
              <div class={style.resizeGroup}>
                <div
                  class={style.radioGroup}
                  role="radiogroup"
                  aria-label="限制方式"
                >
                  <label>
                    <input
                      type="radio"
                      name="batch-resize-mode"
                      checked={resizeMode === 'longEdge'}
                      disabled={busy}
                      onChange={() =>
                        this.updateSettings({ resizeMode: 'longEdge' })
                      }
                    />
                    按长边
                  </label>
                  <label>
                    <input
                      type="radio"
                      name="batch-resize-mode"
                      checked={resizeMode === 'width'}
                      disabled={busy}
                      onChange={() =>
                        this.updateSettings({ resizeMode: 'width' })
                      }
                    />
                    按宽度
                  </label>
                </div>
                <label class={style.settingItem}>
                  <span>
                    {resizeMode === 'width' ? '最大宽度' : '最长边'} / px
                  </span>
                  <input
                    id="batch-size"
                    aria-invalid={!sizeValid}
                    aria-describedby="size-help"
                    type="number"
                    min="1"
                    max={String(maxSizeLimit)}
                    step="1"
                    value={sizeValue}
                    disabled={busy}
                    inputMode="numeric"
                    onInput={event => this.setState({ sizeDraft: (event.target as HTMLInputElement).value })}
                    onBlur={this.commitSize}
                    onKeyDown={event => {
                      if (event.key === 'Enter') (event.target as HTMLInputElement).blur();
                      if (event.key === 'Escape') this.setState({ sizeDraft: undefined });
                    }}
                  />
                </label>
                <small id="size-help" role="status">{!sizeValid ? '请输入 1 到 10000 的整数，按 Esc 恢复' : draftPending ? '离开输入框后应用新尺寸，需重新压缩' : ''}</small>
              </div>
            )}
            <label class={style.toggleLabel}>
              <input
                type="checkbox"
                checked={keepOriginal}
                disabled={busy}
                onChange={() =>
                  this.updateSettings({ keepOriginal: !keepOriginal })
                }
              />
              仅未缩放且体积未减小时保留原图
            </label>
            <p class={style.hint}>
              保留原文件时格式不变。需要统一格式请关闭此项。
            </p>
            <p class={style.hint} role="status">
              最多 {format === 'image/png' ? 1 : this.concurrency} 路处理。
              {state.saveFailed ? '保存失败，设置仅本次有效。' : '有效设置自动保存在本机。'}
            </p>
          </aside>
          <main class={style.content}>
            {!showSettings && <p class={style.compact}>
              {format.slice(6).toUpperCase()} · {format === 'image/png' ? '无损' : quality + '%'}
              {useResize && (sizeValid ? ' · ' + (resizeMode === 'width' ? '宽度' : '长边') + ' ≤ ' + maxSize + ' px' : ' · 请检查尺寸')}
              {keepOriginal && ' · 允许保留原图'}
            </p>}
            {!!items.length && <div class={style.summary} role="status">
              <h2>{processing ? '压缩中' : packaging ? '打包中' : '图片队列'}</h2>
              <span>
                {state.cancelled && state.cancelStage + '已取消 · '}
                成功 {success} 张 · <span class={failures ? style.failureCount : ''}>失败 {failures} 张</span> · 处理中 {running} · 等待 {pending - failures - running}
                {stale > 0 && '（含需重压 ' + stale + ' 张）'}
              </span>
              {success > 0 && (
                <strong>
                  {sizeLabel(originalSize)} → {sizeLabel(outputSize)}
                  <span class={originalSize === outputSize ? '' : outputSize < originalSize ? style.saved : style.growth}>
                    {originalSize === outputSize ? '未变化' : saved === 0 ? (originalSize > outputSize ? '节省不足 1%' : '增大不足 1%') : saved > 0 ? `节省 ${saved}%` : `增大 ${-saved}%`}
                  </span>
                </strong>
              )}
              <progress
                class={style.progress}
                value={packaging ? state.archiveProgress : completed}
                max={packaging ? 1 : items.length}
                aria-label={packaging ? '打包进度' : '压缩进度'}
              />
            </div>}
            {items.length > 0 && <BatchList items={items} rows={this.rows} busy={busy}
              draftPending={draftPending} retryItem={this.retryItem} removeItem={this.removeItem}
              previewFailed={this.previewFailed} />}
            {!items.length && <div class={style.empty}><button class={style.secondaryBtn} onClick={() => this.fileInput!.click()}>添加图片</button> 或拖入图片继续</div>}
          </main>
        </div>
        {!!items.length && <footer class={style.actionBar}>
          {state.archiveError && <span role="alert" class={style.archiveError}>
            打包失败，{state.archiveError}。可重新生成 ZIP 或逐张下载。
          </span>}
          {busy ? (
            <button class={style.cancelBtn} onClick={this.onCancel}>
              取消{packaging ? '打包' : '压缩'}
            </button>
          ) : (
            [
              completed > 0 && pending > 0 && (
                <button
                  key="pending"
                  class={style.secondaryBtn}
                  onClick={this.onCompressPending}
                >
                  重试失败和未处理项 ({pending})
                </button>
              ),
              <button
                key="all"
                class={style.compressBtn}
                disabled={!items.length}
                onClick={this.onCompressAll}
              >
                {completed || stale ? '重新压缩' : '开始压缩'}
              </button>,
            ]
          )}
          {archives ? archives.map((entry, index) => (
            <a
              class={style.downloadBtn}
              key={entry.url}
              href={draftPending ? undefined : entry.url}
              aria-disabled={draftPending}
              download={entry.name}
            >
              <DownloadIcon />
              下载 ZIP {archives.length > 1 && (index + 1) + '/' + archives.length}
            </a>
          )) : (
            <button
              class={style.downloadBtn}
              disabled={!success || busy || draftPending}
              onClick={this.prepareDownload}
            >
              <DownloadIcon />
              {packaging
                ? `打包 ${Math.round(state.archiveProgress * 100)}%`
                : `生成 ZIP${success ? ` (${success})` : ''}`}
            </button>
          )}
        </footer>}
      </section>
    );
  }
}

interface RowProps {
  rows: Map<number, BatchRow>;
  item: BatchItem;
  busy: boolean;
  draftPending: boolean;
  retryItem(id: number): void;
  removeItem(id: number): void;
  previewFailed(item: BatchItem): void;
}

type ListProps = Omit<RowProps, 'item'> & { items: BatchItem[] };

class BatchList extends Component<ListProps> {
  shouldComponentUpdate(next: ListProps) {
    return next.items !== this.props.items || next.busy !== this.props.busy ||
      next.draftPending !== this.props.draftPending;
  }

  render({ items, ...rowProps }: ListProps) {
    return <ul class={style.itemList}>
      {items.map(item => <BatchRow key={item.id} item={item} {...rowProps} />)}
    </ul>;
  }
}

class BatchRow extends Component<RowProps> {
  componentDidMount() {
    this.props.rows.set(this.props.item.id, this);
  }

  componentWillUnmount() {
    this.props.rows.delete(this.props.item.id);
  }

  shouldComponentUpdate(next: RowProps) {
    return next.item !== this.props.item || next.busy !== this.props.busy || next.draftPending !== this.props.draftPending;
  }

  render({ item, busy, retryItem, removeItem, previewFailed }: RowProps) {
    const warning = frameHint(item.file, !!item.keptOriginal);
    const difference =
      item.compressed && item.file.size
        ? Math.round(
            (1 - item.compressed.size / item.file.size) * 100,
          )
        : 0;
    return (
      <li data-item={item.id} class={style.item}>
        {item.previewUrl ? (
          <img
            class={style.thumb}
            src={item.previewUrl}
            alt=""
            loading="lazy"
            decoding="async"
            onError={() => previewFailed(item)}
          />
        ) : (
          <span class={style.thumb}>{item.previewUrl === '' ? '无预览' : '…'}</span>
        )}
        <div class={style.info}>
          <details class={style.name}>
            <summary title={item.file.name} aria-label={item.file.name}>
              {splitFilename(item.file.name).map(part => <bdi>{part}</bdi>)}
            </summary>
            <div>{item.file.name}</div>
          </details>
          <div class={style.sizes}>
            {sizeLabel(item.file.size)}
            {item.compressed &&
              ` → ${sizeLabel(item.compressed.size)} · ${item.compressed.type.replace('image/', '').toUpperCase() || item.compressed.name.split('.').pop()} · ${item.dimensions} px`}
          </div>
          {item.keptOriginal && (
            <span class={style.note}>体积未减小，已保留原图
              {warning && '。' + warning}
            </span>
          )}
          {!item.keptOriginal && warning && (
            <span class={style.note}>{warning}</span>
          )}
          {item.error && (
            <span class={style.error} role="status">
              {item.error}
            </span>
          )}
        </div>
        <span
          class={`${style.itemStatus} ${
            item.error ? style.error : !item.compressed || item.compressed.size === item.file.size ? '' : item.compressed.size > item.file.size ? style.growth : style.saved
          }`}
        >
          {item.processing
            ? '处理中'
            : item.compressed
            ? item.compressed.size === item.file.size ? '未变化' : difference === 0 ? (item.compressed.size > item.file.size ? '+<1%' : '−<1%') : difference > 0
              ? `-${difference}%`
              : `+${-difference}%`
            : item.error
            ? '失败'
            : item.stale ? '需重压' : '待处理'}
        </span>
        <div class={style.itemActions}>
          {item.error && (
            <button
              class={style.textBtn}
              disabled={busy}
              onClick={() => retryItem(item.id)}
              aria-label={`重试 ${item.file.name}`}
            >
              重试
            </button>
          )}
          {item.compressed && (
            <a
              class={style.iconBtn}
              href={this.props.draftPending ? undefined : item.downloadUrl}
              aria-disabled={this.props.draftPending}
              download={item.compressed.name}
              title={`下载 ${item.compressed.name}`}
              aria-label={`下载 ${item.file.name}`}
            >
              <DownloadIcon />
            </a>
          )}
          <button
            class={style.iconBtn}
            disabled={busy}
            onClick={() => removeItem(item.id)}
            title="移除图片"
            aria-label={`移除 ${item.file.name}`}
          >
            <RemoveIcon />
          </button>
        </div>
      </li>
    );
  }
}
