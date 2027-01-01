import { encode } from "@heartdapp/qr";
import { useMemo } from "react";

/** Always dark on white, because many wallet cameras cannot read the reverse. */
export function QrCode({ value, label }: { value: string; label: string }) {
  const qr = useMemo(() => {
    try {
      const { data, size } = encode(value, { ecc: "M", border: 0 });
      const path = data
        .flatMap((row, y) =>
          row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : "")),
        )
        .join("");
      return { size, path };
    } catch {
      return undefined;
    }
  }, [value]);

  if (!qr) return null;

  return (
    <svg
      className="qr-code"
      viewBox={`0 0 ${qr.size} ${qr.size}`}
      shapeRendering="crispEdges"
      role="img"
      aria-label={label}
    >
      <path d={qr.path} />
    </svg>
  );
}
