import { useCallback, useEffect, useRef, useState } from 'react';
import { BarcodeDetector as PolyfillBarcodeDetector } from 'barcode-detector/ponyfill';
import jsQR from 'jsqr';
import { api } from '../api.js';

const QR_PAYLOAD_REGEX = /^[0-9A-Z]{12}:[A-Za-z0-9_-]+$/;
const DECODE_INTERVAL_MS = 100; // ~10 decodes/s

function isDebugEnabled() {
  try {
    return new URLSearchParams(window.location.search).get('debug') === '1';
  } catch {
    return false;
  }
}

function clampAndStep(value, min, max, step) {
  let v = Math.min(max, Math.max(min, value));
  if (typeof step === 'number' && step > 0) {
    v = min + Math.round((v - min) / step) * step;
    v = Math.min(max, Math.max(min, Number(v.toFixed(4))));
  }
  return v;
}

function computeGuideCropRect(video, boxEl, reticleEl) {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh || !boxEl || !reticleEl) {
    const size = Math.min(vw, vh);
    return {
      sx: Math.round((vw - size) / 2),
      sy: Math.round((vh - size) / 2),
      sw: size,
      sh: size,
    };
  }
  const boxRect = boxEl.getBoundingClientRect();
  const retRect = reticleEl.getBoundingClientRect();
  if (!boxRect.width || !boxRect.height || !retRect.width || !retRect.height) {
    const size = Math.min(vw, vh);
    return {
      sx: Math.round((vw - size) / 2),
      sy: Math.round((vh - size) / 2),
      sw: size,
      sh: size,
    };
  }
  // Account for object-fit: cover scaling on the <video> element
  const scale = Math.max(boxRect.width / vw, boxRect.height / vh);
  const offsetX = (boxRect.width - vw * scale) / 2;
  const offsetY = (boxRect.height - vh * scale) / 2;

  const sx = Math.max(0, Math.round((retRect.left - boxRect.left - offsetX) / scale));
  const sy = Math.max(0, Math.round((retRect.top - boxRect.top - offsetY) / scale));
  const sw = Math.min(vw - sx, Math.max(1, Math.round(retRect.width / scale)));
  const sh = Math.min(vh - sy, Math.max(1, Math.round(retRect.height / scale)));
  return { sx, sy, sw, sh };
}

function buildContrastGrayscaleImageData(src) {
  const { data, width, height } = src;
  const out = new Uint8ClampedArray(data.length);
  const lum = new Uint8Array(width * height);
  let minL = 255;
  let maxL = 0;

  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    const l = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
    lum[p] = l;
    if (l < minL) minL = l;
    if (l > maxL) maxL = l;
  }

  const range = maxL - minL;
  const scale = range > 0 ? 255 / range : 0;

  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    const v = range > 0 ? Math.min(255, Math.max(0, Math.round((lum[p] - minL) * scale))) : lum[p];
    out[i] = v;
    out[i + 1] = v;
    out[i + 2] = v;
    out[i + 3] = 255;
  }

  return new ImageData(out, width, height);
}

function buildInvertedImageData(src) {
  const { data, width, height } = src;
  const out = new Uint8ClampedArray(data.length);
  for (let i = 0; i < data.length; i += 4) {
    out[i] = 255 - data[i];
    out[i + 1] = 255 - data[i + 1];
    out[i + 2] = 255 - data[i + 2];
    out[i + 3] = 255;
  }
  return new ImageData(out, width, height);
}

async function initQrDetector() {
  if (typeof window !== 'undefined' && 'BarcodeDetector' in window) {
    try {
      const formats = await window.BarcodeDetector.getSupportedFormats();
      if (formats.includes('qr_code')) {
        return {
          name: 'native-barcode-detector',
          detector: new window.BarcodeDetector({ formats: ['qr_code'] }),
        };
      }
    } catch {
      // Fall through to polyfill
    }
  }

  try {
    const detector = new PolyfillBarcodeDetector({ formats: ['qr_code'] });
    return { name: 'zxing-wasm-polyfill', detector };
  } catch {
    return { name: 'jsqr', detector: null };
  }
}

