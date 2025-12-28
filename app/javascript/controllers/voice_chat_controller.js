import { Controller } from "@hotwired/stimulus"

// Voice chat controller for push-to-talk interface
// States: idle, recording, processing, speaking
export default class extends Controller {
  static targets = ["button", "buttonText", "status", "audio"]
  static values = {
    idleText: String,
    recordingText: String,
    processingText: String,
    speakingText: String
  }

  connect() {
    this.state = "idle"
    this.mediaRecorder = null
    this.audioChunks = []
    this.stream = null

    this.requestMicrophonePermission()
  }

  disconnect() {
    this.stopStream()
  }

  async requestMicrophonePermission() {
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      this.setupMediaRecorder()
    } catch (error) {
      console.error("Microphone permission denied:", error)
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
    if (this.state !== "idle" || !this.mediaRecorder) return

    this.audioChunks = []
    this.mediaRecorder.start()
    this.updateState("recording")
  }

  stopRecording(event) {
    event.preventDefault()
    if (this.state !== "recording" || !this.mediaRecorder) return

    this.mediaRecorder.stop()
    this.updateState("processing")
  }

  async processRecording() {
    const audioBlob = new Blob(this.audioChunks, { type: this.mediaRecorder.mimeType })
    console.log("[VoiceChat] Recording blob:", audioBlob.size, "bytes, type:", audioBlob.type)

    if (audioBlob.size === 0) {
      console.log("[VoiceChat] Empty recording, returning to idle")
      this.updateState("idle")
      return
    }

    try {
      const formData = new FormData()
      formData.append("audio", audioBlob, "recording.webm")

      const controller = new AbortController()
      const timeoutId = setTimeout(() => controller.abort(), 60000)

      console.log("[VoiceChat] Sending to /api/voice...")
      const response = await fetch("/api/voice", {
        method: "POST",
        body: formData,
        signal: controller.signal
      })

      clearTimeout(timeoutId)
      console.log("[VoiceChat] Response status:", response.status)

      if (!response.ok) {
        const errorText = await response.text()
        console.error("[VoiceChat] Error response:", errorText)
        throw new Error(`HTTP ${response.status}: ${errorText}`)
      }

      const audioData = await response.blob()
      console.log("[VoiceChat] Received audio:", audioData.size, "bytes")
      this.playResponse(audioData)
    } catch (error) {
      console.error("[VoiceChat] Error processing voice:", error)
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
}
