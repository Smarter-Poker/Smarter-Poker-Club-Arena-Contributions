const MAX_CANVAS_EDGE = 2048;
type QrImage = ImageBitmap | HTMLImageElement;
type QrDetector = new (options: { formats: string[] }) => {
  detect(image: QrImage): Promise<Array<{ rawValue: string }>>;
};

async function readQr(image: QrImage, width: number, height: number): Promise<string | null> {
  const Detector = (window as Window & { BarcodeDetector?: QrDetector }).BarcodeDetector;
  if (Detector) {
    try {
      const matches = await new Detector({ formats: ['qr_code'] }).detect(image);
      const match = matches.find((result) => result.rawValue);
      if (match) return match.rawValue;
    } catch {
      // Some browsers expose a detector without supporting QR or this image type.
    }
  }

  if (!width || !height) return null;
  const scale = Math.min(1, MAX_CANVAS_EDGE / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return null;
  try {
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    const { default: decode } = await import('jsqr');
    return decode(pixels.data, pixels.width, pixels.height)?.data ?? null;
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

/** Decode an uploaded invite image on the device, without opening the decoded URL. */
export async function decodeClubInviteQr(file: File): Promise<string | null> {
  if (typeof createImageBitmap === 'function') {
    // The browser's image element can sometimes read files its bitmap API rejects.
    const bitmap = await createImageBitmap(file).catch(() => null);
    if (bitmap) {
      try {
        return await readQr(bitmap, bitmap.width, bitmap.height);
      } finally {
        bitmap.close();
      }
    }
  }

  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    try {
      await image.decode();
    } catch {
      return null;
    }
    return await readQr(image, image.naturalWidth, image.naturalHeight);
  } finally {
    URL.revokeObjectURL(url);
  }
}
