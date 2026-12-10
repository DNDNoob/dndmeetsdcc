export const CLIP_RATE: number;
export const MAX_BASE64: number;
export function floatToPcm16(samples: Float32Array): Int16Array;
export function encodeMp3(pcm: Int16Array, kbps: number, rate?: number): Uint8Array;
export function toBase64(bytes: Uint8Array): string;
export function pcmToClipBase64(pcm: Int16Array, rate?: number): string;
export const CLIP_REF_PREFIX: string;
