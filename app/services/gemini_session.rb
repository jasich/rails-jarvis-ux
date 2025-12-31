# Persistent Gemini Live session with callback-based response handling
# Designed for bidirectional streaming via ActionCable
class GeminiSession
  attr_reader :connected, :setup_complete

  KEEPALIVE_INTERVAL = 30  # seconds

  def initialize(on_audio:, on_turn_complete:, on_error: nil)
    @config = Gemini.configuration
    @on_audio = on_audio
    @on_turn_complete = on_turn_complete
    @on_error = on_error
    @connected = false
    @setup_complete = false
    @mutex = Mutex.new
    @receive_thread = nil
    @keepalive_thread = nil
  end

  def connect
    return if @connected

    url = @config.websocket_url_with_key
    Rails.logger.info "[GeminiSession] Connecting..."
    @ws = SyncWebsocketClient.new(url)
    @ws.connect
    @connected = true

    send_setup_message
    wait_for_setup

    start_receive_thread
    start_keepalive_thread
    Rails.logger.info "[GeminiSession] Ready"
    true
  end

  def disconnect
    return unless @connected

    @connected = false
    @setup_complete = false
    stop_keepalive_thread
    stop_receive_thread
    @ws&.close
    Rails.logger.info "[GeminiSession] Disconnected"
  end

  # Send audio chunk (call from any thread)
  def send_audio(base64_data)
    return unless @connected && @setup_complete

    message = {
      realtimeInput: {
        mediaChunks: [{
          data: base64_data,
          mimeType: "audio/pcm;rate=16000"
        }]
      }
    }

    send_message(message)
  end

  # Signal end of audio input
  def end_turn
    return unless @connected && @setup_complete

    message = { realtimeInput: { audioStreamEnd: true } }
    send_message(message)
  end

  private

  def send_message(message)
    @mutex.synchronize do
      @ws.send_text(message.to_json)
    end
  end

  def send_setup_message
    setup = {
      setup: {
        model: @config.model,
        generationConfig: {
          responseModalities: ["AUDIO"]
        },
        systemInstruction: {
          parts: [{ text: @config.system_instruction }]
        }
      }
    }
    send_message(setup)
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

  def start_receive_thread
    @receive_thread = Thread.new do
      receive_loop
    end
  end

  def stop_receive_thread
    @receive_thread&.kill
    @receive_thread = nil
  end

  def start_keepalive_thread
    @keepalive_thread = Thread.new do
      keepalive_loop
    end
  end

  def stop_keepalive_thread
    @keepalive_thread&.kill
    @keepalive_thread = nil
  end

  def keepalive_loop
    while @connected
      sleep KEEPALIVE_INTERVAL
      next unless @connected && @setup_complete

      ping = { clientContent: { turnComplete: false } }
      send_message(ping)
    end
  end

  def receive_loop
    while @connected
      begin
        msg = @ws.receive_with_timeout(timeout: 5)
        handle_message(msg)
      rescue => error
        next if error.message.include?("Timeout")
        Rails.logger.error "[GeminiSession] Receive error: #{error.message}"
        @on_error&.call(error.message)
        break unless @connected
      end
    end
  end

  def handle_message(msg)
    parsed = parse_message(msg)
    return unless parsed

    if parsed.key?("error")
      Rails.logger.error "[GeminiSession] API Error: #{parsed['error']}"
      @on_error&.call(parsed["error"].to_s)
      return
    end

    return unless parsed.key?("serverContent")

    content = parsed.dig("serverContent", "modelTurn", "parts")
    if content
      content.each do |part|
        inline_data = part["inlineData"]
        if inline_data&.dig("data")
          @on_audio.call(inline_data["data"])
        end
      end
    end

    if parsed.dig("serverContent", "turnComplete")
      @on_turn_complete.call
    end
  end

  def parse_message(msg)
    return nil unless msg
    return nil unless msg.type == :text || msg.type == :binary

    content = msg.data.force_encoding("UTF-8")
    JSON.parse(content)
  rescue JSON::ParserError => error
    Rails.logger.error "[GeminiSession] JSON parse error: #{error.message}"
    nil
  end
end
