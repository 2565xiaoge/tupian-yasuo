const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const read = (file) =>
  fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n?/g, '\n');
let compile;
try {
  const ts = require('typescript');
  compile = (source) =>
    ts.transpileModule(source, {
      compilerOptions: { target: ts.ScriptTarget.ES2020 },
    }).outputText;
} catch {
  compile = require('node:module').stripTypeScriptTypes;
}
const base = {
  File,
  Blob,
  TextEncoder,
  TextDecoder,
  Uint8Array,
  Uint32Array,
  DataView,
  AbortController,
  DOMException,
  setTimeout,
  clearTimeout,
  console,
  Error,
};
const signalCheck = (signal) => {
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
};
function context(source, bindings = {}) {
  const ctx = vm.createContext({ ...base, ...bindings });
  vm.runInContext(compile(source), ctx);
  return ctx;
}

async function main() {
  let groups = 0;
  const crcWorker = context(read('src/features/archive/worker/zipCrc.ts')
    .replace('export default ', ''));
  class WorkerBridge {
    dispose() {}
    zipCrc(signal, chunk, crc) {
      signalCheck(signal);
      assert.ok(chunk.size <= 1024 * 1024);
      return crcWorker.zipCrc(chunk, crc);
    }
  }
  const zipSource = read('src/client/lazy-app/Batch/zip.ts')
    .replace(/^import .*;\r?\n/gm, '')
    .replace(/export /g, '');
  const zipCtx = context(zipSource, { assertSignal: signalCheck, WorkerBridge });
  const files = [
    new File(['hello'], '图片.jpg'),
    new File(['second'], '图片.jpg'),
    new File([], '../empty.png'),
    new File(['case'], '图片.JPG'),
  ];
  const archive = await zipCtx.createZip(files, new AbortController().signal);
  const bytes = new Uint8Array(await archive.arrayBuffer());
  const view = new DataView(bytes.buffer);
  const names = [];
  let offset = 0;
  let index = 0;
  while (view.getUint32(offset, true) === 0x04034b50) {
    const size = view.getUint32(offset + 18, true);
    const nameLength = view.getUint16(offset + 26, true);
    assert.equal(view.getUint16(offset + 6, true), 0x800);
    names.push(
      new TextDecoder().decode(
        bytes.slice(offset + 30, offset + 30 + nameLength),
      ),
    );
    const payload = bytes.slice(
      offset + 30 + nameLength,
      offset + 30 + nameLength + size,
    );
    assert.equal(new TextDecoder().decode(payload), await files[index].text());
    if (index === 0)
      assert.equal(view.getUint32(offset + 14, true), 0x3610a686);
    offset += 30 + nameLength + size;
    index++;
  }
  assert.deepEqual(names, [
    '图片.jpg',
    '图片-2.jpg',
    '_empty.png',
    '图片-3.JPG',
  ]);
  assert.equal(view.getUint32(offset, true), 0x02014b50);
  assert.equal(view.getUint16(bytes.length - 12, true), files.length);
  assert.equal(view.getUint32(bytes.length - 6, true), offset);
  const abort = new AbortController();
  abort.abort();
  await assert.rejects(zipCtx.createZip(files, abort.signal), {
    name: 'AbortError',
  });
  await assert.rejects(
    zipCtx.createZip(Array(65536), new AbortController().signal),
    /数量/,
  );
  await assert.rejects(
    zipCtx.createZip(
      [{ name: 'huge.png', size: 0xffffffff }],
      new AbortController().signal,
    ),
    /4 GB/,
  );
  const midway = new AbortController();
  const manyChunks = new File([new Uint8Array(2 * 1024 * 1024 + 1)], 'parts.jpg');
  await assert.rejects(zipCtx.createZip([manyChunks], midway.signal, fraction => {
    assert.equal(fraction, 1024 * 1024 / manyChunks.size);
    midway.abort();
  }), { name: 'AbortError' });
  const large = { name: 'part.jpg', size: 0x80000000 };
  assert.equal(zipCtx.volumes([large, large]).length, 2);
  assert.throws(() => zipCtx.volumes([{ ...large, size: 0xffffffff }]), /单个文件/);
  const dated = await zipCtx.createZip(
    [
      new File(['a'], 'CON.png'),
      new File(['b'], 'name. .webp'),
      new File(['c'], 'trail. '),
    ],
    new AbortController().signal,
    () => {},
    new Date(2026, 10, 22, 13, 45, 30),
  );
  const datedBytes = new Uint8Array(await dated.arrayBuffer());
  const datedView = new DataView(datedBytes.buffer);
  const dosTime = (13 << 11) | (45 << 5) | 15;
  const dosDate = ((2026 - 1980) << 9) | (11 << 5) | 22;
  const datedNames = [];
  let datedOffset = 0;
  while (datedView.getUint32(datedOffset, true) === 0x04034b50) {
    assert.equal(datedView.getUint16(datedOffset + 10, true), dosTime);
    assert.equal(datedView.getUint16(datedOffset + 12, true), dosDate);
    const size = datedView.getUint32(datedOffset + 18, true);
    const nameLength = datedView.getUint16(datedOffset + 26, true);
    datedNames.push(
      new TextDecoder().decode(
        datedBytes.slice(datedOffset + 30, datedOffset + 30 + nameLength),
      ),
    );
    datedOffset += 30 + nameLength + size;
  }
  assert.equal(datedView.getUint32(datedOffset, true), 0x02014b50);
  assert.equal(datedView.getUint16(datedOffset + 12, true), dosTime);
  assert.equal(datedView.getUint16(datedOffset + 14, true), dosDate);
  assert.deepEqual(datedNames, ['_CON.png', 'name.webp', 'trail']);
  groups++;
  console.log(
    'PASS ZIP: UTF-8, duplicate names, payload, CRC, offsets, cancellation, ZIP32 limits, DOS timestamps, Windows-safe names',
  );

  const source = read('src/client/lazy-app/Batch/index.tsx');
  assert.equal(
    source.slice(source.indexOf('\n  render(')).includes('URL.createObjectURL'),
    false,
  );
  const batchCode =
    source
      .slice(source.indexOf('interface Props'), source.indexOf('\n  render('))
      .replace('export default class Batch', 'class Batch') +
    '\n}\nglobalThis.Batch = Batch;';
  let id = 0;
  const live = new Set();
  const urls = {
    createObjectURL() {
      const url = `blob:${id++}`;
      live.add(url);
      return url;
    },
    revokeObjectURL(url) {
      live.delete(url);
    },
  };
  class Component {
    constructor(props) {
      this.props = props;
    }
    setState(next, callback) {
      if (typeof next === 'function') next = next(this.state, this.props);
      if (next) this.state = { ...this.state, ...next };
      if (this.indexItems) this.indexItems();
      if (callback) callback();
    }
  }
  const encodedSettings = [];
  const encoder = (mimeType) => ({
    meta: { mimeType, defaultOptions: { quality: 90 } },
    encode: async (_signal, _bridge, data, options) => {
      encodedSettings.push({ mimeType, data, options });
      return new Uint8Array([1, 2]);
    },
  });
  const helpers = context(read('src/shared/image-files.ts').replace(/export /g, ''));
  const dimensions = context(read('src/client/lazy-app/util/size.ts')
    .replace(/^import .*;\n/gm, '').replace(/export /g, ''),
    { navigator: { deviceMemory: 4 }, inspectAnimation: helpers.inspectAnimation });
  const webp = new File([Buffer.from('524946460000000057454250565038580a00000002000000000000000000', 'hex')], 'moving.webp');
  await dimensions.estimatePixels(webp);
  assert.equal(helpers.frameHint(webp, true), '原文件保留动画');
  assert.equal(helpers.frameHint(webp, false), '转码仅导出静态画面');
  assert.throws(() => dimensions.checkSize(5000, 5000), /过大/);
  function pngHeader(width, height) {
    const header = new DataView(new ArrayBuffer(24));
    header.setUint32(0, 0x89504e47);
    header.setUint32(16, width);
    header.setUint32(20, height);
    return header.buffer;
  }
  await assert.rejects(dimensions.withFileBudget(new Blob([pngHeader(5000, 5000)]),
    new AbortController().signal, () => assert.fail('should reject before decode')), /过大/);
  const held = new AbortController();
  let releaseBudget;
  const lock = new Promise(resolve => { releaseBudget = resolve; });
  const exclusive = dimensions.withPixelBudget(held.signal, 16000000 * 6, () => lock);
  const queued = new AbortController();
  const blocked = dimensions.withPixelBudget(queued.signal, 1, () => assert.fail('cancelled task ran'));
  queued.abort();
  await assert.rejects(blocked, { name: 'AbortError' });
  releaseBudget();
  await exclusive;
  const batchBindings = {
    window: { setTimeout },
    document: { getElementById: () => null },
    cancelAnimationFrame() {},
    isSvg: helpers.isSvg,
    frameHint: helpers.frameHint,
    checkSize: dimensions.checkSize,
    volumes: zipCtx.volumes,
    createZip: zipCtx.createZip,
    Component,
    URL: urls,
    WorkerBridge,
    withFileBudget: dimensions.withFileBudget,
    assertSignal: signalCheck,
    encoderMap: {
      mozJPEG: encoder('image/jpeg'),
      webP: encoder('image/webp'),
      oxiPNG: encoder('image/png'),
    },
    decodeImage: async () => ({ width: 300, height: 1 }),
    flattenAlpha: (data) => data,
    builtinResize: (data, sx, sy, sw, sh, width, height) => ({ width, height }),
  };
  const batchCtx = context(batchCode, batchBindings);
  const batch = new batchCtx.Batch({
    files: [files[0]],
    showSnack: () => Promise.resolve(''),
    onBack() {},
  });
  assert.equal(batch.state.format, 'image/webp');
  assert.equal(batch.state.quality, 90);
  assert.equal(batch.state.useResize, false);
  batch.indexItems();
  const membership = batch.state.items;
  const counters = batch.summary(membership);
  batch.patchItem(membership[0].id, { processing: true });
  assert.equal(batch.state.items, membership);
  assert.equal(counters.running, 1);
  batch.patchItem(membership[0].id, { processing: false, error: 'bad' });
  assert.equal(counters.running, 0);
  assert.equal(counters.failures, 1);
  const { compressed: defaultOutput } = await batch.compressFile(
    files[0],
    new AbortController().signal,
    batch.state,
  );
  assert.equal(defaultOutput.type, 'image/webp');
  assert.equal(encodedSettings[0].options.quality, 90);
  assert.equal(encodedSettings[0].data.width, 300);
  assert.equal(encodedSettings[0].data.height, 1);
  batch.compressFile = async () =>
    ({ compressed: new File(['old'], 'out.jpg', { type: 'image/jpeg' }), dimensions: '300 × 1' });
  await batch.onCompressAll();
  assert.ok(batch.state.items[0].compressed);
  batch.compressFile = async () => {
    throw new Error('failure');
  };
  await batch.onCompressAll();
  assert.equal(batch.state.items[0].compressed, undefined);
  assert.equal(batch.state.items[0].downloadUrl, undefined);
  assert.equal(batch.state.items[0].error, 'failure');
  batch.compressFile = async () =>
    ({ compressed: new File(['new'], 'out.jpg', { type: 'image/jpeg' }), dimensions: '300 × 1' });
  await batch.onCompressAll();
  assert.equal(batch.state.items[0].error, undefined);
  batch.updateSettings({ useResize: true });
  await batch.onCompressAll();
  await batch.prepareDownload();
  const oldArchive = batch.state.archives[0].url;
  const oldResult = batch.state.items[0].downloadUrl;
  batch.setState({ sizeDraft: '' });
  batch.commitSize();
  await batch.onCompressAll();
  assert.equal(batch.state.showSettings, true);
  batch.setState({ sizeDraft: String(batch.state.maxSize) });
  batch.commitSize();
  assert.equal(batch.state.archives[0].url, oldArchive);
  assert.ok(live.has(oldArchive) && live.has(oldResult));
  batch.updateSettings({ format: 'image/jpeg' });
  assert.equal(batch.state.archives, undefined);
  assert.equal(live.has(oldArchive), false);
  assert.equal(batch.state.items[0].stale, true);
  assert.equal(batch.state.items[0].downloadUrl, undefined);
  const next = { ...batch.props, files: [files[1], files[2]] };
  batch.componentWillReceiveProps(next);
  batch.props = next;
  assert.equal(batch.state.items.length, 2);
  assert.equal(batch.state.items[0].file, files[1]);
  let finish, signalStart;
  const started = new Promise(resolve => { signalStart = resolve; });
  batch.compressFile = () => new Promise(resolve => {
    finish = resolve;
    signalStart();
  });
  const pending = batch.onCompressAll();
  await started;
  batch.onCancel();
  finish({ compressed: new File(['cancelled'], 'cancelled.jpg') });
  await pending;
  assert.equal(batch.state.processing, false);
  assert.equal(batch.state.items[0].compressed, undefined);
  const invalidSettings = { ...batch.state, useResize: true, maxSize: -1 };
  batch.setState(invalidSettings);
  await batch.onCompressAll();
  assert.equal(batch.state.processing, false);
  const { compressed: encoded } = await batchCtx.Batch.prototype.compressFile.call(
    batch,
    files[0],
    new AbortController().signal,
    { ...batch.state, useResize: true, maxSize: 1, format: 'image/webp' },
  );
  assert.equal(encoded.type, 'image/webp');
  assert.equal(encoded.name, '图片.webp');
  const tiny = new File(['x'], 'tiny.png', { type: 'image/png' });
  const { compressed: kept } = await batchCtx.Batch.prototype.compressFile.call(
    batch,
    tiny,
    new AbortController().signal,
    { ...batch.state, useResize: false, keepOriginal: true },
  );
  assert.equal(kept, tiny, 'larger output must keep the original');
  const { compressed: notKept } = await batchCtx.Batch.prototype.compressFile.call(
    batch,
    tiny,
    new AbortController().signal,
    { ...batch.state, useResize: false, keepOriginal: false },
  );
  assert.notEqual(notKept, tiny);
  batch.componentWillUnmount();
  assert.equal(live.size, 0);
  const longEdge = { useResize: true, resizeMode: 'longEdge', maxSize: 1000 };
  assert.deepEqual(
    { ...batchCtx.targetSize(3000, 8000, longEdge) },
    { width: 375, height: 1000 },
  );
  assert.deepEqual(
    { ...batchCtx.targetSize(3000, 8000, { ...longEdge, resizeMode: 'width' }) },
    { width: 1000, height: 2667 },
  );
  assert.equal(batchCtx.targetSize(800, 600, longEdge), undefined);
  assert.equal(
    batchCtx.targetSize(3000, 8000, { ...longEdge, useResize: false }),
    undefined,
  );
  const queue = new batchCtx.Batch({ files: Array(500).fill(tiny) });
  queue.indexItems();
  const list = queue.state.items;
  const totals = queue.summary(list);
  let renders = 0;
  queue.rows.set(list[243].id, { forceUpdate() { renders++; } });
  queue.patchItem(list[243].id, { processing: true });
  queue.patchItem(list[243].id, { previewUrl: '' }, true);
  queue.patchItem(list[243].id, { processing: false, compressed: tiny });
  assert.equal(queue.state.items, list);
  assert.equal(queue.summary(list), totals);
  assert.equal(renders, 3);
  assert.equal(totals.success, 1);
  assert.equal(totals.running, 0);
  assert.equal(totals.outputSize, tiny.size);
  queue.componentWillUnmount();
  const batchStore = new Map();
  const batchStorage = {
    getItem: (key) => (batchStore.has(key) ? batchStore.get(key) : null),
    setItem: (key, value) => batchStore.set(key, String(value)),
  };
  batchStore.set(
    'batchSettings',
    JSON.stringify({
      format: 'image/png',
      quality: 500,
      maxSize: 640,
      useResize: true,
      resizeMode: 'bogus',
      keepOriginal: true,
    }),
  );
  const persistedCtx = context(batchCode, {
    ...batchBindings,
    localStorage: batchStorage,
    navigator: { hardwareConcurrency: 8 },
  });
  const persisted = new persistedCtx.Batch({
    files: [],
    showSnack: () => Promise.resolve(''),
    onBack() {},
  });
  assert.equal(persisted.state.format, 'image/png');
  assert.equal(persisted.state.quality, 90, 'invalid quality falls back');
  assert.equal(persisted.state.maxSize, 640);
  assert.equal(persisted.state.useResize, true);
  assert.equal(persisted.state.resizeMode, 'longEdge');
  assert.equal(persisted.state.keepOriginal, true);
  persisted.updateSettings({ quality: 70 });
  await new Promise(resolve => setTimeout(resolve, 350));
  assert.equal(JSON.parse(batchStore.get('batchSettings')).quality, 70);
  assert.equal(persisted.concurrency, 2);
  persisted.setState({
    useResize: false,
    items: persisted.createItems(
      Array.from({ length: 6 }, (_, i) => new File([pngHeader(10, 10)], `p${i}.png`)),
    ),
  });
  let active = 0;
  let peak = 0;
  const lanes = new Set();
  persisted.compressFile = async (file, _signal, _settings, bridge) => {
    lanes.add(bridge);
    active++;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active--;
    return { compressed: new File(['z'], file.name), dimensions: '10 × 10' };
  };
  await persisted.onCompressAll();
  assert.equal(peak, 1, 'PNG must use a single lane');
  assert.equal(lanes.size, 1);
  persisted.updateSettings({ format: 'image/webp' });
  await persisted.onCompressPending();
  assert.equal(peak, 2);
  assert.equal(lanes.size, 2);
  assert.equal(
    persisted.state.items.filter((item) => item.compressed).length,
    6,
  );
  assert.equal(persisted.state.processing, false);
  persisted.revokeUrl(persisted.state.items[0].downloadUrl);
  persisted.setState({
    items: persisted.state.items.map((item, index) =>
      index === 0 ? { ...item, compressed: undefined, error: 'x' } : item,
    ),
  });
  let calls = 0;
  persisted.compressFile = async (file) => {
    calls++;
    return { compressed: new File(['z'], file.name), dimensions: '10 × 10' };
  };
  await persisted.onCompressPending();
  assert.equal(calls, 1, 'only unfinished items are compressed');
  assert.equal(persisted.state.items[0].error, undefined);
  calls = 0;
  await persisted.retryItem(persisted.state.items[1].id);
  assert.equal(calls, 1, 'retry compresses one item');
  let busyReports = [];
  persisted.props.onBusyChange = (busy) => busyReports.push(busy);
  persisted.state.processing = true;
  persisted.componentDidUpdate(persisted.props, persisted.state);
  persisted.state.processing = false;
  persisted.componentDidUpdate(persisted.props, persisted.state);
  assert.deepEqual(busyReports, [true, false]);
  persisted.componentWillUnmount();
  assert.equal(live.size, 0);
  groups++;
  console.log(
    'PASS batch: WebP90 defaults without resize, retries, new files, cancellation, size validation, output MIME, keep original, long-edge resize, saved settings, PNG and WebP concurrency, pending/retry scope, busy reporting, URL cleanup',
  );

  const compress = read('src/client/lazy-app/Compress/index.tsx');
  assert.match(
    compress,
    /type: 'webP',\s+options: encoderMap\.webP\.meta\.defaultOptions/,
  );
  for (const type of ['webP', 'mozJPEG']) {
    const metadata = read(`src/features/encoders/${type}/shared/meta.ts`);
    const options = context(
      metadata
        .slice(metadata.indexOf('export const defaultOptions'))
        .replace(
          'export const defaultOptions: EncodeOptions =',
          'globalThis.options =',
        ),
      { MozJpegColorSpace: { YCbCr: 1 } },
    ).options;
    assert.equal(options.quality, 90);
    if (type === 'webP') {
      assert.equal(options.method, 4);
      assert.equal(options.alpha_quality, 100);
    }
  }
  const equivalent = compress.slice(
    compress.indexOf('function processorStateEquivalent'),
    compress.indexOf('\nconst loadingIndicator'),
  );
  const resetCtx = context(equivalent);
  const processors = {
    resize: { enabled: true },
    quantize: { enabled: false },
  };
  assert.equal(
    resetCtx.processorStateEquivalent(processors, { ...processors }),
    true,
  );
  assert.equal(resetCtx.processorStateEquivalent(processors, {
    ...processors, resize: { enabled: true, width: 800 },
  }), false);
  groups++;
  console.log(
    'PASS single editor: completed processor state equivalence',
  );

  const util = read('src/client/lazy-app/util/index.ts');
  const nativeCode = util.slice(util.indexOf('export async function builtinDecode'),
    util.indexOf('/**', util.indexOf('export async function builtinDecode'))).replace('export ', '');
  for (const bitmap of [true, false]) {
    const order = [];
    let complete;
    const start = () => new Promise(resolve => {
      order.push('decode');
      complete = () => {
        order.push('settled');
        resolve(bitmap ? { close: () => order.push('close') } : {});
      };
    });
    const native = context(nativeCode, {
      self: bitmap ? { createImageBitmap: start } : {}, createImageBitmap: start,
      blobToImg: start, assertSignal: signalCheck,
      drawableToImageData: () => assert.fail('cancelled image was drawn'),
    });
    const first = new AbortController();
    const cancelled = assert.rejects(dimensions.withPixelBudget(first.signal, 16000000 * 6,
      () => native.builtinDecode(first.signal, new Blob())), { name: 'AbortError' });
    await new Promise(resolve => setTimeout(resolve, 0));
    first.abort();
    const next = dimensions.withPixelBudget(new AbortController().signal, 16000000 * 6,
      async () => order.push('next'));
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.deepEqual(order, ['decode']);
    complete();
    await Promise.all([cancelled, next]);
    assert.deepEqual(order, ['decode', 'settled', ...(bitmap ? ['close'] : []), 'next']);
  }
  groups++;
  const abortCode = util
    .slice(util.indexOf('export async function abortable'))
    .replace('export async function', 'async function');
  const abortCtx = context(abortCode, { assertSignal: signalCheck });
  const ac = new AbortController();
  let listeners = 0;
  const add = ac.signal.addEventListener.bind(ac.signal);
  const remove = ac.signal.removeEventListener.bind(ac.signal);
  ac.signal.addEventListener = (...args) => {
    listeners++;
    return add(...args);
  };
  ac.signal.removeEventListener = (...args) => {
    listeners--;
    return remove(...args);
  };
  assert.equal(await abortCtx.abortable(ac.signal, Promise.resolve(42)), 42);
  assert.equal(listeners, 0);
  const waiting = abortCtx.abortable(ac.signal, new Promise(() => {}));
  ac.abort();
  await assert.rejects(waiting, { name: 'AbortError' });
  assert.equal(listeners, 0);
  groups++;
  console.log('PASS abort listeners: removed on completion and cancellation');
  const releaseCode = read('lib/release-check.cjs');
  const env = {};
  const release = context(releaseCode.slice(releaseCode.indexOf('function releaseOrigin'),
    releaseCode.indexOf('function checkOutput')), { URL, process: { env } });
  for (const value of [undefined, 'http://example.org', 'https://localhost',
    'https://127.0.0.1', 'https://example.org/path', 'https://user@example.org']) {
    env.SITE_ORIGIN = value;
    assert.throws(() => release.releaseOrigin(), /SITE_ORIGIN/);
  }
  env.SITE_ORIGIN = 'https://example.org/';
  const origin = release.releaseOrigin();
  assert.equal(origin, 'https://example.org');
  const html = '<head><meta charset="utf-8"><link rel="canonical" href="https://example.org/">' +
    '<meta property="og:url" content="https://example.org/">' +
    '<meta property="og:image" content="https://example.org/c/icon.png"></head>';
  assert.equal(release.previewURL(html, origin).pathname, '/c/icon.png');
  for (const changed of [html.replace('utf-8', 'ascii'), html.replace('canonical', 'alternate'),
    html.replace('og:url', 'og:other'), html.replace('example.org/c/', 'other.example.org/c/')])
    assert.throws(() => release.previewURL(changed, origin));
  groups++;
  const swIndex = read('src/sw/index.ts');
  for (const failFill of [false, true]) {
    const calls = [];
    let endFill;
    const swQueue = context(swIndex.slice(swIndex.indexOf('let caching:'),
      swIndex.indexOf("self.addEventListener('install'")), {
      versionedCache: 'current',
      cacheAdditionalProcessors: (name, force = false) => {
        assert.equal(name, 'current');
        calls.push(force);
        if (force) return Promise.resolve();
        return new Promise((resolve, reject) => {
          endFill = () => failFill ? reject(new Error('fill failed')) : resolve();
        });
      },
    });
    const fill = swQueue.requestCache('cache-all');
    const repair = swQueue.requestCache('refresh-codecs');
    assert.equal(repair, swQueue.requestCache('refresh-codecs'));
    assert.notEqual(repair, fill);
    assert.deepEqual(calls, [false]);
    endFill();
    if (failFill) await assert.rejects(fill, /fill failed/);
    else await fill;
    await repair;
    assert.deepEqual(calls, [false, true]);
  }
  groups++;
  const sw = read('src/sw/to-cache.ts');
  assert.ok(sw.includes('batch.main') && sw.includes('...batch.deps'));
  assert.ok(sw.includes('threads()') && !sw.includes('checkThreadsSupport()'));
  assert.ok(
    sw.includes('addWithDeps(oxi);') && sw.includes('addWithDeps(oxiMt);'),
  );
  const filesCtx = context(
    read('src/shared/image-files.ts').replace(/export /g, ''),
  );
  assert.equal(filesCtx.isImageFile(new File(['qoi'], 'image.qoi')), true);
  assert.equal(filesCtx.isImageFile(new File(['data'], 'file.txt')), false);
  assert.deepEqual([...helpers.splitFilename('same.name.APNG')], ['same.name', '.APNG']);
  assert.match(helpers.frameHint(new File([], 'clip.jxl'), true), /保留动画/);
  assert.match(helpers.frameHint(new File([], 'clip.apng'), false), /静态/);
  groups++;
  console.log('PASS offline batch resources and image input filtering');
  const defaults = {
    resize: { enabled: false, width: 1, height: 1, method: 'lanczos3', fitMethod: 'stretch' },
    quantize: { enabled: false, maxNumColors: 256, dither: 1, zx: 0 },
  };
  let storage = '{invalid';
  const settingsCtx = context(
    read('src/client/lazy-app/Compress/settings.ts')
      .replace(/^import .*;\r?\n/gm, '')
      .replace(/export /g, ''),
    {
      defaultProcessorState: defaults,
      encoderMap: {
        mozJPEG: { meta: { defaultOptions: { quality: 90 } } },
        avif: { meta: { defaultOptions: { subsample: 1 } } },
      },
      localStorage: {
        getItem: () => storage,
        setItem: (_key, value) => {
          storage = value;
        },
      },
      window: { dispatchEvent() {} },
      CustomEvent: class {},
    },
  );
  assert.equal(settingsCtx.readSavedSettings(0), undefined);
  storage = JSON.stringify({
    latestSettings: { processorState: {}, encoderState: { type: 'unknown' } },
  });
  assert.equal(settingsCtx.readSavedSettings(0), undefined);
  for (const options of [{ subsample: 4 }, { subsample: 2.5 }, { subsample: 1, bogus: 1 }]) {
    storage = JSON.stringify({ latestSettings: {
      processorState: defaults, encoderState: { type: 'avif', options },
    } });
    assert.equal(settingsCtx.readSavedSettings(0), undefined);
  }
  const savedSettings = {
    processorState: defaults,
    encoderState: { type: 'mozJPEG', options: { quality: 80 } },
  };
  assert.equal(settingsCtx.saveSettings(1, savedSettings), true);
  assert.equal(
    settingsCtx.readSavedSettings(1).encoderState.options.quality,
    80,
  );
  settingsCtx.localStorage.getItem = () => {
    throw Error('Storage disabled');
  };
  assert.equal(settingsCtx.readSavedSettings(0), undefined);
  settingsCtx.localStorage.setItem = () => {
    throw Error('Storage full');
  };
  assert.equal(settingsCtx.saveSettings(0, savedSettings), false);
  groups++;
  console.log(
    'PASS saved settings: invalid JSON, invalid shape, round trip, blocked/full storage',
  );
  console.log(`${groups} regression groups passed`);
}
main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
