"use client";

import { useEffect, useRef, useState } from "react";
import { BrowserQRCodeReader, type IScannerControls } from "@zxing/browser";

type ScannerStatus = "idle" | "starting" | "ready" | "error";

export default function Scanner({ onText }: { onText: (text: string) => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const onTextRef = useRef(onText);
  const streamRef = useRef<MediaStream | null>(null);
  const controlsRef = useRef<IScannerControls | null>(null);
  const generationRef = useRef(0);
  const decodedRef = useRef(false);

  const [status, setStatus] = useState<ScannerStatus>("idle");
  const [error, setError] = useState("");
  const [imageError, setImageError] = useState("");

  onTextRef.current = onText;

  const stopCamera = () => {
    // Invalidate any getUserMedia/decode promise that is still in flight.
    generationRef.current += 1;
    controlsRef.current?.stop();
    controlsRef.current = null;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;

    const video = videoRef.current;
    if (video) {
      video.pause();
      video.srcObject = null;
    }
  };

  useEffect(() => {
    return () => {
      generationRef.current += 1;
      controlsRef.current?.stop();
      controlsRef.current = null;
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
      const video = videoRef.current;
      if (video) {
        video.pause();
        video.srcObject = null;
      }
    };
  }, []);

  const startCamera = async () => {
    // A retry always tears down the previous session before requesting a new one.
    stopCamera();
    const generation = generationRef.current;
    decodedRef.current = false;
    setError("");
    setStatus("starting");

    if (!window.isSecureContext) {
      setStatus("error");
      setError("Camera access requires HTTPS (or localhost). Open this app using a secure URL.");
      return;
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      setStatus("error");
      setError("This browser does not provide camera access. Use HTTPS in a supported browser, or upload a QR image.");
      return;
    }

    let acquiredStream: MediaStream | null = null;
    try {
      try {
        acquiredStream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            facingMode: { ideal: "environment" },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
        });
      } catch (firstError) {
        // Some webcams do not expose a rear-facing camera constraint.
        const name = firstError instanceof DOMException ? firstError.name : "";
        if (name === "NotAllowedError" || name === "NotFoundError" || name === "NotReadableError") {
          throw firstError;
        }
        acquiredStream = await navigator.mediaDevices.getUserMedia({ audio: false, video: true });
      }

      if (generation !== generationRef.current) {
        acquiredStream.getTracks().forEach((track) => track.stop());
        return;
      }

      streamRef.current = acquiredStream;
      const video = videoRef.current;
      if (!video) throw new Error("Scanner preview is not available. Close and reopen the scanner.");

      video.muted = true;
      video.playsInline = true;
      video.srcObject = acquiredStream;
      await video.play();

      if (generation !== generationRef.current) {
        acquiredStream.getTracks().forEach((track) => track.stop());
        return;
      }

      const reader = new BrowserQRCodeReader();
      const controls = await reader.decodeFromStream(acquiredStream, video, (result) => {
        if (!result || decodedRef.current || generation !== generationRef.current) return;
        decodedRef.current = true;
        const text = result.getText();
        stopCamera();
        setStatus("idle");
        onTextRef.current(text);
      });

      if (generation !== generationRef.current) {
        controls.stop();
        acquiredStream.getTracks().forEach((track) => track.stop());
        return;
      }

      controlsRef.current = controls;
      setStatus("ready");
    } catch (cause) {
      // Critical: release the camera even when decoder setup fails after getUserMedia succeeds.
      controlsRef.current?.stop();
      controlsRef.current = null;
      (acquiredStream ?? streamRef.current)?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
      const video = videoRef.current;
      if (video) {
        video.pause();
        video.srcObject = null;
      }

      if (generation !== generationRef.current) return;

      const name = cause instanceof DOMException ? cause.name : "";
      setStatus("error");
      if (name === "NotAllowedError" || name === "PermissionDeniedError") {
        setError("Camera permission is blocked. Allow camera access in your browser settings, then tap Try camera again.");
      } else if (name === "NotFoundError" || name === "DevicesNotFoundError") {
        setError("No camera was found on this device. You can upload a QR image or paste the payment code.");
      } else if (name === "NotReadableError" || name === "TrackStartError") {
        setError("The camera is busy or unavailable. Close other apps using the camera, then try again.");
      } else if (name === "AbortError") {
        setError("Camera startup was interrupted. Tap Try camera again.");
      } else {
        setError(cause instanceof Error ? cause.message : "Could not start the camera. Upload a QR image or paste the payment code instead.");
      }
    }
  };

  const handleImageUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    setImageError("");
    const url = URL.createObjectURL(file);
    try {
      const result = await new BrowserQRCodeReader().decodeFromImageUrl(url);
      onTextRef.current(result.getText());
    } catch {
      setImageError("No QR code found in that image. Try a sharper, well-lit image with the full QR visible.");
    } finally {
      URL.revokeObjectURL(url);
    }
  };

  return (
    <div className="scanner-widget">
      <div className="scanner-viewport">
        <video
          ref={videoRef}
          className="scanner-video"
          muted
          playsInline
          autoPlay
          aria-label="Live camera preview for scanning an OfflinePay payment QR code"
          onPlaying={() => setStatus((current) => current === "starting" ? "ready" : current)}
        />

        {status === "idle" && (
          <div className="scanner-fallback" role="status">
            <span className="scanner-camera-icon" aria-hidden="true">⌁</span>
            <p>Camera is off. Tap below when you're ready to scan a merchant QR.</p>
            <button type="button" className="scanner-retry" onClick={() => void startCamera()}>
              Start camera
            </button>
          </div>
        )}

        {status === "starting" && (
          <div className="scanner-overlay" role="status" aria-live="polite">
            <span>Opening camera… Please allow access if your browser asks.</span>
          </div>
        )}

        {status === "ready" && <div className="scanner-reticle" aria-hidden="true" />}

        {status === "error" && (
          <div className="scanner-fallback scanner-fallback-error" role="alert">
            <p>{error}</p>
            <button type="button" className="scanner-retry" onClick={() => void startCamera()}>
              Try camera again
            </button>
          </div>
        )}
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="sr-only"
        onChange={handleImageUpload}
      />
      <button
        type="button"
        className="scanner-upload"
        onClick={() => fileInputRef.current?.click()}
      >
        Upload QR image
      </button>
      {status === "ready" && (
        <button type="button" className="scanner-upload scanner-stop" onClick={() => { stopCamera(); setStatus("idle"); }}>
          Stop camera
        </button>
      )}
      {imageError && <p className="scanner-image-error" role="alert">{imageError}</p>}
    </div>
  );
}
