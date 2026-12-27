import { h, Component, Fragment } from 'preact';
import type PinchZoom from './custom-els/PinchZoom';
import type { ScaleToOpts } from './custom-els/PinchZoom';
import { MIN_SCALE, MAX_SCALE } from './custom-els/PinchZoom';
import './custom-els/TwoUp';
import * as style from './style.css';
import 'add-css:./style.css';
import { shallowEqual, isSafari } from '../../util';
import {
  ToggleAliasingIcon,
  ToggleAliasingActiveIcon,
  ToggleBackgroundIcon,
  AddIcon,
  RemoveIcon,
  ToggleBackgroundActiveIcon,
  RotateIcon,
} from '../../icons';
import { twoUpHandle } from './custom-els/TwoUp/styles.css';
import type { PreprocessorState } from '../../feature-meta';
import { cleanSet } from '../../util/clean-modify';
import type { SourceImage } from '../../Compress';
import { linkRef } from 'shared/prerendered-app/util';
import { drawDataToCanvas } from 'client/lazy-app/util/canvas';
interface Props {
  source?: SourceImage;
  loading: boolean;
  preprocessorState?: PreprocessorState;
  mobileView: boolean;
  leftCompressed?: ImageData;
  rightCompressed?: ImageData;
  onPreprocessorChange: (newState: PreprocessorState) => void;
}

interface State {
  scale: number;
  draft?: string;
  scaleError?: boolean;
  altBackground: boolean;
  aliasing: boolean;
}

const scaleToOpts: ScaleToOpts = {
  originX: '50%',
  originY: '50%',
  relativeTo: 'container',
  allowChangeEvent: true,
};

export default class Output extends Component<Props, State> {
  state: State = {
    scale: 1,
    altBackground: false,
    aliasing: false,
  };
  canvasLeft?: HTMLCanvasElement;
  canvasRight?: HTMLCanvasElement;
  pinchZoomLeft?: PinchZoom;
  pinchZoomRight?: PinchZoom;
  retargetedEvents = new WeakSet<Event>();

  private observer?: ResizeObserver;
  private fitting = true;

  componentWillUnmount() {
    this.observer?.disconnect();
  }

  private fit = () => {
    const image = this.props.source?.preprocessed;
    const view = this.pinchZoomLeft;
    if (!image || !view) return;
    const scale = Math.max(MIN_SCALE, Math.min(1, (view.clientWidth - 20) / image.width,
      (view.clientHeight - 20) / image.height));
    view.setTransform({ scale, x: image.width * (1 - scale) / 2,
      y: image.height * (1 - scale) / 2, allowChangeEvent: true });
    this.fitting = true;
  };

  private actual = () => {
    this.fitting = false;
    this.pinchZoomLeft?.setTransform({ scale: 1, x: 0, y: 0, allowChangeEvent: true });
  };

  componentDidMount() {
    const leftDraw = this.leftDrawable();
    const rightDraw = this.rightDrawable();

    this.fit();
    this.observer = new ResizeObserver(() => { if (this.fitting) this.fit(); });
    this.observer.observe(this.pinchZoomLeft!);

    if (this.canvasLeft && leftDraw) {
      drawDataToCanvas(this.canvasLeft, leftDraw);
    }
    if (this.canvasRight && rightDraw) {
      drawDataToCanvas(this.canvasRight, rightDraw);
    }
  }

  componentDidUpdate(prevProps: Props) {
    const prevLeftDraw = this.leftDrawable(prevProps);
    const prevRightDraw = this.rightDrawable(prevProps);
    const leftDraw = this.leftDrawable();
    const rightDraw = this.rightDrawable();
    const sourceFileChanged =
      // Has the value become (un)defined?
      !!this.props.source !== !!prevProps.source ||
      // Or has the file changed?
      (this.props.source &&
        prevProps.source &&
        this.props.source.file !== prevProps.source.file);

    const oldSourceData = prevProps.source && prevProps.source.preprocessed;
    const newSourceData = this.props.source && this.props.source.preprocessed;
    const pinchZoom = this.pinchZoomLeft!;

    if (sourceFileChanged) {
      this.fit();
    } else if (oldSourceData && newSourceData && oldSourceData !== newSourceData) {
      if (this.fitting) this.fit();
      else {
        const delta = (oldSourceData.width - oldSourceData.height) * (1 - pinchZoom.scale) / 2;
        pinchZoom.setTransform({ allowChangeEvent: true, x: pinchZoom.x - delta, y: pinchZoom.y + delta });
      }
    }

    if (leftDraw && leftDraw !== prevLeftDraw && this.canvasLeft) {
      drawDataToCanvas(this.canvasLeft, leftDraw);
    }
    if (rightDraw && rightDraw !== prevRightDraw && this.canvasRight) {
      drawDataToCanvas(this.canvasRight, rightDraw);
    }
  }

