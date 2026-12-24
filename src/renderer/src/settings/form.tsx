// The grouped form's pieces of the settings window: a section with its title, a switch row, a
// picker row, a row with a value.

import { useId, type ReactNode } from 'react';
import { MenuPickerButton } from '../components';

/** A switch in a settings form: the label on the left, the switch on the right, a note below. */
export function ToggleRow({
  label,
  note,
  checked,
  disabled = false,
  onChange,
}: {
  label: string;
  note?: string;
  checked: boolean;
  /** Not changeable while another setting rules it out (the label dims with it). */
  disabled?: boolean;
  onChange(value: boolean): void;
}) {
  const id = useId();
  const noteId = useId();
  return (
    <div className={`form-row column${disabled ? ' is-disabled' : ''}`}>
      <div className="form-line">
        <label htmlFor={id}>{label}</label>
        <input
          id={id}
          type="checkbox"
          role="switch"
          className="switch"
          checked={checked}
          disabled={disabled}
          aria-describedby={note ? noteId : undefined}
          onChange={(event) => onChange(event.target.checked)}
        />
      </div>
      {note ? (
        <p className="form-note" id={noteId}>
          {note}
        </p>
      ) : null}
    </div>
  );
}

/**
 * A choice in a settings form, as the macOS app's menu Picker: the label on the left, on the right a
 * button with the chosen value that opens a system menu (like the list pages' pickers), a note below.
 */
export function PickerRow<T extends string>({
  label,
  note,
  options,
  value,
  title,
  onChange,
}: {
  label: string;
  note?: string;
  options: readonly T[];
  value: T;
  title(option: T): string;
  onChange(option: T): void;
}) {
  const id = useId();
  const noteId = useId();
  return (
    <div className="form-row column">
      <div className="form-line">
        <label htmlFor={id}>{label}</label>
        <MenuPickerButton
          id={id}
          label={label}
          describedBy={note ? noteId : undefined}
          options={options}
          value={value}
          title={title}
          onChange={onChange}
        />
      </div>
      {note ? (
        <p className="form-note" id={noteId}>
          {note}
        </p>
      ) : null}
    </div>
  );
}

/**
 * A label on the left, its value on the right (the reference's LabeledContent). `selectable`: a value
 * to copy, such as a path: whole, over as many lines as it needs.
 */
export function ValueRow({ label, value, selectable = false }: { label: string; value: string; selectable?: boolean }) {
  return (
    <div className="form-row form-line">
      <span>{label}</span>
      <span className={`form-value${selectable ? ' is-selectable' : ''}`}>{value}</span>
    </div>
  );
}

export function FormSection({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className="form-section" aria-labelledby={id}>
      <h2 className="form-section-title" id={id}>
        {title}
      </h2>
      <div className="form-group">{children}</div>
    </section>
  );
}
