import { useCallback, useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { api } from '../api.js';

const QR_PAYLOAD_REGEX = /^[0-9A-Z]{12}:[A-Za-z0-9_-]+$/;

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

  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const streamRef = useRef(null);
  const rafRef = useRef(null);
  const inFlightRef = useRef(false);
  const lastRejectedRef = useRef({ payload: '', ts: 0 });

  const stopCamera = useCallback(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  // Always stop camera when leaving ScanFlow
  useEffect(() => {
    return () => stopCamera();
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
        const list = clsData.classes || [];
        setClasses(list);
        if (list.length > 0) setSelectedClassId(String(list[0].id));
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
      setPhase('locating');
      setErrorMsg('');
      setStatusMsg('Acquiring GPS location...');

      let pos;
      try {
        pos = await getCurrentPosition({
          enableHighAccuracy: true,
          timeout: 15000,
          maximumAge: 0,
        });
      } catch (geoErr) {
        setStatusMsg('');
        setErrorMsg(
          `Location failed (${geoErr.message}). Enable location permissions and scan again.`
        );
        setPhase('scanning');
        return;
      }

      setStatusMsg('Verifying classroom location...');
      try {
        const res = await api.submitLocation(attemptId, {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
        });
        setReceipt(res);
        setStatusMsg('');
        setPhase('receipt');
      } catch (err) {
        setStatusMsg('');
        if (err.status === 422) {
          setErrorMsg("You're not in the classroom");
          setPhase('scanning');
        } else if (err.status === 409) {
          onBackHome('Already marked today');
        } else if (err.status === 400 || err.status === 404) {
          setErrorMsg('Took too long, scan again');
          setPhase('scanning');
        } else {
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
          onBackHome('Already marked today');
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

    async function startScanner() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setErrorMsg('Camera access requires HTTPS and a modern browser.');
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        await video.play();

        let detector = null;
        if ('BarcodeDetector' in window) {
          try {
            const formats = await window.BarcodeDetector.getSupportedFormats();
            if (formats.includes('qr_code')) {
              detector = new window.BarcodeDetector({ formats: ['qr_code'] });
            }
          } catch {
            detector = null;
          }
        }

        const tick = async () => {
          if (cancelled || !videoRef.current) return;
          const v = videoRef.current;
          if (v.readyState >= 2 && v.videoWidth > 0 && !inFlightRef.current) {
            try {
              if (detector) {
                const codes = await detector.detect(v);
                if (codes && codes.length > 0 && codes[0].rawValue) {
                  await handleDecodedQr(codes[0].rawValue);
                }
              } else {
                const canvas = canvasRef.current;
                if (canvas) {
                  canvas.width = v.videoWidth;
                  canvas.height = v.videoHeight;
                  const ctx = canvas.getContext('2d', { willReadFrequently: true });
                  ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
                  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
                  const code = jsQR(img.data, img.width, img.height, {
                    inversionAttempts: 'dontInvert',
                  });
                  if (code && code.data) {
                    await handleDecodedQr(code.data);
                  }
                }
              }
            } catch {
              // Ignore transient frame decode errors
            }
          }
          if (!cancelled) {
            rafRef.current = requestAnimationFrame(tick);
          }
        };

        rafRef.current = requestAnimationFrame(tick);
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
  }, [handleDecodedQr, phase, stopCamera]);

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
              You are not enrolled in any classes yet. Ask your teacher to enroll you.
            </div>
          ) : (
            <>
              <div className="field">
                <label htmlFor="class-select">Select Class</label>
                <select
                  id="class-select"
                  value={selectedClassId}
                  onChange={(e) => setSelectedClassId(e.target.value)}
                >
                  {classes.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} — {c.room_label} ({c.room_id})
                    </option>
                  ))}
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
          <p className="muted">Point your rear camera at the classroom OLED QR code.</p>
          <div className="scanner-box">
            <video ref={videoRef} className="scanner-video" playsInline muted />
            <div className="scanner-reticle" />
          </div>
          <canvas ref={canvasRef} style={{ display: 'none' }} />
        </div>
      )}

      {phase === 'locating' && (
        <div className="stack">
          <p className="muted">QR accepted. Checking your GPS coordinates...</p>
        </div>
      )}
    </div>
  );
}