  shouldComponentUpdate(nextProps: Props, nextState: State) {
    return (
      !shallowEqual(this.props, nextProps) ||
      !shallowEqual(this.state, nextState)
    );
  }

  private leftDrawable(props: Props = this.props): ImageData | undefined {
    return props.leftCompressed || (props.source && props.source.preprocessed);
  }

  private rightDrawable(props: Props = this.props): ImageData | undefined {
    return props.rightCompressed || (props.source && props.source.preprocessed);
  }

  private toggleAliasing = () => {
    this.setState((state) => ({
      aliasing: !state.aliasing,
    }));
  };

  private toggleBackground = () => {
    this.setState({
      altBackground: !this.state.altBackground,
    });
  };

  private zoomIn = () => {
    if (!this.pinchZoomLeft) throw Error('Missing pinch-zoom element');
    this.pinchZoomLeft.scaleTo(Math.min(MAX_SCALE, this.state.scale * 1.25), scaleToOpts);
  };

  private zoomOut = () => {
    if (!this.pinchZoomLeft) throw Error('Missing pinch-zoom element');
    this.pinchZoomLeft.scaleTo(Math.max(MIN_SCALE, this.state.scale / 1.25), scaleToOpts);
  };

  private onRotateClick = () => {
    const { preprocessorState: inputProcessorState } = this.props;
    if (!inputProcessorState) return;

    const newState = cleanSet(
      inputProcessorState,
      'rotate.rotate',
      (inputProcessorState.rotate.rotate + 90) % 360,
    );

    this.props.onPreprocessorChange(newState);
  };

  private onScaleInputChanged = (event: Event) => {
    const target = event.target as HTMLInputElement;
    const percent = target.valueAsNumber;
    const scaleError = !Number.isFinite(percent) || !target.validity.valid;
    this.setState({ draft: target.value, scaleError });
    if (!scaleError) this.pinchZoomLeft?.scaleTo(percent / 100, scaleToOpts);
  };

  private onPinchZoomLeftChange = (event: Event) => {
    if (!this.pinchZoomRight || !this.pinchZoomLeft) {
      throw Error('Missing pinch-zoom element');
    }
    this.fitting = false;
    this.setState({
      scale: this.pinchZoomLeft.scale,
    });
    this.pinchZoomRight.setTransform({
      scale: this.pinchZoomLeft.scale,
      x: this.pinchZoomLeft.x,
      y: this.pinchZoomLeft.y,
    });
  };

  /**
   * We're using two pinch zoom elements, but we want them to stay in sync. When one moves, we
   * update the position of the other. However, this is tricky when it comes to multi-touch, when
   * one finger is on one pinch-zoom, and the other finger is on the other. To overcome this, we
   * redirect all relevant pointer/touch/mouse events to the first pinch zoom element.
   *
   * @param event Event to redirect
   */
  private onRetargetableEvent = (event: Event) => {
    const targetEl = event.target as HTMLElement;
    if (!this.pinchZoomLeft) throw Error('Missing pinch-zoom element');
    // If the event is on the handle of the two-up, let it through,
    // unless it's a wheel event, in which case always let it through.
    if (event.type !== 'wheel' && targetEl.closest(`.${twoUpHandle}`)) return;
    // If we've already retargeted this event, let it through.
    if (this.retargetedEvents.has(event)) return;
    // Stop the event in its tracks.
    event.stopImmediatePropagation();
    event.preventDefault();
    // Clone the event & dispatch
    // Some TypeScript trickery needed due to https://github.com/Microsoft/TypeScript/issues/3841
    const clonedEvent = new (event.constructor as typeof Event)(
      event.type,
      event,
    );
    this.retargetedEvents.add(clonedEvent);
    this.pinchZoomLeft.dispatchEvent(clonedEvent);

    // Unfocus any active element on touchend. This fixes an issue on (at least) Android Chrome,
    // where the software keyboard is hidden, but the input remains focused, then after interaction
    // with this element the keyboard reappears for NO GOOD REASON. Thanks Android.
    if (
      event.type === 'touchend' &&
      document.activeElement &&
      document.activeElement instanceof HTMLElement
    ) {
      document.activeElement.blur();
    }
  };

