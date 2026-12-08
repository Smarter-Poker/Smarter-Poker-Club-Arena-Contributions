import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QRCodeSVG } from 'qrcode.react';
import sharp from 'sharp';
import { afterEach, expect, it, vi } from 'vitest';
import { decodeClubInviteQr } from '../../src/utils/decodeClubInviteQr';

const invite = 'https://smarter.poker/i/ABCD234';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function renderScreenshot(showQr: boolean) {
  const svg = renderToStaticMarkup(
    createElement(QRCodeSVG, { value: invite, size: 180, marginSize: 4 })
  );
  const screenshot = sharp({
    create: { width: 320, height: 400, channels: 4, background: 'white' },
  });
  if (showQr) screenshot.composite([{ input: Buffer.from(svg), left: 70, top: 110 }]);
  const png = await screenshot.png().toBuffer();
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const close = vi.fn();
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn().mockResolvedValue({ width: info.width, height: info.height, close })
  );
  const drawImage = vi.fn();
  const context = {
    fillRect: vi.fn(),
    drawImage,
    getImageData: () => ({
      data: new Uint8ClampedArray(data),
      width: info.width,
      height: info.height,
    }),
  };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    context as unknown as CanvasRenderingContext2D
  );
  return {
    file: new File([new Uint8Array(png)], 'invite.png', { type: 'image/png' }),
    close,
    drawImage,
  };
}

it('decodes real shared-invite pixels when the browser has no native detector', async () => {
  vi.stubGlobal('BarcodeDetector', undefined);
  const { file, close, drawImage } = await renderScreenshot(true);
  await expect(decodeClubInviteQr(file)).resolves.toBe(invite);
  expect(drawImage).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
});

it('falls back when the exposed detector cannot scan QR images', async () => {
  vi.stubGlobal(
    'BarcodeDetector',
    class {
      detect() {
        return Promise.reject(new Error('Unsupported format'));
      }
    }
  );
  const { file, close } = await renderScreenshot(true);
  await expect(decodeClubInviteQr(file)).resolves.toBe(invite);
  expect(close).toHaveBeenCalledOnce();
});

it('returns no invitation for a real PNG with no QR code', async () => {
  vi.stubGlobal('BarcodeDetector', undefined);
  const { file, close } = await renderScreenshot(false);
  await expect(decodeClubInviteQr(file)).resolves.toBeNull();
  expect(close).toHaveBeenCalledOnce();
});

it('uses a native QR result without drawing or decoding the image twice', async () => {
  vi.stubGlobal(
    'BarcodeDetector',
    class {
      async detect() {
        return [{ rawValue: '' }, { rawValue: invite }];
      }
    }
  );
  const { file, close, drawImage } = await renderScreenshot(true);
  await expect(decodeClubInviteQr(file)).resolves.toBe(invite);
  expect(drawImage).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledOnce();
});

it('decodes with an image element and releases its URL when bitmap decoding is unavailable', async () => {
  const { file } = await renderScreenshot(true);
  vi.stubGlobal('createImageBitmap', undefined);
  vi.stubGlobal('BarcodeDetector', undefined);
  vi.stubGlobal(
    'Image',
    class {
      naturalWidth = 320;
      naturalHeight = 400;
      async decode() {}
    }
  );
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:club-invite-test');
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  await expect(decodeClubInviteQr(file)).resolves.toBe(invite);
  expect(revoke).toHaveBeenCalledWith('blob:club-invite-test');
});
