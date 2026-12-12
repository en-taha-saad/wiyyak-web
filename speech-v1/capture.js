// Mono frames travel directly to the local transcription worker through the composer.
class WiyyakInput extends AudioWorkletProcessor {
  constructor() {
    super()
    this.buffer = new Float32Array(2048)
    this.used = 0
    this.port.onmessage = ({ data }) => {
      if (data === 'flush') {
        this.port.postMessage(this.buffer.slice(0, this.used))
        this.used = 0
        this.port.postMessage('flushed')
      }
    }
  }
  process(inputs) {
    const mono = inputs[0]?.[0]
    if (mono)
      for (const sample of mono) {
        this.buffer[this.used++] = sample
        if (this.used === this.buffer.length) {
          this.port.postMessage(this.buffer)
          this.used = 0
        }
      }
    return true
  }
}
registerProcessor('wiyyak-microphone', WiyyakInput)
