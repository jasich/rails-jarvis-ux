class VoiceChannel < ApplicationCable::Channel
  def subscribed
    @stream_id = params[:stream_id] || SecureRandom.uuid
    @bidirectional = params[:bidirectional] == true
    stream_from "voice_#{@stream_id}"

    if @bidirectional
      setup_gemini_session
    end

    Rails.logger.info "[VoiceChannel] Subscribed: #{@stream_id} (bidirectional=#{@bidirectional})"
  end

  def unsubscribed
    @gemini&.disconnect
    Rails.logger.info "[VoiceChannel] Unsubscribed: #{@stream_id}"
  end

  def setup_gemini_session
    @gemini = GeminiSession.new(
      on_audio: ->(chunk) { broadcast_audio(chunk) },
      on_turn_complete: -> { broadcast_turn_complete },
      on_error: ->(msg) { broadcast_error(msg) }
    )
    @gemini.connect
  rescue => error
    Rails.logger.error "[VoiceChannel] Gemini setup failed: #{error.message}"
    broadcast_error("Failed to connect to AI service")
  end

  # Receive data from client (bidirectional streaming)
  def receive(data)
    case data["type"]
    when "audio"
      handle_audio(data["data"])
    when "end_turn"
      handle_end_turn
    end
  end

  private

  def handle_audio(base64_data)
    return unless base64_data.present?
    @gemini&.send_audio(base64_data)
  end

  def handle_end_turn
    @gemini&.end_turn
  end

  def broadcast_audio(chunk)
    ActionCable.server.broadcast("voice_#{@stream_id}", {
      type: "audio_chunk",
      audio: chunk
    })
  end

  def broadcast_turn_complete
    ActionCable.server.broadcast("voice_#{@stream_id}", { type: "turn_complete" })
  end

  def broadcast_error(message)
    ActionCable.server.broadcast("voice_#{@stream_id}", { type: "error", message: message })
  end
end
