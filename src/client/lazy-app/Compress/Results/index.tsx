import { h, Fragment } from 'preact';
import * as style from './style.css';
import 'add-css:./style.css';
import type { SourceImage } from '../';
import prettyBytes from './pretty-bytes';
import { DownloadIcon } from 'client/lazy-app/icons';

interface Props {
  name: string;
  pixels?: ImageData;
  original: boolean;
  angle: number;
  cropped: boolean;
  hint: string;
  mobile: boolean;
  error?: string;
  retry(): void;
  loading: boolean;
  source: SourceImage;
  imageFile?: File;
  downloadUrl?: string;
  typeLabel: string;
}

export default function Results({
  name, original, hint, mobile, angle, cropped, pixels, error, retry,
  loading, source, imageFile, downloadUrl, typeLabel,
}: Props) {
  const ready = !loading && !error && imageFile && downloadUrl;
  const size = imageFile && prettyBytes(imageFile.size);
  const percent = imageFile && source.file.size
    ? Math.round((imageFile.size / source.file.size - 1) * 100) : 0;
  const magnitude = Math.abs(percent);
  const compact = magnitude >= 10000 ? (magnitude / 10000).toFixed(1) + '万' : '';
  const change = !imageFile || original ? '' : imageFile.size === source.file.size
    ? ' · 未变化' : ' · ' + (imageFile.size < source.file.size ? '↓' : '↑') +
      (compact || magnitude || '<1') + '%';
  const label = original ? '下载原文件（不含旋转）' : '下载 ' + typeLabel;
  const caption = (
    <Fragment>
      <strong>{name} · {typeLabel}</strong>
      <span role="status" aria-label={ready && !original && compact && size
        ? size.value + ' ' + size.unit + '，增大 ' + magnitude + '%' : undefined}>
        {loading ? '更新中…' : error ? '处理失败' : size &&
          size.value + ' ' + size.unit + change}
      </span>
      {ready && pixels && <span>{pixels.width} × {pixels.height} px
        {original ? (angle ? ' · 不含旋转' : '') :
          (cropped ? ' · 居中裁切' : '') + (angle ? ' · ' + angle + '°' : '')}
      </span>}
      {hint && <span>{hint}</span>}
    </Fragment>
  );
  return (
    <div class={style.results}>
      {mobile ?
        <button class={style.summary} data-panel-toggle="" type="button">{caption}</button> :
        <div class={style.summary}>{caption}</div>}
      {error ? <button class={style.retry} aria-label={name + '重试'} onClick={retry}>重试</button> :
        <a class={style.download}
          href={ready || undefined}
          download={imageFile?.name}
          title={label}
          aria-label={name + label}
          aria-disabled={!ready}
          tabIndex={ready ? 0 : -1}
          onClick={event => {
            if (!ready || !imageFile) return event.preventDefault();
            ga('send', 'event', 'compression', 'download', {
              metric1: Math.round(source.file.size / 1024),
              metric2: Math.round(imageFile.size / 1024),
              metric3: Math.round(imageFile.size * 1000 / Math.max(1, source.file.size)),
            });
          }}>
          <DownloadIcon />
        </a>}
      {error && <small role="alert">{error}</small>}
    </div>
  );
}
