// AudioWorklet processor for capturing raw 16kHz PCM audio
// Outputs Int16 samples as ArrayBuffer via postMessage

class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super()
    this.bufferSize = 4096  // ~256ms at 16kHz
    this.buffer = new Float32Array(this.bufferSize)
    this.bufferIndex = 0
    this.resampleRatio = sampleRate / 16000
    this.resampleIndex = 0
  }

  process(inputs) {
    const input = inputs[0]
    if (!input || !input[0]) return true

    const samples = input[0]

    // Resample from source rate to 16kHz
    for (let i = 0; i < samples.length; i++) {
      this.resampleIndex += 1
      if (this.resampleIndex >= this.resampleRatio) {
        this.resampleIndex -= this.resampleRatio
        this.buffer[this.bufferIndex++] = samples[i]

        if (this.bufferIndex >= this.bufferSize) {
          this.flushBuffer()
        }
      }
    }

    return true
  }

  flushBuffer() {
    // Convert Float32 [-1, 1] to Int16
    const pcm16 = new Int16Array(this.bufferIndex)
    for (let i = 0; i < this.bufferIndex; i++) {
      const s = Math.max(-1, Math.min(1, this.buffer[i]))
      pcm16[i] = s < 0 ? s * 0x8000 : s * 0x7FFF
    }

    this.port.postMessage(pcm16.buffer, [pcm16.buffer])
    this.buffer = new Float32Array(this.bufferSize)
    this.bufferIndex = 0
  }
}

registerProcessor("pcm-capture-processor", PcmCaptureProcessor)
