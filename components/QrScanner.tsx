"use client";
import { useEffect, useRef, useState } from "react";
import jsQR from "jsqr";

/**
 * Live camera QR reader. Uses jsQR on video frames, so it works on Android and
 * iPhone browsers alike (no BarcodeDetector needed). Needs https or localhost.
 * If the phone sleeps or another app takes the camera, it restarts the camera
 * when the page is visible again; a "Restart camera" button is there as a backup.
 */
export default function QrScanner({ onCode, paused }: { onCode: (text: string) => void; paused: boolean }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pausedRef = useRef(paused);
  const onCodeRef = useRef(onCode);
  const [problem, setProblem] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  pausedRef.current = paused;
  onCodeRef.current = onCode;

  useEffect(() => {
    let stream: MediaStream | null = null;
    let frame = 0;
    let lastScan = 0;
    let stopped = false;
    let starting = false;

    const isLive = () => !!stream && stream.getVideoTracks().some((t) => t.readyState === "live");

    async function start() {
      if (starting || stopped) return;
      starting = true;
      stream?.getTracks().forEach((t) => t.stop()); // stop() does not fire "ended"
      stream = null;
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          setProblem("This browser can't use the camera here. Open the counter over https, or use the pass text box below.");
          return;
        }
        let next: MediaStream;
        try {
          next = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
            audio: false,
          });
        } catch (e) {
          const name = e instanceof DOMException ? e.name : "";
          setProblem(
            name === "NotAllowedError"
              ? "Camera permission was refused. Allow the camera for this site in the browser settings, then tap Restart camera."
              : "Couldn't start the camera. Check no other app is using it, then tap Restart camera.",
          );
          return;
        }
        if (stopped) {
          next.getTracks().forEach((t) => t.stop());
          return;
        }
        stream = next;
        // If the camera is taken away (call, other app), try again once we're visible.
        next.getVideoTracks().forEach((t) => {
          t.addEventListener("ended", () => {
            if (!stopped && document.visibilityState === "visible") setTimeout(start, 500);
          });
          // Some phones "mute" the camera instead of ending it. If it stays muted, restart.
          t.addEventListener("mute", () => {
            setTimeout(() => {
              if (!stopped && t.muted && document.visibilityState === "visible") start();
            }, 3000);
          });
        });
        const video = videoRef.current;
        if (video) {
          video.srcObject = next;
          await video.play().catch(() => {});
        }
        setProblem(null);
      } finally {
        starting = false;
      }
    }

    function onVisible() {
      if (document.visibilityState !== "visible" || stopped) return;
      if (!isLive() || stream?.getVideoTracks().some((t) => t.muted)) start();
      else videoRef.current?.play().catch(() => {});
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

    document.addEventListener("visibilitychange", onVisible);
    frame = requestAnimationFrame(tick);
    start();
    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", onVisible);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [attempt]);

  return (
    <div className="scanner">
      <video ref={videoRef} playsInline muted hidden={!!problem} aria-label="Camera view for scanning Meal Passes" />
      {problem ? (
        <div className="scanner-problem">
          <p>{problem}</p>
          <button type="button" className="saffron" onClick={() => setAttempt((a) => a + 1)}>
            Restart camera
          </button>
        </div>
      ) : (
        <>
          <div className="scanner-frame" aria-hidden />
          {/* Always there, in case the picture freezes without an error. */}
          <button type="button" className="soft scanner-restart" onClick={() => setAttempt((a) => a + 1)}>
            Restart camera
          </button>
        </>
      )}
      <canvas ref={canvasRef} hidden />
    </div>
  );
}
