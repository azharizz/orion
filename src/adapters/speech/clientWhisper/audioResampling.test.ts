import { describe, expect, it } from "vitest";
import { resampleAudioToWhisperRate, WHISPER_SAMPLE_RATE } from "./audioResampling";

describe("Whisper audio resampling", () => {
  it("converts common browser 48 kHz audio to 16 kHz without changing duration", () => {
    const input = new Float32Array(48_000);
    input[0] = 1;
    input[input.length - 1] = -1;

    const output = resampleAudioToWhisperRate(input, 48_000);

    expect(output).toHaveLength(16_000);
    expect(output[0]).toBe(1);
    expect(output.at(-1)).toBe(-1);
  });

  it("does not copy already normalized audio", () => {
    const input = new Float32Array([0, 0.25, -0.5]);

    expect(resampleAudioToWhisperRate(input, WHISPER_SAMPLE_RATE)).toBe(input);
  });

  it("rejects an invalid decoded sample rate", () => {
    expect(() => resampleAudioToWhisperRate(new Float32Array([0]), 0)).toThrow("invalid sample rate");
  });
});
