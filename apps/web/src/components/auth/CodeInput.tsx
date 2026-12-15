"use client";

import { useRef } from "react";

// Six-digit one-time-code input: six boxes that behave like one field.
//   · numeric keypad on mobile (inputMode="numeric"), digits only
//   · `autocomplete="one-time-code"` so iOS / Android offer the code from
//     the email / SMS bar; an autofilled or pasted full code is spread
//     across the boxes from any position
//   · Backspace moves back, ←/→ move between boxes, Home/End jump
//   · grouped for screen readers with one label and per-digit labels

const LENGTH = 6;

type Props = {
  value: string;
  onChange: (value: string) => void;
  onComplete?: (value: string) => void;
  disabled?: boolean;
  invalid?: boolean;
  labelledBy?: string;
  autoFocus?: boolean;
};

export function CodeInput({ value, onChange, onComplete, disabled, invalid, labelledBy, autoFocus }: Props) {
  const refs = useRef<(HTMLInputElement | null)[]>([]);
  const digits = Array.from({ length: LENGTH }, (_, i) => value[i] ?? "");

  function focus(i: number) {
    const el = refs.current[Math.max(0, Math.min(LENGTH - 1, i))];
    el?.focus();
    el?.select();
  }

  function setFrom(index: number, incoming: string) {
    const clean = incoming.replace(/\D/g, "");
    if (!clean) return;
    // A full-length paste / autofill replaces everything regardless of box.
    const base = clean.length >= LENGTH ? "" : value.slice(0, index);
    const next = (base + clean).slice(0, LENGTH);
    onChange(next);
    if (next.length === LENGTH) {
      refs.current[LENGTH - 1]?.blur();
      onComplete?.(next);
    } else {
      focus(next.length);
    }
  }

  return (
    <div role="group" aria-labelledby={labelledBy} className="flex gap-2 justify-between">
      {digits.map((d, i) => (
        <input
          key={i}
          ref={(el) => {
            refs.current[i] = el;
          }}
          value={d}
          disabled={disabled}
          autoFocus={autoFocus && i === 0}
          inputMode="numeric"
          pattern="[0-9]*"
          autoComplete={i === 0 ? "one-time-code" : "off"}
          maxLength={i === 0 ? LENGTH : 1}
          aria-label={`Digit ${i + 1} of ${LENGTH}`}
          aria-invalid={invalid || undefined}
          className={`w-11 h-14 sm:w-12 text-center text-xl font-semibold font-mono rounded-lg bg-surface-100 text-white border ${
            invalid ? "border-red-500/70" : "border-surface-300"
          } focus:outline-none focus:ring-2 focus:ring-brand-500 disabled:opacity-50`}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => {
            const v = e.target.value;
            if (v === "") {
              onChange(value.slice(0, i) + value.slice(i + 1));
              return;
            }
            setFrom(i, v);
          }}
          onPaste={(e) => {
            e.preventDefault();
            setFrom(i, e.clipboardData.getData("text"));
          }}
          onKeyDown={(e) => {
            if (e.key === "Backspace" && !digits[i] && i > 0) {
              e.preventDefault();
              onChange(value.slice(0, i - 1));
              focus(i - 1);
            } else if (e.key === "ArrowLeft") {
              e.preventDefault();
              focus(i - 1);
            } else if (e.key === "ArrowRight") {
              e.preventDefault();
              focus(i + 1);
            } else if (e.key === "Home") {
              e.preventDefault();
              focus(0);
            } else if (e.key === "End") {
              e.preventDefault();
              focus(LENGTH - 1);
            }
          }}
        />
      ))}
    </div>
  );
}
