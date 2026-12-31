import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { Address } from "viem";
import { useTranslate } from "../i18n";
import type { MessageKey } from "../i18n/en";
import { parseAddress } from "../lib/saved-wallets";

const SCAN_EVERY_MS = 150;
/** Enough to read a code, and small enough to read it quickly on a phone. */
const MAX_IMAGE_PX = 640;

/** Reads an address from a QR code. The picture is read in the page and never leaves it. */
export function ScanPanel({ onScan }: { onScan: (address: Address) => void }) {
  const t = useTranslate();
  const video = useRef<HTMLVideoElement>(null);
  const [mirrored, setMirrored] = useState(false);
  const [problem, setProblem] = useState<MessageKey>();
  const found = useEffectEvent(onScan);

  useEffect(() => {
    let disposed = false;
    let stream: MediaStream | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      disposed = true;
      clearTimeout(timer);
      for (const track of stream?.getTracks() ?? []) track.stop();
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

      const { decodeQR } = await import("qr/decode.js");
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
          const address = text && parseAddress(text);
          if (address) {
            stop();
            found(address);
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
  }, []);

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
