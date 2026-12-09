/**
 * H.264 fMP4 muxing (avcC/avc1). Ported from the base project's h264ToMp4.ts.
 */

import {
  box,
  concat,
  createInitSegmentBoxes,
  createMediaSegmentBoxes,
  FragmentMuxerBase,
  ftyp,
  visualSampleEntry,
} from './mp4-boxes';

/**
 * AVCDecoderConfigurationRecord (a bare record, not a box).
 * Used directly as the WebCodecs description; the caller wraps it in box('avcC', ...)
 * for the MP4 sample entry.
 */
export function buildAvcConfigurationRecord(sps: Uint8Array, pps: Uint8Array): Uint8Array {
  const content = new Uint8Array(11 + sps.length + pps.length);
  const [, profileIdc, profileCompatibility, levelIdc] = sps;
  let i = 0;
  content[i++] = 1; // configurationVersion
  content[i++] = profileIdc;
  content[i++] = profileCompatibility;
  content[i++] = levelIdc;
  content[i++] = 0xff; // lengthSizeMinusOne = 3
  content[i++] = 0xe1; // numOfSequenceParameterSets = 1
  content[i++] = (sps.length >> 8) & 0xff;
  content[i++] = sps.length & 0xff;
  content.set(sps, i);
  i += sps.length;
  content[i++] = 1; // numOfPictureParameterSets
  content[i++] = (pps.length >> 8) & 0xff;
  content[i++] = pps.length & 0xff;
  content.set(pps, i);
  return content;
}

export class H264Muxer extends FragmentMuxerBase {
  // eslint-disable-next-line class-methods-use-this -- Init segment construction does not advance fragment state.
  createInitSegment(sps: Uint8Array, pps: Uint8Array, width: number, height: number): Uint8Array {
    const entry = visualSampleEntry('avc1', box('avcC', buildAvcConfigurationRecord(sps, pps)), width, height);
    return concat(createInitSegmentBoxes(ftyp('isom', 512, ['isom', 'iso2', 'avc1']), entry, width, height));
  }
}

export { createMediaSegmentBoxes };
