import { inspectAnimation } from 'shared/image-files';

const maxPixels = (navigator as any).deviceMemory <= 4 ? 16000000 : 40000000;

export function checkSize(width: number, height: number) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1)
    throw new Error('宽高必须是正整数');
  if (width > 16384 || height > 16384 || width * height > maxPixels) {
    const ratio = Math.min(16384 / Math.max(width, height), Math.sqrt(maxPixels / width / height));
    throw new Error('图片过大，请缩小到 ' + Math.max(1, Math.floor(width * ratio)) +
      ' × ' + Math.max(1, Math.floor(height * ratio)) + ' px 以内');
  }
}

// Estimate the simultaneous working set in RGBA pixels. Allow for decoded,
// transformed and output buffers, worker copies, canvas and codec scratch space.
export const pixelCapacity = maxPixels * 6;
let reserved = 0;
const waiting: { cost: number; start(): void }[] = [];

function pump() {
  while (waiting.length && waiting[0].cost <= pixelCapacity - reserved) {
    const job = waiting.shift()!;
    reserved += job.cost;
    job.start();
  }
}

export async function withPixelBudget<T>(signal: AbortSignal, cost: number, work: () => Promise<T>) {
  if (!Number.isSafeInteger(cost) || cost <= 0 || cost > pixelCapacity)
    throw new Error('处理所需内存过大，请缩小图片或降低放大倍数');
  const aborted = () => new DOMException('已取消', 'AbortError');
  if (signal.aborted) throw aborted();
  await new Promise<void>((resolve, reject) => {
    const job = { cost, start() {
      signal.removeEventListener('abort', cancel);
      resolve();
    } };
    function cancel() {
      const index = waiting.indexOf(job);
      if (index >= 0) waiting.splice(index, 1);
      reject(aborted());
      pump();
    }
    signal.addEventListener('abort', cancel, { once: true });
    waiting.push(job);
    pump();
  });
  try {
    if (signal.aborted) throw aborted();
    return await work();
  } finally {
    reserved -= cost;
    pump();
  }
}

// Read at most 128 KiB, including JPEG marker segments. Unknown inputs run alone.
function headerSize(v: DataView): [number, number] | undefined {
  const len = v.byteLength;
  if (len < 10) return;
  const magic = v.getUint32(0);
  if (magic === 0x89504e47 && len >= 24) return [v.getUint32(16), v.getUint32(20)];
  if (magic === 0x47494638) return [v.getUint16(6, true), v.getUint16(8, true)];
  if (magic === 0x716f6966 && len >= 14) return [v.getUint32(4), v.getUint32(8)];
  if (v.getUint16(0) === 0x424d && len >= 26 && v.getUint32(14, true) >= 40)
    return [v.getInt32(18, true), Math.abs(v.getInt32(22, true))];
  if (magic === 0x52494646 && len >= 30 && v.getUint32(8) === 0x57454250) {
    const chunk = v.getUint32(12);
    if (chunk === 0x56503858) {
      const u24 = (i: number) => v.getUint16(i, true) + 65536 * v.getUint8(i + 2);
      return [1 + u24(24), 1 + u24(27)];
    }
    if (chunk === 0x5650384c) {
      const bits = v.getUint32(21, true);
      return [1 + (bits & 16383), 1 + ((bits >>> 14) & 16383)];
    }
    if (chunk === 0x56503820) return [v.getUint16(26, true) & 16383, v.getUint16(28, true) & 16383];
  }
  if (v.getUint16(0) !== 0xffd8) return;
  let i = 2;
  while (i + 9 <= len && v.getUint8(i++) === 255) {
    while (i < len && v.getUint8(i) === 255) i++;
    if (i + 8 > len) return;
    const marker = v.getUint8(i++);
    if (marker === 0xda || marker === 0xd9) return;
    const length = v.getUint16(i);
    if (length < 2) return;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return [v.getUint16(i + 5), v.getUint16(i + 3)];
    i += length;
  }
}

const estimates = new WeakMap<Blob, Promise<number>>();
export function estimatePixels(file: Blob) {
  let estimate = estimates.get(file);
  if (!estimate) {
    estimate = file.slice(0, 128 * 1024).arrayBuffer().then(bytes => {
      const view = new DataView(bytes);
      inspectAnimation(file, view);
      const size = headerSize(view);
      if (!size) return maxPixels;
      checkSize(...size);
      return size[0] * size[1];
    });
    estimates.set(file, estimate);
    estimate.catch(() => estimates.delete(file));
  }
  return estimate;
}

export async function withFileBudget<T>(file: Blob, signal: AbortSignal, work: () => Promise<T>) {
  return withPixelBudget(signal, 6 * await estimatePixels(file), work);
}
