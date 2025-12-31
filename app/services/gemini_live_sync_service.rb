# Synchronous Gemini Live API service
# Uses SyncWebsocketClient to avoid threading conflicts with Puma
class GeminiLiveSyncService
  attr_reader :connected, :setup_complete, :modality

  MODALITIES = {
    text: ["TEXT"],
    audio: ["AUDIO"]
  }.freeze

  def initialize(modality: :text)
    @config = Gemini.configuration
    @modality = modality
    @connected = false
    @setup_complete = false
  end

  def connect
    return if @connected

    url = @config.websocket_url_with_key
    @ws = SyncWebsocketClient.new(url)
    @ws.connect
    @connected = true

    send_setup_message
    wait_for_setup

    @connected
  end

  def disconnect
    return unless @connected
    @ws&.close
    @connected = false
    @setup_complete = false
  end

  # Send audio data and receive audio response
  # If block given, yields each audio chunk as it arrives
  def send_audio(audio_data, end_of_turn: true, &block)
    raise "Not connected" unless @connected && @setup_complete

    # Send audio via realtimeInput
    audio_message = {
      realtimeInput: {
        mediaChunks: [
          {
            data: audio_data,
            mimeType: "audio/pcm;rate=16000"
          }
        ]
      }
    }

    @ws.send_text(audio_message.to_json)

    # Signal end of audio stream (required for pre-recorded audio)
    if end_of_turn
      end_message = { realtimeInput: { audioStreamEnd: true } }
      @ws.send_text(end_message.to_json)
      collect_audio_response(&block)
    end
  end

  # Send text and receive audio response
  def send_text_for_audio(text)
    raise "Not connected" unless @connected && @setup_complete
    raise "Must be in audio modality" unless @modality == :audio

    message = {
      clientContent: {
        turns: [{ parts: [{ text: text }] }],
        turnComplete: true
      }
    }

    @ws.send_text(message.to_json)
    collect_audio_response
  end

  private

  def send_setup_message
    setup = {
      setup: {
        model: @config.model,
        generationConfig: {
          responseModalities: MODALITIES.fetch(@modality)
        },
        systemInstruction: {
          parts: [{ text: @config.system_instruction }]
        }
      }
    }

    @ws.send_text(setup.to_json)
  end

  def wait_for_setup(timeout: 10)
    deadline = Time.now + timeout

    loop do
      raise "Setup timeout" if Time.now > deadline

      msg = @ws.receive_with_timeout(timeout: [deadline - Time.now, 1].max)
      parsed = parse_message(msg)

      if parsed&.key?("setupComplete")
        @setup_complete = true
        return
      end
    end
  end

  # Collect audio response, optionally yielding each chunk as it arrives
  # If block given, yields each chunk and returns nil
  # If no block, buffers and returns combined result
  def collect_audio_response(timeout: 30, &block)
    audio_chunks = []
    deadline = Time.now + timeout

    loop do
      raise "Response timeout" if Time.now > deadline

      msg = @ws.receive_with_timeout(timeout: [deadline - Time.now, 5].max)
      parsed = parse_message(msg)
      next unless parsed

      if parsed.key?("error")
        Rails.logger.error "[GeminiLiveSync] API Error: #{parsed['error']}"
        break
      end

      if parsed.key?("serverContent")
        content = parsed.dig("serverContent", "modelTurn", "parts")

        if content
          content.each do |part|
            inline_data = part["inlineData"]
            if inline_data&.dig("data")
              chunk = inline_data["data"]
              if block_given?
                yield chunk
              else
                audio_chunks << chunk
              end
            end
          end
        end

        break if parsed.dig("serverContent", "turnComplete")
      end
    end

    return nil if block_given?

    combined = audio_chunks.join
    { audio_data: combined, mime_type: "audio/pcm;rate=24000" }
  end

  def parse_message(msg)
    return nil unless msg
    return nil unless msg.type == :text || msg.type == :binary

    content = msg.data.force_encoding("UTF-8")
    JSON.parse(content)
  rescue JSON::ParserError => e
    Rails.logger.error "[GeminiLiveSync] JSON parse error: #{e.message}"
    nil
  end
end
