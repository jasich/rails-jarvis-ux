import { Controller } from "@hotwired/stimulus"
import { subscribeToVoice } from "channels/voice_channel"

// Voice chat controller for push-to-talk interface
// States: idle, recording, processing, speaking
export default class extends Controller {
  static targets = ["button", "buttonText", "status", "audio"]
  static values = {
    idleText: String,
    recordingText: String,
    processingText: String,
    speakingText: String,
    streaming: { type: Boolean, default: true },
    bidirectional: { type: Boolean, default: false }
  }

  connect() {
    this.state = "idle"
    this.mediaRecorder = null
    this.audioChunks = []
    this.stream = null
    this.subscription = null
    this.audioContext = null
    this.audioQueue = []
    this.isPlaying = false
    this.pcmWorklet = null

    this.requestMicrophonePermission()
  }

  disconnect() {
    this.stopStream()
    this.cleanupSubscription()
    this.cleanupAudioContext()
    this.cleanupPcmCapture()
  }

  async requestMicrophonePermission() {
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      this.setupMediaRecorder()
    } catch (error) {
      this.updateStatus("error", this.element.dataset.microphoneDeniedText)
    }
  }

  setupMediaRecorder() {
    const mimeType = this.getSupportedMimeType()
    if (!mimeType) {
      this.updateStatus("error", this.element.dataset.unsupportedBrowserText)
      return
    }

    this.mediaRecorder = new MediaRecorder(this.stream, { mimeType })

    this.mediaRecorder.ondataavailable = (event) => {
      if (event.data.size > 0) {
        this.audioChunks.push(event.data)
      }
    }

    this.mediaRecorder.onstop = () => {
      this.processRecording()
    }

    this.updateState("idle")
  }

  getSupportedMimeType() {
    const types = [
      "audio/webm;codecs=opus",
      "audio/webm",
      "audio/ogg;codecs=opus",
      "audio/mp4"
    ]
    return types.find(type => MediaRecorder.isTypeSupported(type))
  }

  // Button event handlers
  startRecording(event) {
    event.preventDefault()
    if (this.state !== "idle") return

    if (this.bidirectionalValue) {
      this.startBidirectionalRecording()
    } else {
      if (!this.mediaRecorder) return
      this.audioChunks = []
      this.mediaRecorder.start()
      this.updateState("recording")
    }
  }

  stopRecording(event) {
    event.preventDefault()
    if (this.state !== "recording") return

    if (this.bidirectionalValue) {
      this.stopBidirectionalRecording()
    } else {
      if (!this.mediaRecorder) return
      this.mediaRecorder.stop()
      this.updateState("processing")
    }
  }

  async startBidirectionalRecording() {
    const streamId = crypto.randomUUID()

    this.initAudioContext()
    this.audioQueue = []
    this.isPlaying = false
    this.streamComplete = false

    this.subscription = subscribeToVoice(streamId, {
      bidirectional: true,
      onConnected: async () => {
        const success = await this.setupPcmCapture()
        if (success) {
          this.updateState("recording")
        } else {
          this.cleanupSubscription()
          this.updateState("idle")
        }
      },
      onAudioChunk: (chunk) => {
        this.queueAudioChunk(chunk)
      },
      onTurnComplete: () => {
        this.streamComplete = true
      },
      onError: (message) => {
        console.error("[VoiceChat] Error:", message)
        this.cleanupBidirectional()
        this.updateState("idle")
      },
      onDisconnected: () => {}
    })
  }

  stopBidirectionalRecording() {
    if (this.subscription) {
      this.subscription.endTurn()
    }
    this.cleanupPcmCapture()
    this.updateState("processing")
  }

  cleanupBidirectional() {
    this.cleanupPcmCapture()
    this.cleanupSubscription()
  }

  async processRecording() {
    const audioBlob = new Blob(this.audioChunks, { type: this.mediaRecorder.mimeType })

    if (audioBlob.size === 0) {
      this.updateState("idle")
      return
    }

    if (this.streamingValue) {
      await this.processRecordingStreaming(audioBlob)
    } else {
      await this.processRecordingBlocking(audioBlob)
    }
  }

  async processRecordingStreaming(audioBlob) {
    const streamId = crypto.randomUUID()

    this.initAudioContext()
    this.audioQueue = []
    this.isPlaying = false
    this.streamComplete = false

    this.subscription = subscribeToVoice(streamId, {
      onConnected: () => {
        this.sendAudioToStream(streamId, audioBlob)
      },
      onAudioChunk: (chunk) => {
        this.queueAudioChunk(chunk)
      },
      onComplete: () => {
        this.streamComplete = true
        this.cleanupSubscription()
      },
      onError: (message) => {
        this.cleanupSubscription()
        this.updateState("idle")
      },
      onDisconnected: () => {}
    })
  }

  async sendAudioToStream(streamId, audioBlob) {
    try {
      const formData = new FormData()
      formData.append("audio", audioBlob, "recording.webm")
      formData.append("stream_id", streamId)

      const response = await fetch("/api/voice/stream", {
        method: "POST",
        body: formData
      })

      if (!response.ok) {
        this.updateState("idle")
      }
    } catch (error) {
      this.updateState("idle")
    }
  }

  async processRecordingBlocking(audioBlob) {
    try {
      const formData = new FormData()
      formData.append("audio", audioBlob, "recording.webm")

      const controller = new AbortController()
      const timeoutId = setTimeout(() => controller.abort(), 60000)

      const response = await fetch("/api/voice", {
        method: "POST",
        body: formData,
        signal: controller.signal
      })

      clearTimeout(timeoutId)

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`)
      }

      const audioData = await response.blob()
      this.playResponse(audioData)
    } catch (error) {
      this.updateState("idle")
    }
  }

  playResponse(audioBlob) {
    const audioUrl = URL.createObjectURL(audioBlob)
    const audio = this.audioTarget

    audio.src = audioUrl
    audio.onended = () => {
      URL.revokeObjectURL(audioUrl)
      this.updateState("idle")
    }
    audio.onerror = () => {
      URL.revokeObjectURL(audioUrl)
      this.updateState("idle")
    }

    this.updateState("speaking")
    audio.play()
  }

  updateState(newState) {
    this.state = newState
    this.buttonTarget.dataset.state = newState

    const statusTexts = {
      idle: this.idleTextValue,
      recording: this.recordingTextValue,
      processing: this.processingTextValue,
      speaking: this.speakingTextValue
    }

    const buttonTexts = {
      idle: "Hold to Talk",
      recording: "Release",
      processing: "...",
      speaking: "..."
    }

    this.statusTarget.textContent = statusTexts[newState] || ""
    this.buttonTextTarget.textContent = buttonTexts[newState] || ""

    // Update button appearance
    this.buttonTarget.disabled = (newState === "processing" || newState === "speaking")
  }

  updateStatus(state, message) {
    this.statusTarget.textContent = message
    this.buttonTarget.dataset.state = state
  }

  stopStream() {
    if (this.stream) {
      this.stream.getTracks().forEach(track => track.stop())
      this.stream = null
    }
  }

  // Streaming audio playback methods
  initAudioContext() {
    if (!this.audioContext) {
      this.audioContext = new (window.AudioContext || window.webkitAudioContext)({
        sampleRate: 24000
      })
    }
    if (this.audioContext.state === "suspended") {
      this.audioContext.resume()
    }
    this.nextPlayTime = 0
  }

  async queueAudioChunk(base64Data) {
    const binaryString = atob(base64Data)
    const bytes = new Uint8Array(binaryString.length)
    for (let i = 0; i < binaryString.length; i++) {
      bytes[i] = binaryString.charCodeAt(i)
    }

    // Gemini returns 16-bit PCM at 24kHz
    const samples = new Int16Array(bytes.buffer)
    const floatSamples = new Float32Array(samples.length)
    for (let i = 0; i < samples.length; i++) {
      floatSamples[i] = samples[i] / 32768.0
    }

    const audioBuffer = this.audioContext.createBuffer(1, floatSamples.length, 24000)
    audioBuffer.getChannelData(0).set(floatSamples)

    this.audioQueue.push(audioBuffer)

    if (!this.isPlaying) {
      this.updateState("speaking")
      this.playNextChunk()
    }
  }

  playNextChunk() {
    if (this.audioQueue.length === 0) {
      if (this.streamComplete) {
        this.isPlaying = false
        this.updateState("idle")
      } else {
        // Wait for more chunks
        setTimeout(() => this.playNextChunk(), 50)
      }
      return
    }

    this.isPlaying = true
    const buffer = this.audioQueue.shift()

    const source = this.audioContext.createBufferSource()
    source.buffer = buffer
    source.connect(this.audioContext.destination)

    const currentTime = this.audioContext.currentTime
    const startTime = Math.max(currentTime, this.nextPlayTime)
    source.start(startTime)
    this.nextPlayTime = startTime + buffer.duration

    source.onended = () => {
      this.playNextChunk()
    }
  }

  cleanupSubscription() {
    if (this.subscription) {
      this.subscription.unsubscribe()
      this.subscription = null
    }
  }

  cleanupAudioContext() {
    if (this.audioContext) {
      this.audioContext.close()
      this.audioContext = null
    }
  }

  // PCM capture via AudioWorklet (for bidirectional streaming)
  async setupPcmCapture() {
    if (!this.stream) return false

    try {
      this.captureContext = new AudioContext({ sampleRate: 48000 })
      await this.captureContext.audioWorklet.addModule("/worklets/pcm_capture_processor.js")

      const source = this.captureContext.createMediaStreamSource(this.stream)
      this.pcmWorklet = new AudioWorkletNode(this.captureContext, "pcm-capture-processor")

      this.pcmWorklet.port.onmessage = (event) => {
        this.handlePcmChunk(event.data)
      }

      source.connect(this.pcmWorklet)
      return true
    } catch (error) {
      console.error("[VoiceChat] PCM capture setup failed:", error)
      return false
    }
  }

  handlePcmChunk(arrayBuffer) {
    if (this.state !== "recording") return

    const base64 = this.arrayBufferToBase64(arrayBuffer)
    if (this.subscription && this.bidirectionalValue) {
      this.subscription.sendAudio({ type: "audio", data: base64 })
    }
  }

  arrayBufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer)
    let binary = ""
    for (let i = 0; i < bytes.byteLength; i++) {
      binary += String.fromCharCode(bytes[i])
    }
    return btoa(binary)
  }

  cleanupPcmCapture() {
    if (this.pcmWorklet) {
      this.pcmWorklet.disconnect()
      this.pcmWorklet = null
    }
    if (this.captureContext) {
      this.captureContext.close()
      this.captureContext = null
    }
  }
}
