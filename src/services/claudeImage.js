const MEDIA_BY_EXT = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
};
const DEFAULT_MEDIA_TYPE = 'image/jpeg';
export class ImageBlockError extends Error {
  constructor(message, code = 'invalid_image') {
    super(message);
    this.name = 'ImageBlockError';
    this.code = code;
  }
}
export function mediaTypeFor(filenameOrExt) {
  const raw = String(filenameOrExt || '')
    .trim()
    .toLowerCase();
  if (!raw) return DEFAULT_MEDIA_TYPE;
  if (Object.values(MEDIA_BY_EXT).includes(raw)) return raw;
  if (raw === 'image/jpg') return 'image/jpeg';
  const ext = raw.includes('.') ? raw.split('.').pop() : raw;
  return MEDIA_BY_EXT[ext] || DEFAULT_MEDIA_TYPE;
}
export function toImageBlock(buffer, filenameOrExt) {
  if (!Buffer.isBuffer(buffer)) {
    throw new ImageBlockError(
      `toImageBlock espera un Buffer, recibió ${typeof buffer}. El contrato de imagen es {buffer, mediaType}, no un path.`,
      'not_a_buffer',
    );
  }
  if (buffer.length === 0) {
    throw new ImageBlockError('La imagen está vacía (0 bytes).', 'empty_image');
  }
  return {
    type: 'image',
    source: {
      type: 'base64',
      media_type: mediaTypeFor(filenameOrExt),
      data: buffer.toString('base64'),
    },
  };
}
