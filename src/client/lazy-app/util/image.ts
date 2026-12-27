import { checkSize, estimatePixels } from './size';
import {
  abortable,
  assertSignal,
  blobToImg,
  blobToText,
  builtinDecode,
  canDecodeImageType,
  sniffMimeType,
} from './index';
import type WorkerBridge from '../worker-bridge';

const formatLabels: Record<string, string> = {
  'image/avif': 'AVIF',
  'image/bmp': 'BMP',
  'image/gif': 'GIF',
  'image/jpeg': 'JPEG',
  'image/jxl': 'JPEG XL',
  'image/png': 'PNG',
  'image/qoi': 'QOI',
  'image/tiff': 'TIFF',
  'image/webp': 'WebP',
  'image/webp2': 'WebP2',
};

export async function decodeImage(
  signal: AbortSignal,
  blob: Blob,
  workerBridge: WorkerBridge,
): Promise<ImageData> {
  assertSignal(signal);
  const mimeType = await abortable(signal, sniffMimeType(blob));
  if (mimeType === 'application/pdf')
    throw new Error('不支持 PDF 文件，请导出为图片后再压缩');
  await abortable(signal, estimatePixels(blob));
  const canDecode = await abortable(signal, canDecodeImageType(mimeType));
  // Chromium and Firefox have no TIFF decoder; fail early with a clear reason.
  if (mimeType === 'image/tiff' && !canDecode)
    throw new Error('当前浏览器不支持 TIFF，请先转换为 PNG 或 JPEG');
  try {
    let image: ImageData;
    if (!canDecode && mimeType === 'image/avif')
      image = await workerBridge.avifDecode(signal, blob);
    else if (!canDecode && mimeType === 'image/webp')
      image = await workerBridge.webpDecode(signal, blob);
    else if (!canDecode && mimeType === 'image/jxl')
      image = await workerBridge.jxlDecode(signal, blob);
    else if (!canDecode && mimeType === 'image/webp2')
      image = await workerBridge.wp2Decode(signal, blob);
    else if (!canDecode && mimeType === 'image/qoi')
      image = await workerBridge.qoiDecode(signal, blob);
    else image = await builtinDecode(signal, blob);
    checkSize(image.width, image.height);
    return image;
  } catch (err) {
    assertSignal(signal);
    if (/模块|超时|过大|宽高/.test(String(err))) throw err;
    if (/fetch|import|network|wasm|load failed/i.test(String(err)))
      throw Error('解码资源加载失败，请检查网络后重试');
    const label = formatLabels[mimeType];
    const error = new Error(
      label ? `无法解码 ${label} 图片，请检查文件内容或切换浏览器` : '无法识别的图片格式',
    );
    (error as any).cause = err;
    console.warn('Image decode failed:', mimeType || 'unknown type', err);
    throw error;
  }
}

export async function processSvg(
  signal: AbortSignal,
  blob: Blob,
): Promise<HTMLImageElement> {
  assertSignal(signal);
  const text = await abortable(signal, blobToText(blob));
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  const svg = doc.documentElement;
  if (svg.localName !== 'svg' || doc.querySelector('parsererror'))
    throw new Error('SVG 文件无效');
  if (!svg.hasAttribute('width') || !svg.hasAttribute('height')) {
    const parts = (svg.getAttribute('viewBox') || '')
      .trim()
      .split(/[\s,]+/)
      .map(Number);
    if (
      parts.length !== 4 ||
      !parts.every(Number.isFinite) ||
      parts[2] <= 0 ||
      parts[3] <= 0
    ) {
      throw new Error('SVG 缺少有效尺寸');
    }
    svg.setAttribute('width', String(parts[2]));
    svg.setAttribute('height', String(parts[3]));
  }
  const w = Number(svg.getAttribute('width')?.replace(/px$/, ''));
  const h = Number(svg.getAttribute('height')?.replace(/px$/, ''));
  if (w > 0 && h > 0) checkSize(Math.ceil(w), Math.ceil(h));
  const image = await blobToImg(
    new Blob([new XMLSerializer().serializeToString(doc)], {
      type: 'image/svg+xml',
    }),
  );
  assertSignal(signal);
  return image;
}