async function checkPermissionState(name) {
  if (!navigator.permissions || !navigator.permissions.query) return 'prompt';
  try {
    const res = await navigator.permissions.query({ name });
    return res.state;
  } catch {
    return 'prompt';
  }
}

function getCurrentPosition(options) {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error('Geolocation is not supported in this browser.'));
      return;
    }
    navigator.geolocation.getCurrentPosition(resolve, reject, options);
  });
}

function watchBestPosition({ targetAccuracyM = 30, timeoutMs = 10000, onProgress, signal } = {}) {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error('Geolocation is not supported in this browser.'));
      return;
    }

    let bestPos = null;
    let lastErr = null;
    let settled = false;
    let watchId = null;
    let timerId = null;

    const cleanup = () => {
      if (watchId !== null) {
        navigator.geolocation.clearWatch(watchId);
        watchId = null;
      }
      if (timerId !== null) {
        clearTimeout(timerId);
        timerId = null;
      }
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
    };

    const finish = (pos, err) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (pos) resolve(pos);
      else reject(err || new Error('Location timed out'));
    };

    const onAbort = () => finish(null, new Error('Cancelled'));
    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }

    watchId = navigator.geolocation.watchPosition(
      (pos) => {
        if (
          !bestPos ||
          (typeof pos.coords.accuracy === 'number' &&
            pos.coords.accuracy < (bestPos.coords.accuracy ?? Infinity))
        ) {
          bestPos = pos;
        }
        if (onProgress && typeof pos.coords.accuracy === 'number') {
          onProgress(Math.round(pos.coords.accuracy));
        }
        if (typeof pos.coords.accuracy === 'number' && pos.coords.accuracy <= targetAccuracyM) {
          finish(bestPos);
        }
      },
      (err) => {
        lastErr = err;
        if (err.code === 1) {
          // PERMISSION_DENIED: fail immediately
          finish(null, err);
        }
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: timeoutMs }
    );

    timerId = setTimeout(() => {
      finish(bestPos, lastErr);
    }, timeoutMs);
  });
}

