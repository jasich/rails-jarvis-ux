import { Controller } from "@hotwired/stimulus"
import { subscribeToVoice } from "channels/voice_channel"

// Voice chat controller for always-on listening with mute toggle
// States: muted, listening, speaking
export default class extends Controller {
  static targets = [
    "button", "buttonText", "buttonContent", "status", "audio",
    "ring1", "ring2", "ring3", "statusDot", "levelBar",
    "micIcon", "micOffIcon", "spinner", "equalizer", "waveform"
  ]
  static values = {
    mutedText: String,
    listeningText: String,
    processingText: String,
    speakingText: String,
    streaming: { type: Boolean, default: true },
    bidirectional: { type: Boolean, default: false }
  }

  connect() {
    this.state = "muted"
    this.muted = true
    this.mediaRecorder = null
    this.audioChunks = []
    this.stream = null
    this.subscription = null
    this.audioContext = null
    this.audioQueue = []
    this.isPlaying = false
    this.pcmWorklet = null
    this.analyser = null
    this.animationFrame = null

    this.initWaveformCanvas()
    this.requestMicrophonePermission()
  }

  disconnect() {
    this.stopStream()
    this.cleanupSubscription()
    this.cleanupAudioContext()
    this.cleanupPcmCapture()
    this.stopVisualization()
  }

  initWaveformCanvas() {
    if (!this.hasWaveformTarget) return
    const canvas = this.waveformTarget
    canvas.width = window.innerWidth
    canvas.height = 96
    this.waveformCtx = canvas.getContext("2d")
  }

