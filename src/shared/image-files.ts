export const imageAccept = 'image/*,.apng,.avif,.jxl,.qoi,.wp2';

export function isImageFile(file: File): boolean {
  return (
    file.type.startsWith('image/') ||
    /\.(png|apng|jpe?g|webp|gif|bmp|svg|avif|jxl|qoi|wp2|tiff?)$/i.test(file.name)
  );
}

export function isSvg(file: File) {
  return file.type.startsWith('image/svg+xml') || /\.svg$/i.test(file.name);
}

export function splitFilename(name: string) {
  const dot = name.lastIndexOf('.');
  return dot > 0 && dot < name.length - 1
    ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
}

const animated = new WeakSet<Blob>();

// Reuse the bounded dimension probe. An incomplete header never implies a still image.
export function inspectAnimation(file: Blob, view: DataView) {
  const end = view.byteLength;
  if (end < 13) return;
  const magic = view.getUint32(0);
  if (magic === 0x52494646 && end >= 21 && view.getUint32(8) === 0x57454250 &&
      view.getUint32(12) === 0x56503858 && (view.getUint8(20) & 2)) animated.add(file);
  if (magic === 0x89504e47) {
    for (let i = 8; i + 12 <= end; i += 12 + view.getUint32(i)) {
      const type = view.getUint32(i + 4);
      if (type === 0x49444154) break; // IDAT
      if (type === 0x6163544c && view.getUint32(i) === 8 && view.getUint32(i + 8) > 1) {
        animated.add(file); // acTL
        break;
      }
    }
  }
  if (magic !== 0x47494638) return;
  const table = (packed: number) => packed & 128 ? 6 << (packed & 7) : 0;
  let i = 13 + table(view.getUint8(10));
  let frames = 0;
  while (i < end) {
    const block = view.getUint8(i++);
    if (block === 0x21) i++; // extension label
    else if (block === 0x2c && i + 10 <= end) {
      if (++frames > 1) {
        animated.add(file);
        return;
      }
      i += 10 + table(view.getUint8(i + 8)); // descriptor, local palette, LZW code size
    } else return;
    while (i < end) {
      const size = view.getUint8(i++);
      if (!size) break;
      i += size;
    }
  }
}

export function frameHint(file: File, original: boolean) {
  if (animated.has(file)) return original ? '原文件保留动画' : '转码仅导出静态画面';
  if (!/image\/(gif|webp|a?png|avif|jxl)|\.(gif|webp|apng|png|avif|jxl)$/i.test(file.type + ' ' + file.name))
    return '';
  return original ? '若为动图，原文件保留动画' : '若为动图，仅导出静态画面';
}
