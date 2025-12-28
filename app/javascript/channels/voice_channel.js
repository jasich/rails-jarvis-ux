import consumer from "channels/consumer"

export function subscribeToVoice(streamId, callbacks) {
  const bidirectional = callbacks.bidirectional || false

  return consumer.subscriptions.create(
    { channel: "VoiceChannel", stream_id: streamId, bidirectional: bidirectional },
    {
      connected() {
        if (callbacks.onConnected) callbacks.onConnected()
      },

      disconnected() {
        if (callbacks.onDisconnected) callbacks.onDisconnected()
      },

      received(data) {
        if (data.type === "audio_chunk") {
          if (callbacks.onAudioChunk) callbacks.onAudioChunk(data.audio)
        } else if (data.type === "turn_complete") {
          if (callbacks.onTurnComplete) callbacks.onTurnComplete()
        } else if (data.type === "complete") {
          if (callbacks.onComplete) callbacks.onComplete()
        } else if (data.type === "error") {
          if (callbacks.onError) callbacks.onError(data.message)
        }
      },

      // Send audio chunk to server
      sendAudio(data) {
        this.perform("receive", data)
      },

      // Send end of turn signal
      endTurn() {
        this.perform("receive", { type: "end_turn" })
      }
    }
  )
}