export function ScanFlow({ onBackHome }) {
  const [phase, setPhase] = useState('setup'); // setup | scanning | locating | receipt
  const [classes, setClasses] = useState([]);
  const [selectedClassId, setSelectedClassId] = useState('');
  const [loadingClasses, setLoadingClasses] = useState(true);
  const [permState, setPermState] = useState({ camera: 'prompt', geolocation: 'prompt' });
  const [requestingPerms, setRequestingPerms] = useState(false);

  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [receipt, setReceipt] = useState(null);
  const [pendingAttemptId, setPendingAttemptId] = useState(null);

  const [exposureCtrl, setExposureCtrl] = useState(null); // { min, max, step, value }
  const [zoomCtrl, setZoomCtrl] = useState(null); // { min, max, step, value }
  const debugMode = isDebugEnabled();
  const [debugInfo, setDebugInfo] = useState({
    resolution: '0x0',
    decoder: 'init',
    dps: 0,
    lastResult: 'none',
    focus: 'n/a',
    exposure: 'n/a',
    zoom: 'n/a',
  });

  const videoRef = useRef(null);
  const boxRef = useRef(null);
  const reticleRef = useRef(null);
  const canvasRef = useRef(null);
  const fullCanvasRef = useRef(null);
  const streamRef = useRef(null);
  const trackRef = useRef(null);
  const rafRef = useRef(null);
  const vfcRef = useRef(null);
  const inFlightRef = useRef(false);
  const lastRejectedRef = useRef({ payload: '', ts: 0 });
  const geoAbortRef = useRef(null);

  const stopCamera = useCallback(() => {
    if (vfcRef.current !== null && videoRef.current?.cancelVideoFrameCallback) {
      videoRef.current.cancelVideoFrameCallback(vfcRef.current);
      vfcRef.current = null;
    }
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    trackRef.current = null;
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setExposureCtrl(null);
    setZoomCtrl(null);
  }, []);

  // Always stop camera and abort any pending geolocation watch when leaving ScanFlow
  useEffect(() => {
    return () => {
      stopCamera();
      if (geoAbortRef.current) geoAbortRef.current.abort();
    };
  }, [stopCamera]);

  useEffect(() => {
    let active = true;
    Promise.all([
      api.listClasses(),
      checkPermissionState('camera'),
      checkPermissionState('geolocation'),
    ])
      .then(([clsData, cam, geo]) => {
        if (!active) return;
        const live = (clsData.classes || []).filter((c) => c.active_session);
        setClasses(live);
        if (live.length > 0) setSelectedClassId(String(live[0].id));
        setPermState({ camera: cam, geolocation: geo });
      })
      .catch((err) => {
        if (active) setErrorMsg(err.message || 'Failed to load classes');
      })
      .finally(() => {
        if (active) setLoadingClasses(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const submitLocation = useCallback(
    async (attemptId) => {
      setPendingAttemptId(attemptId);
      setPhase('locating');
      setErrorMsg('');
      setStatusMsg('Getting precise location...');

      if (geoAbortRef.current) geoAbortRef.current.abort();
      const abortCtrl = new AbortController();
      geoAbortRef.current = abortCtrl;

      let pos;
      try {
        pos = await watchBestPosition({
          targetAccuracyM: 30,
          timeoutMs: 10000,
          signal: abortCtrl.signal,
          onProgress: (accM) => {
            setStatusMsg(`Getting precise location... (±${accM} m)`);
          },
        });
      } catch (geoErr) {
        if (abortCtrl.signal.aborted) return;
        setStatusMsg('');
        setErrorMsg(
          `Location failed (${geoErr.message}). Enable Precise Location in your browser settings and retry.`
        );
        setPhase('retry_location');
        return;
      }

      setStatusMsg('Verifying classroom location...');
      try {
        const res = await api.submitLocation(attemptId, {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
        });
        setPendingAttemptId(null);
        setReceipt(res);
        setStatusMsg('');
        setPhase('receipt');
      } catch (err) {
        setStatusMsg('');
        if (err.status === 422) {
          const reason = err.data?.reason;
          const dist = err.data?.distanceM;
          const rad = err.data?.radiusM;
          const acc = err.data?.accuracyM;

          if (reason === 'low_accuracy') {
            const approxHint =
              typeof acc === 'number' && acc > 1000
                ? ' Your browser may only have approximate location — enable Precise Location in site settings.'
                : '';
            setErrorMsg(
              `GPS signal too weak (±${acc ?? '?'} m). Move near a window and retry.${approxHint}`
            );
            setPhase('retry_location');
            return;
          }

          if (reason === 'outside_geofence' && dist !== null && dist !== undefined && rad !== null && rad !== undefined) {
            setErrorMsg(`You're about ${dist} m from the classroom (limit ${rad} m)`);
          } else {
            setErrorMsg(err.message || "You're not in the classroom");
          }
          setPendingAttemptId(null);
          setPhase('scanning');
        } else if (err.status === 409) {
          setPendingAttemptId(null);
          if (err.data?.error === 'no_open_session') {
            onBackHome('Session has closed');
          } else {
            onBackHome('Already marked for this session');
          }
        } else if (err.status === 400 || err.status === 404) {
          setPendingAttemptId(null);
          setErrorMsg('Took too long, scan again');
          setPhase('scanning');
        } else {
          setPendingAttemptId(null);
          setErrorMsg(err.message || 'Location verification failed');
          setPhase('scanning');
        }
      }
    },
    [onBackHome]
  );

  const handleDecodedQr = useCallback(
    async (rawText) => {
      const trimmed = (rawText || '').trim();
      if (!QR_PAYLOAD_REGEX.test(trimmed)) {
        setStatusMsg('Unrecognized QR format — keep scanning');
        return;
      }

      const now = Date.now();
      if (
        lastRejectedRef.current.payload === trimmed &&
        now - lastRejectedRef.current.ts < 1500
      ) {
        return;
      }

      if (inFlightRef.current) return;
      inFlightRef.current = true;
      setErrorMsg('');
      setStatusMsg('Verifying QR code...');

      try {
        const data = await api.scanQr(Number(selectedClassId), trimmed);
        stopCamera();
        inFlightRef.current = false;
        await submitLocation(data.attemptId);
      } catch (err) {
        inFlightRef.current = false;
        if (err.status === 400) {
          lastRejectedRef.current = { payload: trimmed, ts: Date.now() };
          setStatusMsg('Code expired, scan the new one');
        } else if (err.status === 403) {
          setErrorMsg("You're not enrolled in this class");
          setStatusMsg('');
        } else if (err.status === 409) {
          stopCamera();
          if (err.data?.error === 'no_open_session') {
            onBackHome('No live session for this class');
          } else {
            onBackHome('Already marked for this session');
          }
        } else {
          setErrorMsg(err.message || 'QR verification failed');
          setStatusMsg('');
        }
      }
    },
    [onBackHome, selectedClassId, stopCamera, submitLocation]
  );

  // Manage camera & QR decode loop when phase === 'scanning'
  useEffect(() => {
    if (phase !== 'scanning') {
      stopCamera();
      return;
    }

    let cancelled = false;
    let lastDecodeMs = 0;
    let windowStartMs = performance.now();
    let windowDecodes = 0;
    let lastSeenResult = 'none';
    let focusLabel = 'n/a';
    let exposureLabel = 'n/a';
    let zoomLabel = 'n/a';

    async function startScanner() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setErrorMsg('Camera access requires HTTPS and a modern browser.');
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
          },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        const [videoTrack] = stream.getVideoTracks();
        trackRef.current = videoTrack || null;

        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        await video.play();

        if (videoTrack && typeof videoTrack.getCapabilities === 'function') {
          try {
            const caps = videoTrack.getCapabilities() || {};
            const advanced = [];

            if (Array.isArray(caps.focusMode) && caps.focusMode.includes('continuous')) {
              advanced.push({ focusMode: 'continuous' });
              focusLabel = 'continuous';
            }

            if (
              caps.exposureCompensation &&
              typeof caps.exposureCompensation.min === 'number' &&
              typeof caps.exposureCompensation.max === 'number' &&
              caps.exposureCompensation.max > caps.exposureCompensation.min
            ) {
              const { min, max, step = 0.1 } = caps.exposureCompensation;
              const initialExp = clampAndStep(min + 0.25 * (max - min), min, max, step);
              advanced.push({ exposureCompensation: initialExp });
              exposureLabel = String(initialExp);
              setExposureCtrl({ min, max, step: step > 0 ? step : 0.1, value: initialExp });
            }

            if (
              caps.zoom &&
              typeof caps.zoom.min === 'number' &&
              typeof caps.zoom.max === 'number' &&
              caps.zoom.max > caps.zoom.min
            ) {
              const { min, max, step = 0.1 } = caps.zoom;
              const initialZoom = clampAndStep(1.5, min, max, step);
              advanced.push({ zoom: initialZoom });
              zoomLabel = `${initialZoom}x`;
              setZoomCtrl({ min, max, step: step > 0 ? step : 0.1, value: initialZoom });
            }

            if (advanced.length > 0 && typeof videoTrack.applyConstraints === 'function') {
              await videoTrack.applyConstraints({ advanced }).catch(() => {});
            }
          } catch {
            // Ignore unsupported camera constraints on older devices
          }
        }

        const { name: decoderName, detector } = await initQrDetector();
        if (cancelled) return;

        let activeDecoderName = decoderName;

        const detectFromCanvas = async (canvas, imageDataOverride = null) => {
          if (detector) {
            try {
              const codes = await detector.detect(canvas);
              if (Array.isArray(codes) && codes.length > 0) {
                for (const c of codes) {
                  const fmt = (c.format || 'qr_code').toLowerCase();
                  if (fmt !== 'qr_code') continue;
                  const val = (c.rawValue || '').trim();
                  if (val) {
                    lastSeenResult = val;
                    if (QR_PAYLOAD_REGEX.test(val)) return val;
                  }
                }
              }
              return null;
            } catch {
              // Fall back to jsQR if detector throws on this platform
              activeDecoderName = 'jsqr-fallback';
            }
          }

          const img =
            imageDataOverride ||
            canvas.getContext('2d', { willReadFrequently: true }).getImageData(
              0,
              0,
              canvas.width,
              canvas.height
            );
          const code = jsQR(img.data, img.width, img.height, {
            inversionAttempts: 'attemptBoth',
          });
          if (code && code.data) {
            const val = code.data.trim();
            lastSeenResult = val;
            if (QR_PAYLOAD_REGEX.test(val)) return val;
          }
          return null;
        };

        const scheduleNext = () => {
          if (cancelled) return;
          const v = videoRef.current;
          if (v && typeof v.requestVideoFrameCallback === 'function') {
            vfcRef.current = v.requestVideoFrameCallback(() => {
              vfcRef.current = null;
              tick();
            });
          } else {
            rafRef.current = requestAnimationFrame(() => {
              rafRef.current = null;
              tick();
            });
          }
        };

        const tick = async () => {
          if (cancelled) return;
          const v = videoRef.current;
          const now = performance.now();

          if (
            v &&
            v.readyState >= 2 &&
            v.videoWidth > 0 &&
            !inFlightRef.current &&
            now - lastDecodeMs >= DECODE_INTERVAL_MS
          ) {
            lastDecodeMs = now;
            windowDecodes += 1;

            try {
              const cropCanvas = canvasRef.current;
              const fullCanvas = fullCanvasRef.current;

              let matched = null;
              if (cropCanvas) {
                const { sx, sy, sw, sh } = computeGuideCropRect(
                  v,
                  boxRef.current,
                  reticleRef.current
                );
                if (cropCanvas.width !== sw || cropCanvas.height !== sh) {
                  cropCanvas.width = sw;
                  cropCanvas.height = sh;
                }
                const cCtx = cropCanvas.getContext('2d', { willReadFrequently: true });

                // (a) Centre crop matching guide box at native resolution
                cCtx.drawImage(v, sx, sy, sw, sh, 0, 0, sw, sh);
                const rawCrop = cCtx.getImageData(0, 0, sw, sh);
                matched = await detectFromCanvas(cropCanvas, rawCrop);

                // (b) Contrast-stretched grayscale crop
                if (!matched) {
                  const grayImg = buildContrastGrayscaleImageData(rawCrop);
                  cCtx.putImageData(grayImg, 0, 0);
                  matched = await detectFromCanvas(cropCanvas, grayImg);
                }

                // (c) Inverted crop
                if (!matched) {
                  const invImg = buildInvertedImageData(rawCrop);
                  cCtx.putImageData(invImg, 0, 0);
                  matched = await detectFromCanvas(cropCanvas, invImg);
                }
              }

              // (d) Full frame
              if (!matched && fullCanvas) {
                if (fullCanvas.width !== v.videoWidth || fullCanvas.height !== v.videoHeight) {
                  fullCanvas.width = v.videoWidth;
                  fullCanvas.height = v.videoHeight;
                }
                const fCtx = fullCanvas.getContext('2d', { willReadFrequently: true });
                fCtx.drawImage(v, 0, 0, fullCanvas.width, fullCanvas.height);
                matched = await detectFromCanvas(fullCanvas);
              }

              if (matched) {
                await handleDecodedQr(matched);
              }
            } catch {
              // Ignore transient frame decode errors
            }

            if (debugMode && now - windowStartMs >= 1000) {
              const dps = Math.round((windowDecodes * 1000) / (now - windowStartMs));
              windowStartMs = now;
              windowDecodes = 0;
              const settings = trackRef.current?.getSettings?.() || {};
              setDebugInfo({
                resolution: `${v.videoWidth}x${v.videoHeight}`,
                decoder: activeDecoderName,
                dps,
                lastResult: lastSeenResult,
                focus: settings.focusMode || focusLabel,
                exposure:
                  settings.exposureCompensation !== undefined
                    ? String(Number(settings.exposureCompensation).toFixed(2))
                    : exposureLabel,
                zoom:
                  settings.zoom !== undefined
                    ? `${Number(settings.zoom).toFixed(2)}x`
                    : zoomLabel,
              });
            }
          }

          scheduleNext();
        };

        scheduleNext();
      } catch (err) {
        if (!cancelled) {
          setErrorMsg(
            `Camera permission denied or unavailable (${err.message}). Allow camera access in browser settings and retry.`
          );
        }
      }
    }

    startScanner();

    return () => {
      cancelled = true;
      stopCamera();
    };
  }, [debugMode, handleDecodedQr, phase, stopCamera]);

  async function handleExposureChange(e) {
    const val = Number(e.target.value);
    setExposureCtrl((prev) => (prev ? { ...prev, value: val } : prev));
    if (trackRef.current?.applyConstraints) {
      await trackRef.current
        .applyConstraints({ advanced: [{ exposureCompensation: val }] })
        .catch(() => {});
    }
  }

  async function handleZoomChange(e) {
    const val = Number(e.target.value);
    setZoomCtrl((prev) => (prev ? { ...prev, value: val } : prev));
    if (trackRef.current?.applyConstraints) {
      await trackRef.current.applyConstraints({ advanced: [{ zoom: val }] }).catch(() => {});
    }
  }

  async function handleStartScan() {
    setErrorMsg('');
    setStatusMsg('');
    if (!selectedClassId) {
      setErrorMsg('Please select a class first.');
      return;
    }

    if (permState.camera === 'granted' && permState.geolocation === 'granted') {
      setPhase('scanning');
      return;
    }

    setRequestingPerms(true);
    try {
      if (permState.camera !== 'granted') {
        const tmpStream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });
        tmpStream.getTracks().forEach((t) => t.stop());
      }
      if (permState.geolocation !== 'granted') {
        await getCurrentPosition({ enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
      }
      setPermState({ camera: 'granted', geolocation: 'granted' });
      setPhase('scanning');
    } catch (err) {
      setErrorMsg(
        `Camera and Location permissions are required (${err.message}). Open your browser site settings, enable Camera & Location, and try again.`
      );
    } finally {
      setRequestingPerms(false);
    }
  }

  function handleCancel() {
    if (geoAbortRef.current) geoAbortRef.current.abort();
    stopCamera();
    onBackHome();
  }

  if (phase === 'receipt' && receipt) {
    return (
      <div className="card">
        <div className="receipt">
          <h1>Attendance Verified</h1>
          <div className="kv">
            <span>Room</span>
            <strong>{receipt.room}</strong>
          </div>
          <div className="kv">
            <span>Session</span>
            <span>{receipt.session}</span>
          </div>
          <div className="kv">
            <span>Time (UTC)</span>
            <span className="mono">{receipt.time}</span>
          </div>
          <div className="kv">
            <span>Status</span>
            <span className="badge badge-verified">{receipt.status}</span>
          </div>
        </div>
        <button className="btn btn-primary" onClick={() => onBackHome()}>
          Back to Home
        </button>
      </div>
    );
  }

  return (
    <div className="card">
      <div className="space-between">
        <h1>Scan Attendance</h1>
        <button className="btn btn-ghost btn-sm" onClick={handleCancel}>
          Cancel
        </button>
      </div>

      {errorMsg && <div className="alert alert-error">{errorMsg}</div>}
      {statusMsg && <div className="alert alert-info">{statusMsg}</div>}

      {phase === 'setup' && (
        <div className="stack">
          {loadingClasses ? (
            <p className="muted">Loading your enrolled classes...</p>
          ) : classes.length === 0 ? (
            <div className="alert alert-warning">
              No live class right now. Ask your teacher to start a session.
            </div>
          ) : (
            <>
              <div className="field">
                <label htmlFor="class-select">Select Live Class</label>
                <select
                  id="class-select"
                  value={selectedClassId}
                  onChange={(e) => setSelectedClassId(e.target.value)}
                >
                  {classes.map((c) => {
                    const minsLeft = Math.max(
                      1,
                      Math.ceil((Date.parse(c.active_session.ends_at) - Date.now()) / 60_000)
                    );
                    return (
                      <option key={c.id} value={c.id}>
                        {c.name} — {c.room_label} ({minsLeft} min left)
                      </option>
                    );
                  })}
                </select>
              </div>

              {(permState.camera === 'denied' || permState.geolocation === 'denied') && (
                <div className="alert alert-warning">
                  Permission denied: open browser site settings for this page and allow both
                  Camera and Location, then reload.
                </div>
              )}

              <button
                className="btn btn-primary"
                onClick={handleStartScan}
                disabled={requestingPerms}
              >
                {requestingPerms ? 'Checking permissions...' : 'Start Camera & Scan'}
              </button>
            </>
          )}
        </div>
      )}

      {phase === 'scanning' && (
        <div className="stack">
          <div className="scanner-box" ref={boxRef}>
            <video ref={videoRef} className="scanner-video" playsInline muted />
            <div className="scanner-reticle" ref={reticleRef} />
            {debugMode && (
              <div className="debug-overlay mono">
                <div>res: {debugInfo.resolution}</div>
                <div>dec: {debugInfo.decoder}</div>
                <div>dps: {debugInfo.dps}</div>
                <div>last: {debugInfo.lastResult}</div>
                <div>
                  focus: {debugInfo.focus} | exp: {debugInfo.exposure} | zoom: {debugInfo.zoom}
                </div>
              </div>
            )}
          </div>
          <p className="muted">Hold 15-25 cm away, keep the code inside the box, dim glare.</p>

          {(exposureCtrl || zoomCtrl) && (
            <div className="camera-controls">
              {exposureCtrl && (
                <div className="field">
                  <label htmlFor="exposure-slider">
                    Darker / Brighter ({exposureCtrl.value.toFixed(2)})
                  </label>
                  <input
                    id="exposure-slider"
                    type="range"
                    min={exposureCtrl.min}
                    max={exposureCtrl.max}
                    step={exposureCtrl.step}
                    value={exposureCtrl.value}
                    onChange={handleExposureChange}
                  />
                </div>
              )}
              {zoomCtrl && (
                <div className="field">
                  <label htmlFor="zoom-slider">Zoom ({zoomCtrl.value.toFixed(1)}x)</label>
                  <input
                    id="zoom-slider"
                    type="range"
                    min={zoomCtrl.min}
                    max={zoomCtrl.max}
                    step={zoomCtrl.step}
                    value={zoomCtrl.value}
                    onChange={handleZoomChange}
                  />
                </div>
              )}
            </div>
          )}

          <canvas ref={canvasRef} style={{ display: 'none' }} />
          <canvas ref={fullCanvasRef} style={{ display: 'none' }} />
        </div>
      )}

      {phase === 'locating' && (
        <div className="stack">
          <p className="muted">QR accepted. Checking your GPS coordinates...</p>
        </div>
      )}

      {phase === 'retry_location' && (
        <div className="stack">
          <div className="row-wrap">
            <button
              className="btn btn-primary"
              type="button"
              onClick={() => pendingAttemptId && submitLocation(pendingAttemptId)}
            >
              Retry Location
            </button>
            <button
              className="btn btn-ghost"
              type="button"
              onClick={() => {
                setPendingAttemptId(null);
                setErrorMsg('');
                setPhase('scanning');
              }}
            >
              Scan Again
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
