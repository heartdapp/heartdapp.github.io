import { encode } from "@heartdapp/qr";
import { useMemo } from "react";
import type { Address } from "viem";
import { useTranslate } from "../i18n";
import { isDemo } from "../lib/demo";
import { useCopy } from "../lib/use-copy";

/** The width of the squares that cameras look for in three of the corners. */
const FINDER = 7;
const DOT_RADIUS = 0.4;

/** A QR code drawn as dots, with rounded corner squares. */
function DottedQr({ value }: { value: string }) {
  const qr = useMemo(() => {
    try {
      const { data, size } = encode(value, { ecc: "M", border: 0 });
      const far = size - FINDER;
      const finders = [
        [0, 0],
        [far, 0],
        [0, far],
      ] as const;
      const inFinder = (x: number, y: number) =>
        finders.some(
          ([left, top]) =>
            x >= left && x < left + FINDER && y >= top && y < top + FINDER,
        );
      const r = DOT_RADIUS;
      const dots = data
        .flatMap((row, y) =>
          row.map((dark, x) =>
            dark && !inFinder(x, y)
              ? `M${x + 0.5 - r} ${y + 0.5}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`
              : "",
          ),
        )
        .join("");
      return { size, dots, finders };
    } catch {
      return undefined;
    }
  }, [value]);

  if (!qr) return null;

  return (
    <svg
      className="receive-qr"
      viewBox={`0 0 ${qr.size} ${qr.size}`}
      aria-hidden="true"
    >
      <path d={qr.dots} />
      {qr.finders.map(([x, y]) => (
        <g key={`${x} ${y}`}>
          <rect
            className="receive-finder"
            x={x + 0.5}
            y={y + 0.5}
            width={FINDER - 1}
            height={FINDER - 1}
            rx={1.75}
          />
          <rect x={x + 2} y={y + 2} width={3} height={3} rx={0.6} />
        </g>
      ))}
    </svg>
  );
}

/** An address as a QR code and as text, for receiving to it. Pressing anywhere on it copies it. */
export function ReceiveAddress({
  address,
  code = address,
}: {
  address: Address;
  /** What the QR code and a copy hold, when that must not be the address. */
  code?: string;
}) {
  const t = useTranslate();
  const [copied, copy] = useCopy();
  // Always guard the keyless demo burn address internally so no caller can emit a real QR or copy.
  const demo = isDemo(address);
  const safeCode = demo ? t("receiveDemo") : code;

  return (
    <button type="button" className="receive" onClick={() => copy(safeCode)}>
      <span className="visually-hidden">{demo ? safeCode : address}</span>
      <span className="receive-body" aria-hidden="true">
        <DottedQr value={safeCode} />
        {/* Seven rows of six. The ends stand out, because they are what people compare. */}
        <span className="receive-text">
          <strong>{address.slice(0, 6)}</strong>
          {address.slice(6, -4)}
          <strong>{address.slice(-4)}</strong>
        </span>
      </span>
      <span className="receive-badge" aria-live="polite">
        {copied ? t("copied") : t("tapToCopy")}
      </span>
    </button>
  );
}