  async requestMicrophonePermission() {
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      this.setupMediaRecorder()
      this.setupAudioAnalyser()
      // Auto-start bidirectional session (stays connected, starts muted)
      if (this.bidirectionalValue) {
        this.setupBidirectionalSession()
      }
    } catch (error) {
      this.updateStatus("error", this.element.dataset.microphoneDeniedText)
    }
  }

  setupAudioAnalyser() {
    if (!this.stream) return

    this.visualizerContext = new AudioContext()
    this.analyser = this.visualizerContext.createAnalyser()
    this.analyser.fftSize = 256
    this.analyser.smoothingTimeConstant = 0.8

    const source = this.visualizerContext.createMediaStreamSource(this.stream)
    source.connect(this.analyser)

    this.dataArray = new Uint8Array(this.analyser.frequencyBinCount)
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

  // Mute toggle handler
  toggleMute(event) {
    event.preventDefault()
    if (this.state === "speaking") return

    this.muted = !this.muted

    if (this.muted) {
      this.updateState("muted")
      this.stopVisualization()
      this.resetLevelBars()
    } else {
      this.updateState("listening")
      this.startVisualization()
    }
  }

  // Setup persistent bidirectional session (called once on connect)
  async setupBidirectionalSession() {
    const streamId = crypto.randomUUID()

    this.initAudioContext()
    this.audioQueue = []
    this.isPlaying = false
    this.streamComplete = false

    this.subscription = subscribeToVoice(streamId, {
      bidirectional: true,
      onConnected: async () => {
        const success = await this.setupPcmCapture()
        if (!success) {
          this.cleanupSubscription()
        }
        // Stay in muted state until user unmutes
        this.updateState("muted")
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
        this.updateState("muted")
      },
      onDisconnected: () => {
        this.cleanupBidirectional()
        this.updateState("muted")
      }
    })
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
        console.error("[VoiceChat] Stream error:", message)
        this.cleanupSubscription()
        this.updateState("idle")
      },
      onDisconnected: () => {
        this.cleanupSubscription()
        if (this.state !== "idle") {
          this.updateState("idle")
        }
      }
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

    // Update ring colors
    this.updateRingStates(newState)

    // Update status dot color
    this.updateStatusDot(newState)

    // Update button content visibility
    this.updateButtonContent(newState)

    const statusTexts = {
      muted: this.mutedTextValue,
      listening: this.listeningTextValue,
      processing: this.processingTextValue,
      speaking: this.speakingTextValue
    }

    const buttonTexts = {
      muted: "Unmute",
      listening: "Mute",
      processing: "",
      speaking: ""
    }

    this.statusTarget.textContent = statusTexts[newState] || ""
    this.buttonTextTarget.textContent = buttonTexts[newState] || ""

    // Disable button only during speaking
    this.buttonTarget.disabled = (newState === "speaking")

    // Handle visualizations
    if (newState === "listening") {
      this.startVisualization()
    } else if (newState !== "speaking") {
      this.stopVisualization()
      this.resetLevelBars()
    }
  }

  updateRingStates(state) {
    const rings = [this.ring1Target, this.ring2Target, this.ring3Target]
    rings.forEach(ring => {
      if (ring) {
        ring.dataset.state = state
      }
    })
  }

  updateStatusDot(state) {
    if (!this.hasStatusDotTarget) return

    const colors = {
      muted: "bg-gray-500",
      listening: "bg-cyan-glow",
      processing: "bg-cyan-dim",
      speaking: "bg-violet-glow",
      error: "bg-error-glow"
    }

    // Remove all color classes
    this.statusDotTarget.className = "w-2 h-2 rounded-full transition-colors duration-300"
    this.statusDotTarget.classList.add(colors[state] || colors.muted)
  }

  updateButtonContent(state) {
    const showMicContent = state === "muted" || state === "listening"
    const showSpinner = state === "processing"
    const showEqualizer = state === "speaking"

    if (this.hasButtonContentTarget) {
      this.buttonContentTarget.style.display = showMicContent ? "flex" : "none"
    }
    if (this.hasSpinnerTarget) {
      this.spinnerTarget.style.display = showSpinner ? "block" : "none"
    }
    if (this.hasEqualizerTarget) {
      this.equalizerTarget.style.display = showEqualizer ? "flex" : "none"
    }

    // Toggle mic icons based on mute state
    if (this.hasMicIconTarget) {
      this.micIconTarget.style.display = state === "listening" ? "block" : "none"
    }
    if (this.hasMicOffIconTarget) {
      this.micOffIconTarget.style.display = state === "muted" ? "block" : "none"
    }
  }

  startVisualization() {
    if (!this.analyser) return

    const visualize = () => {
      if (this.state !== "listening") return

      this.analyser.getByteFrequencyData(this.dataArray)

      // Update level bars
      this.updateLevelBars()

      // Update waveform
      this.drawWaveform()

      this.animationFrame = requestAnimationFrame(visualize)
    }

    visualize()
  }

  stopVisualization() {
    if (this.animationFrame) {
      cancelAnimationFrame(this.animationFrame)
      this.animationFrame = null
    }
    this.clearWaveform()
  }

  updateLevelBars() {
    if (!this.hasLevelBarTarget) return

    const bars = this.levelBarTargets
    const binSize = Math.floor(this.dataArray.length / bars.length)

    bars.forEach((bar, i) => {
      const start = i * binSize
      let sum = 0
      for (let j = start; j < start + binSize; j++) {
        sum += this.dataArray[j]
      }
      const average = sum / binSize
      const height = Math.max(4, (average / 255) * 16)
      bar.style.height = `${height}px`
      bar.style.opacity = 0.3 + (average / 255) * 0.7
    })
  }

  resetLevelBars() {
    if (!this.hasLevelBarTarget) return
    this.levelBarTargets.forEach(bar => {
      bar.style.height = "4px"
      bar.style.opacity = "0.3"
    })
  }

  drawWaveform() {
    if (!this.waveformCtx || !this.analyser) return

    const canvas = this.waveformTarget
    const ctx = this.waveformCtx
    const width = canvas.width
    const height = canvas.height

    ctx.clearRect(0, 0, width, height)

    // Draw frequency bars as waveform
    const barWidth = width / this.dataArray.length
    const gradient = ctx.createLinearGradient(0, height, 0, 0)
    gradient.addColorStop(0, "rgba(0, 212, 255, 0)")
    gradient.addColorStop(1, "rgba(0, 212, 255, 0.6)")

    ctx.fillStyle = gradient

    for (let i = 0; i < this.dataArray.length; i++) {
      const barHeight = (this.dataArray[i] / 255) * height
      const x = i * barWidth
      ctx.fillRect(x, height - barHeight, barWidth - 1, barHeight)
    }
  }

  clearWaveform() {
    if (!this.waveformCtx) return
    this.waveformCtx.clearRect(0, 0, this.waveformTarget.width, this.waveformTarget.height)
  }

  updateStatus(state, message) {
    this.statusTarget.textContent = message
    this.buttonTarget.dataset.state = state
    this.updateStatusDot(state)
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
        this.streamComplete = false
        // Return to listening or muted state based on mute toggle
        this.updateState(this.muted ? "muted" : "listening")
        if (!this.muted) {
          this.startVisualization()
        }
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
    if (this.visualizerContext) {
      this.visualizerContext.close()
      this.visualizerContext = null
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
    // Only send audio when not muted
    if (this.muted) return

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
