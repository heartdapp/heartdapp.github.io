import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { Address } from "viem";
import { useTranslate } from "../i18n";
import type { MessageKey } from "../i18n/en";
import { parsePaymentTarget } from "../lib/saved-wallets";

const SCAN_EVERY_MS = 150;
/** Enough to read a code, and small enough to read it quickly on a phone. */
const MAX_IMAGE_PX = 640;

/** Reads an address from a QR code. The picture is read in the page and never leaves it. */
export function ScanPanel({
  onScan,
  active = true,
}: {
  onScan: (address: Address, chainId?: 1 | 369) => void;
  /** Stops the camera and ignores decode callbacks immediately when the screen is leaving. */
  active?: boolean;
}) {
  const t = useTranslate();
  const video = useRef<HTMLVideoElement>(null);
  const [mirrored, setMirrored] = useState(false);
  const [problem, setProblem] = useState<MessageKey>();
  const found = useEffectEvent(onScan);

  useEffect(() => {
    if (!active) return;
    let disposed = false;
    let stream: MediaStream | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      disposed = true;
      clearTimeout(timer);
      for (const track of stream?.getTracks() ?? []) track.stop();
      if (video.current && video.current.srcObject === stream) {
        video.current.srcObject = null;
      }
    };

    const start = async () => {
      const camera = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: "environment" } },
      });
      stream = camera;
      const player = video.current;
      if (disposed || !player) return stop();
      // A camera facing you is easier to aim when it acts like a mirror.
      const [track] = camera.getVideoTracks();
      setMirrored(track?.getSettings().facingMode !== "environment");
      player.srcObject = camera;
      player.play().catch(() => {}); // It was removed before it could start.

      const { decodeQR } = await import("@heartdapp/qr/decode");
      if (disposed) return stop();
      const canvas = document.createElement("canvas");
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (!context) throw new Error("This browser cannot read pictures.");

      const scan = () => {
        if (disposed) return;
        // The square in the middle, which is what the screen shows.
        const { videoWidth, videoHeight } = player;
        const crop = Math.min(videoWidth, videoHeight);
        if (crop > 0) {
          const size = Math.min(crop, MAX_IMAGE_PX);
          canvas.width = size;
          canvas.height = size;
          context.drawImage(
            player,
            (videoWidth - crop) / 2,
            (videoHeight - crop) / 2,
            crop,
            crop,
            0,
            0,
            size,
            size,
          );
          let text: string | undefined;
          try {
            text = decodeQR(context.getImageData(0, 0, size, size));
          } catch {
            // There is no code in this picture.
          }
          if (disposed) return;
          const target = text ? parsePaymentTarget(text) : undefined;
          if (target) {
            stop();
            found(target.address, target.chainId);
            return;
          }
          if (text) setProblem("scanNotAddress");
        }
        timer = setTimeout(scan, SCAN_EVERY_MS);
      };
      scan();
    };

    start().catch((error: unknown) => {
      if (disposed) return;
      stop();
      const { name } = error as Error;
      setProblem(
        name === "NotAllowedError"
          ? "cameraBlocked"
          : name === "NotFoundError"
            ? "cameraNone"
            : "cameraFailed",
      );
    });
    return stop;
  }, [active]);

  return (
    <>
      <div className="scan-view">
        <video ref={video} data-mirrored={mirrored} muted playsInline />
      </div>
      <p className="pairing-hint" role="status">
        {t(problem ?? "scanAddressHint")}
      </p>
    </>
  );
}
