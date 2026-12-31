import type { ReactNode } from "react";

/** Equal-width options with a pill that slides to the chosen one. */
export function SegmentedControl<T extends string | number>({
  label,
  options,
  value,
  disabled,
  onChange,
}: {
  label: string;
  options: readonly { value: T; label: string; icon?: ReactNode }[];
  /** No pill shows when this is not one of the options. */
  value: T | undefined;
  disabled?: boolean;
  onChange: (value: T) => void;
}) {
  const index = options.findIndex((option) => option.value === value);

  return (
    <fieldset className="segments" aria-label={label} disabled={disabled}>
      {index >= 0 && (
        <span
          className="segments-pill"
          style={{
            width: `calc((100% - 2 * var(--segments-inset)) / ${options.length})`,
            transform: `translateX(calc(var(--dir, 1) * ${index * 100}%))`,
          }}
        />
      )}
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
        >
          {option.icon}
          {option.label}
        </button>
      ))}
    </fieldset>
  );
}
