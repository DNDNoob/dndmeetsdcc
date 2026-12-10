// Reads a WAV file (16-bit PCM or 32-bit float, any channel count) into mono samples in -1..1.

/** @param {Uint8Array} bytes @returns {{ samples: Float32Array, rate: number }} */
export function parseWav(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at) => String.fromCharCode(v.getUint8(at), v.getUint8(at + 1), v.getUint8(at + 2), v.getUint8(at + 3));
  if (bytes.byteLength < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('Not a WAV file');
  let fmt = null;
  let at = 12;
  while (at + 8 <= bytes.byteLength) {
    const id = tag(at);
    let size = v.getUint32(at + 4, true);
    const body = at + 8;
    if (id === 'fmt ') {
      fmt = { format: v.getUint16(body, true), channels: v.getUint16(body + 2, true), rate: v.getUint32(body + 4, true), bits: v.getUint16(body + 14, true) };
    } else if (id === 'data') {
      if (!fmt) throw new Error('WAV data before format');
      size = Math.min(size, bytes.byteLength - body); // streamed WAVs can claim a huge size
      const bytesPer = fmt.bits / 8;
      const frames = Math.floor(size / (bytesPer * fmt.channels));
      const samples = new Float32Array(frames);
      for (let i = 0; i < frames; i++) {
        let sum = 0;
        for (let c = 0; c < fmt.channels; c++) {
          const p = body + (i * fmt.channels + c) * bytesPer;
          if (fmt.format === 1 && fmt.bits === 16) sum += v.getInt16(p, true) / 32768;
          else if (fmt.format === 3 && fmt.bits === 32) sum += v.getFloat32(p, true);
          else throw new Error(`Unsupported WAV format (${fmt.format}, ${fmt.bits}-bit)`);
        }
        samples[i] = sum / fmt.channels;
      }
      return { samples, rate: fmt.rate };
    }
    at = body + size + (size % 2);
  }
  throw new Error('WAV has no audio data');
}