  render(
    { mobileView, source }: Props,
    { scale, draft, scaleError, altBackground, aliasing }: State,
  ) {
    const leftDraw = this.leftDrawable();
    const rightDraw = this.rightDrawable();
    // Keep both zoom stages aligned, even for a cropped result.
    const originalImage = source?.preprocessed;
    const stage = originalImage
      ? { width: originalImage.width, height: originalImage.height }
      : undefined;
    const bounds = (data?: ImageData) => {
      if (!originalImage || !data) return undefined;
      const ratio = Math.min(originalImage.width / data.width, originalImage.height / data.height);
      return { width: data.width * ratio, height: data.height * ratio, outline: (1 / scale) + 'px solid #858d89' };
    };

    return (
      <Fragment>
        <div
          class={`${style.output} ${altBackground ? style.altBackground : ''}`}
        >
          <two-up
            legacy-clip-compat
            class={style.twoUp}
            orientation={mobileView ? 'vertical' : 'horizontal'}
            // Event redirecting. See onRetargetableEvent.
            onTouchStartCapture={this.onRetargetableEvent}
            onTouchEndCapture={this.onRetargetableEvent}
            onTouchMoveCapture={this.onRetargetableEvent}
            onPointerDownCapture={
              // We avoid pointer events in our PinchZoom due to a Safari bug.
              // That means we also need to avoid them here too, else we end up preventing the fallback mouse events.
              isSafari ? undefined : this.onRetargetableEvent
            }
            onMouseDownCapture={this.onRetargetableEvent}
            onWheelCapture={this.onRetargetableEvent}
          >
            <pinch-zoom
              class={style.pinchZoom}
              onChange={this.onPinchZoomLeftChange}
              ref={linkRef(this, 'pinchZoomLeft')}
            >
              <div class={style.pinchTarget} style={stage}>
                <canvas
                  class={aliasing ? style.pixelated : ''}
                  role="img" aria-label={mobileView ? '上侧预览' : '左侧预览'}
                  ref={linkRef(this, 'canvasLeft')}
                  width={leftDraw?.width ?? 0}
                  height={leftDraw?.height ?? 0}
                  style={bounds(leftDraw)}
                />
              </div>
            </pinch-zoom>
            <pinch-zoom class={style.pinchZoom} ref={linkRef(this, 'pinchZoomRight')}>
              <div class={style.pinchTarget} style={stage}>
                <canvas
                  class={aliasing ? style.pixelated : ''}
                  role="img" aria-label={mobileView ? '下侧预览' : '右侧预览'}
                  ref={linkRef(this, 'canvasRight')}
                  width={rightDraw?.width ?? 0}
                  height={rightDraw?.height ?? 0}
                  style={bounds(rightDraw)}
                />
              </div>
            </pinch-zoom>
          </two-up>
        </div>
        <div class={style.controls}>
          <div class={style.buttonGroup}>
            <button class={style.firstButton} aria-label="缩小" disabled={scale <= MIN_SCALE} onClick={this.zoomOut}>
              <RemoveIcon />
            </button>
            <label class={style.zoom}>
              <input type="number" step="any" inputMode="decimal"
                aria-label="缩放比例（%）" aria-invalid={!!scaleError}
                min={MIN_SCALE * 100} max={MAX_SCALE * 100}
                value={draft ?? Number((scale * 100).toFixed(1))}
                onInput={this.onScaleInputChanged}
                onKeyDown={event => {
                  if (event.key === 'Enter') (event.target as HTMLInputElement).blur();
                }}
                onBlur={() => this.setState({ draft: undefined, scaleError: false })}
              />%
            </label>
            <button class={style.lastButton} aria-label="放大" disabled={scale >= MAX_SCALE} onClick={this.zoomIn}>
              <AddIcon />
            </button>
          </div>
          <div class={style.buttonGroup}>
            <button class={style.firstButton} aria-label="适应窗口" onClick={this.fit}>适屏</button>
            <button class={style.lastButton} aria-label="实际大小" onClick={this.actual}>1:1</button>
          </div>
          <div class={style.buttonGroup}>
            <button
              class={style.firstButton}
              onClick={this.onRotateClick}
              disabled={this.props.loading}
              title="旋转" aria-label="顺时针旋转 90 度"
            >
              <RotateIcon />
            </button>
            {!isSafari && (
              <button
                class={style.button}
                onClick={this.toggleAliasing}
                aria-pressed={!aliasing}
                aria-label="平滑显示" title="切换平滑"
              >
                {aliasing ? (
                  <ToggleAliasingActiveIcon />
                ) : (
                  <ToggleAliasingIcon />
                )}
              </button>
            )}
            <button
              class={style.lastButton}
              onClick={this.toggleBackground}
              aria-pressed={altBackground}
              aria-label="白色背景" title="切换背景"
            >
              {altBackground ? (
                <ToggleBackgroundActiveIcon />
              ) : (
                <ToggleBackgroundIcon />
              )}
            </button>
          </div>
          {scaleError && <span class={style.scaleError} role="alert">
            请输入 {MIN_SCALE * 100}% 到 {MAX_SCALE * 100}% 的比例
          </span>}
        </div>
      </Fragment>
    );
  }
}

