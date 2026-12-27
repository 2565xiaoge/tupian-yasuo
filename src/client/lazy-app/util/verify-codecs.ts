import { encoderMap } from '../feature-meta';
import WorkerBridge from '../worker-bridge';
import { decodeImage } from './image';
import { pixelCapacity, withPixelBudget } from './size';

// Explicit user action only. Tear down each probe's WASM heap before starting the next.
export async function verifyCodecs(): Promise<string[]> {
  const sample = new ImageData(16, 16);
  sample.data.fill(255);
  const failed: string[] = [];
  for (const key of ['webP', 'mozJPEG', 'oxiPNG', 'avif', 'jxl', 'wp2', 'qoi'] as const) {
    const controller = new AbortController();
    const bridge = new WorkerBridge(true);
    const encoder = encoderMap[key];
    try {
      // Keep diagnostic thread pools separate from active user work.
      await withPixelBudget(controller.signal, pixelCapacity, async () => {
        const timer = window.setTimeout(() => controller.abort(), 30000);
        try {
          const data = await encoder.encode(controller.signal, bridge, sample, encoder.meta.defaultOptions as any);
          const decoded = await decodeImage(controller.signal, new Blob([data], { type: encoder.meta.mimeType }), bridge);
          if (decoded.width !== sample.width || decoded.height !== sample.height) throw Error('尺寸不符');
        } finally {
          clearTimeout(timer);
          bridge.dispose();
        }
      });
    } catch {
      failed.push(encoder.meta.label);
    }
  }
  return failed;
}
