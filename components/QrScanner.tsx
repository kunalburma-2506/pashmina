"use client";
import { useEffect, useRef, useState } from "react";
import jsQR from "jsqr";

/**
 * Live camera QR reader. Uses jsQR on video frames, so it works on Android and
 * iPhone browsers alike (no BarcodeDetector needed). Needs https or localhost.
 */
export default function QrScanner({ onCode, paused }: { onCode: (text: string) => void; paused: boolean }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pausedRef = useRef(paused);
  const onCodeRef = useRef(onCode);
  const [problem, setProblem] = useState<string | null>(null);

  pausedRef.current = paused;
  onCodeRef.current = onCode;

  useEffect(() => {
    let stream: MediaStream | null = null;
    let frame = 0;
    let lastScan = 0;
    let stopped = false;

    async function start() {
      if (!navigator.mediaDevices?.getUserMedia) {
        setProblem("This browser can't use the camera here. Open the counter over https, or type/paste the pass below.");
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        });
      } catch (e) {
        const name = e instanceof DOMException ? e.name : "";
        setProblem(
          name === "NotAllowedError"
            ? "Camera permission was refused. Allow the camera for this site in the browser settings, then reload."
            : "Couldn't start the camera. Check no other app is using it, then reload.",
        );
        return;
      }
      if (stopped) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const video = videoRef.current;
      if (!video) return;
      video.srcObject = stream;
      await video.play().catch(() => {});
      frame = requestAnimationFrame(tick);
    }

    function tick(now: number) {
      if (stopped) return;
      frame = requestAnimationFrame(tick);
      // About 7 scans a second is plenty and keeps old phones cool.
      if (pausedRef.current || now - lastScan < 140) return;
      lastScan = now;
      const video = videoRef.current;
      const canvas = canvasRef.current;
      if (!video || !canvas || video.readyState < 2 || !video.videoWidth) return;
      const scale = Math.min(1, 640 / video.videoWidth);
      const w = Math.round(video.videoWidth * scale);
      const h = Math.round(video.videoHeight * scale);
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;
      ctx.drawImage(video, 0, 0, w, h);
      const code = jsQR(ctx.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: "dontInvert" });
      if (code?.data) onCodeRef.current(code.data);
    }

    start();
    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  return (
    <div className="scanner">
      {problem ? (
        <p className="scanner-problem">{problem}</p>
      ) : (
        <>
          <video ref={videoRef} playsInline muted aria-label="Camera view for scanning Meal Passes" />
          <div className="scanner-frame" aria-hidden />
        </>
      )}
      <canvas ref={canvasRef} hidden />
    </div>
  );
}
