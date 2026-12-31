import { useSyncExternalStore } from "react";
import { useConfig } from "wagmi";
import { isRunning, onRunning } from "../lib/running";
import "./edge-glow.css";

/** Light that runs around the edge of the page while a transaction waits for its block. */
export function EdgeGlow() {
  const config = useConfig();
  const running = useSyncExternalStore(
    onRunning,
    () => isRunning(config),
    () => false,
  );
  return (
    <div
      className="edge-glow"
      data-running={running || undefined}
      aria-hidden="true"
    >
      {/* The top, right, bottom and left. */}
      <span />
      <span />
      <span />
      <span />
    </div>
  );
}
