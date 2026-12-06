// Phone photos: iPhone/iPad cameras give 3–6 MB images (HEIC when picked from the library).
// Read the EXIF capture time first, then resize to max 2560 px JPEG (HEIC always comes out as JPEG),
// and make a small thumbnail that is stored in the record so lists draw without opening files.
import exifr from 'exifr';

const MAX_EDGE = 2560;
const THUMB_EDGE = 360;

async function captureTime(file) {
  try {
    const d = await exifr.parse(file, ['DateTimeOriginal', 'CreateDate']);
    const v = d && (d.DateTimeOriginal || d.CreateDate);
    return v instanceof Date && !isNaN(v.getTime()) ? v.toISOString() : '';
  } catch { return ''; }
}

function decode(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('decode failed')); };
    img.src = url;
  });
}

function draw(img, edge) {
  const scale = Math.min(1, edge / Math.max(img.naturalWidth, img.naturalHeight));
  const cv = document.createElement('canvas');
  cv.width = Math.max(1, Math.round(img.naturalWidth * scale));
  cv.height = Math.max(1, Math.round(img.naturalHeight * scale));
  const g = cv.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height); // transparent PNGs come out white, not black
  g.drawImage(img, 0, 0, cv.width, cv.height); // browsers apply EXIF orientation when drawing
  return cv;
}
const toBlob = (cv, q) => new Promise((r, j) => cv.toBlob((b) => (b ? r(b) : j(new Error('encode failed'))), 'image/jpeg', q));

const isImage = (f) => (f.type || '').startsWith('image/') || /\.(heic|heif|jpe?g|png|webp|gif)$/i.test(f.name || '');
export const newKey = () => `ph-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}.jpg`;

/** Returns { key, name, w, h, thumb, taken, blob } ready to store. */
export async function preparePhoto(file) {
  if (!isImage(file)) throw new Error(`${file.name || 'This file'} is not a photo`);
  const taken = await captureTime(file);
  let img;
  try { img = await decode(file); } catch {
    throw new Error(/\.(heic|heif)$/i.test(file.name || '') || /hei[cf]/.test(file.type || '')
      ? 'This device can’t open HEIC photos. Add it from the iPhone or iPad, or export it as JPEG.' : `${file.name || 'The photo'} could not be read`);
  }
  const big = draw(img, MAX_EDGE);
  const blob = await toBlob(big, 0.85);
  const thumb = draw(img, THUMB_EDGE).toDataURL('image/jpeg', 0.7);
  const name = (file.name || 'Photo').replace(/\.[a-z0-9]+$/i, '').replace(/^image$/i, 'Photo');
  return { key: newKey(), name, w: big.width, h: big.height, thumb, taken, blob };
}
