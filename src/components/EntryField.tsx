import { Children, cloneElement, isValidElement, useId, type ReactElement, type ReactNode } from "react";
import { InfoTip } from "./InfoTip";
import "./EntryField.css";

/**
 * A labelled input, with a line of help under it or a sentence behind the ⓘ
 * beside its label — the short one for what a reader may skip, the tip for
 * what explains the field itself.
 *
 * The label names the control through `htmlFor` rather than by wrapping it: the
 * ⓘ is a button, and a button inside a `<label>` is named by that label too —
 * "API key" would fetch two elements. The id goes to the first child, since a
 * field may carry something else under its input (a key it makes). `menu` is a
 * Dropdown, whose trigger names itself, so it gets no `htmlFor` and no id, and
 * its children are left as they are.
 */
export function Field({
  label,
  hint,
  info,
  menu,
  children,
}: {
  label: string;
  hint?: ReactNode;
  /** A sentence of explanation on the label's own ⓘ; hover, focus or a click shows it. */
  info?: string;
  menu?: boolean;
  children: ReactNode;
}) {
  const id = useId();
  const [first, ...rest] = Children.toArray(children);
  // The control that the label names: the first child, when it can carry an id.
  const control =
    menu || !isValidElement(first) ? children : [cloneElement(first as ReactElement<{ id?: string }>, { id }), ...rest];

  return (
    <div className="entry-field">
      <span className="entry-label">
        {menu ? label : <label htmlFor={id}>{label}</label>}
        {info && <InfoTip text={info} />}
      </span>
      {control}
      {hint && <span className="entry-hint">{hint}</span>}
    </div>
  );
}
