import consumer from "channels/consumer"

export function subscribeToVoice(streamId, callbacks) {
  return consumer.subscriptions.create(
    { channel: "VoiceChannel", stream_id: streamId },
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
        } else if (data.type === "complete") {
          if (callbacks.onComplete) callbacks.onComplete()
        } else if (data.type === "error") {
          if (callbacks.onError) callbacks.onError(data.message)
        }
      }
    }
  )
}
