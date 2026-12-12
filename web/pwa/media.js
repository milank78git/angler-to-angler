import { node, t, page, action, dismiss, error, panel } from './panel.js';
import { bytes } from './vault.js';

let codec;
/** Use the pinned scalar encoder locally only when canvas cannot encode WebP. */
export async function encodeWebp(image) {
  const module = './webp_enc.js',
    options = './webp-options.js';
  codec ??= import(module).then((m) => m.default());
  const encoder = await codec;
  const { defaultOptions } = await import(options);
  const buffer = encoder.encode(image.data, image.width, image.height, { ...defaultOptions, quality: 84 });
  if (!buffer) throw Error('WebP encoding failed');
  return new Blob([buffer], { type: 'image/webp' });
}
/** Resolve one fix or a bounded, cancellable failure without storing location history. */
function locate(precise) {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      ({ coords, timestamp }) => {
        const { latitude: lat, longitude: lon, accuracy } = coords;
        resolve({ lat, lon, accuracy, time: timestamp });
      },
      () => resolve(null),
      { enableHighAccuracy: precise, timeout: 15000, maximumAge: precise ? 0 : 60000 },
    );
  });
}
/** Suppress late callbacks, including when a different screen reuses the same numeric ID. */
export function positions() {
  const pending = new Map();
  /** Deliver only the active request's fix. */
  async function get(id, precise) {
    const request = locate(precise);
    pending.set(id, request);
    const fix = await request;
    if (pending.get(id) !== request) return;
    pending.delete(id);
    window.positionResult?.(id, fix);
  }
  return {
    location: (id) => get(id, true),
    atlasLocation: (id) => get(id, false),
    cancelLocation: (id) => pending.delete(id),
    checkNearby: async () => {
      if (localStorage.getItem('nearby') !== '1') return;
      const fix = await locate(false);
      if (fix && localStorage.getItem('nearby') === '1') window.fieldNearby?.(fix.lat, fix.lon);
    },
  };
}
/** Offer live capture for evidence. A file selected from the library never acquires capture metadata. */
export function camera() {
  let fix = null;
  /** Release every track even if the camera opens after leaving the dialog. */
  async function live(field) {
    const active = page('camera', dismiss);
    let stream;
    /** Release the media recording indicator immediately after capture or cancellation. */
    function stop() {
      stream?.getTracks().forEach((track) => track.stop());
    }
    panel.addEventListener('close', stop, { once: true });
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 } },
        audio: false,
      });
      if (!active() || !field.isConnected) return stop();
      const video = node('video');
      video.playsInline = true;
      video.muted = true;
      video.srcObject = stream;
      await video.play();
      if (!active()) return stop();
      node('p', t('location'));
      /** Attach a rounded post-capture position only by explicit choice. */
      async function take(withLocation) {
        if (!video.videoWidth || !video.videoHeight) return;
        const frame = document.createElement('canvas');
        frame.width = video.videoWidth;
        frame.height = video.videoHeight;
        frame.getContext('2d').drawImage(video, 0, 0);
        const captured = Date.now();
        stop();
        const blob = await new Promise((resolve) => frame.toBlob(resolve, 'image/jpeg', 0.92));
        if (!blob) throw Error('Camera error');
        const point = withLocation ? await locate(true) : null;
        if (!field.isConnected || !active()) return;
        const transfer = new DataTransfer();
        transfer.items.add(new File([blob], 'capture.jpg', { type: 'image/jpeg' }));
        field.files = transfer.files;
        fix =
          point && Math.abs(point.time - captured) < 120000
            ? {
                captured,
                fixed: Math.round(point.time),
                lat: Math.round(point.lat * 100),
                lon: Math.round(point.lon * 100),
                accuracy: Math.ceil(point.accuracy),
              }
            : null;
        field.dispatchEvent(new Event('change', { bubbles: true }));
        fix = null;
        dismiss();
      }
      action('camera', () => take(true), true);
      action('photo', () => take(false));
    } catch {
      stop();
      if (active()) error('catch_form.cannot_read_the_photo_choose_an_image');
    }
  }
  document.addEventListener('click', (event) => {
    const field = event.target;
    if (
      event.defaultPrevented ||
      !(field instanceof HTMLInputElement) ||
      field.id !== 'camera-photo' ||
      !navigator.mediaDevices?.getUserMedia
    )
      return;
    event.preventDefault();
    live(field);
  });
  return {
    cameraFix: () => JSON.stringify(fix),
    releaseCameraPhoto: () => {
      fix = null;
    },
  };
}
/** Export only explicitly requested files and release the object URL after the handoff. */
export function download(blob, name) {
  const url = URL.createObjectURL(blob),
    link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
/** Share the existing sanitized caption and re-encoded photo, with explicit manual fallback. */
export function share(text, jpeg) {
  const file = jpeg ? new File([bytes(jpeg)], 'catch.jpg', { type: 'image/jpeg' }) : null;
  const data = file ? { text, files: [file] } : { text };
  /** Preserve user choice even on browsers without file sharing. */
  function manual() {
    if (document.body.classList.contains('locked')) return;
    page('share', dismiss);
    node('p', t('fallback'));
    const field = node('textarea', text);
    field.readOnly = true;
    if (file) action('download', () => download(file, file.name));
  }
  if (navigator.share && (!navigator.canShare || navigator.canShare(data))) {
    navigator.share(data).catch((e) => {
      if (e.name !== 'AbortError') manual();
    });
  } else manual();
  return true;
}
/** Use downloaded journal photos only. Do not fetch expired or removed cloud copies. */
async function imageData(blob) {
  if (!blob) return null;
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
/** Take a consistent, owner-scoped snapshot of entries and personal photos without exporting credentials. */
export async function exportJournal() {
  if (!confirm(t('warning'))) return;
  const { Journal } = await import('./journal.js');
  const snapshot = await Journal.lock(async () => {
    const trips = await Journal.listTrips();
    const photos = [];
    for (const trip of trips) {
      trip.catches = await Journal.catches(trip.id);
      for (const row of trip.catches)
        if (row.hasPhoto) row.photoData = await imageData(await Journal.photo(row.id));
    }
    for (const [, key] of await Journal.waterPhotoKeys())
      photos.push({ key, data: await imageData(await Journal.waterPhoto(key)) });
    return { format: 'angler-journal-v1', trips, photos };
  });
  if (!document.body.classList.contains('locked'))
    download(new Blob([JSON.stringify(snapshot)], { type: 'application/json' }), 'angler-journal.json');
}
