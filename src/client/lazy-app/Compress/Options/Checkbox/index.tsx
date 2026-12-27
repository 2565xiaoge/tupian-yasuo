import { h } from 'preact';
import * as style from './style.css';
import 'add-css:./style.css';

interface Props {
  name?: string;
  checked: boolean;
  disabled?: boolean;
  onChange(event: Event): void;
}

export default function Checkbox(props: Props) {
  return (
    <span class={style.checkbox}>
      <input class={style.realCheckbox} type="checkbox" {...props} />
    </span>
  );
}
