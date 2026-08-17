/** Whisper checkpoints expect mono PCM audio sampled at 16 kHz. */
export const WHISPER_SAMPLE_RATE = 16_000;

/**
 * Convert decoded mono PCM audio to the fixed sample rate expected by Whisper.
 *
 * Transformers.js does not resample a Float32Array passed directly to the
 * automatic-speech-recognition pipeline, so this boundary must normalize the
 * samples before inference. Linear interpolation is sufficient for speech
 * drafting and keeps the work deterministic inside the Worker.
 */
export function resampleAudioToWhisperRate(
  samples: Float32Array,
  sourceSampleRate: number,
  targetSampleRate = WHISPER_SAMPLE_RATE,
): Float32Array {
  if (!Number.isFinite(sourceSampleRate) || sourceSampleRate <= 0) {
    throw new Error("Decoded audio has an invalid sample rate.");
  }
  if (!Number.isFinite(targetSampleRate) || targetSampleRate <= 0) {
    throw new Error("Whisper audio has an invalid target sample rate.");
  }
  if (samples.length === 0 || sourceSampleRate === targetSampleRate) return samples;

  const targetLength = Math.max(1, Math.round(samples.length * targetSampleRate / sourceSampleRate));
  const result = new Float32Array(targetLength);
  const sourceStep = targetLength > 1 ? (samples.length - 1) / (targetLength - 1) : 0;

  for (let index = 0; index < targetLength; index += 1) {
    const sourcePosition = index * sourceStep;
    const leftIndex = Math.min(Math.floor(sourcePosition), samples.length - 1);
    const rightIndex = Math.min(leftIndex + 1, samples.length - 1);
    const fraction = sourcePosition - leftIndex;
    result[index] = samples[leftIndex]! + (samples[rightIndex]! - samples[leftIndex]!) * fraction;
  }

  return result;
}
