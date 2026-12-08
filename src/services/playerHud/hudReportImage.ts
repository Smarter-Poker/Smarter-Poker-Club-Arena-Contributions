import { decodeLocalImage } from '../../utils/clubLogoImage';

export const HUD_REPORT_PNG_PREFIX = 'data:image/png;base64,';
export const HUD_REPORT_MAX_PNG_CHARS = 4 * Math.ceil((256 * 1024) / 3);

/** Re-encode the chosen pixels locally, omitting metadata and preserving the whole frame. */
export async function prepareHudReportImage(file: File): Promise<string> {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size === 0) {
    throw new Error('Choose A PNG, JPG Or WebP Screenshot.');
  }
  if (file.size > 8 * 1024 * 1024) throw new Error('Choose A Screenshot Under 8 MB.');
  const decoded = await decodeLocalImage(file);
  try {
    if (decoded.width < 1 || decoded.height < 1 || decoded.width * decoded.height > 32_000_000) {
      throw new Error('Crop The Screenshot To The HUD And Try Again.');
    }
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('This Browser Could Not Prepare The Screenshot.');
    const longest = Math.max(decoded.width, decoded.height);
    for (let edge = Math.min(longest, 1280); edge >= 1; edge = Math.floor(edge * 0.75)) {
      const scale = edge / longest;
      canvas.width = Math.max(1, Math.round(decoded.width * scale));
      canvas.height = Math.max(1, Math.round(decoded.height * scale));
      ctx.drawImage(decoded.image, 0, 0, canvas.width, canvas.height);
      const url = canvas.toDataURL('image/png');
      if (
        url.startsWith(HUD_REPORT_PNG_PREFIX) &&
        url.length - HUD_REPORT_PNG_PREFIX.length <= HUD_REPORT_MAX_PNG_CHARS - 4
      ) {
        return url;
      }
      if (edge <= 320) break;
    }
    throw new Error('Crop The Screenshot To The HUD And Try Again.');
  } finally {
    decoded.release();
  }
}
