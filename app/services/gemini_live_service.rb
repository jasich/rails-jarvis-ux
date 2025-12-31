# Service for interacting with Gemini Live API via WebSocket
class GeminiLiveService
  attr_reader :responses, :connected, :setup_complete, :modality

  MODALITIES = {
    text: [ "TEXT" ],
    audio: [ "AUDIO" ]
  }.freeze

  def initialize(modality: :text)
    @config = Gemini.configuration
    @modality = modality
    @responses = []
    @connected = false
    @setup_complete = false
    @response_queue = Queue.new
    @mutex = Mutex.new
    @connection_cv = ConditionVariable.new
    @setup_cv = ConditionVariable.new
  end

  def connect
    return if @connected

    url = @config.websocket_url_with_key
    Rails.logger.info "[GeminiLive] Connecting to: #{url[0..80]}..."
    @ws = WebSocket::Client::Simple.connect(url)
    setup_callbacks
    wait_for_connection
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

  def send_text(text)
    raise "Not connected" unless @connected && @setup_complete

    message = {
      clientContent: {
        turns: [ { parts: [ { text: text } ] } ],
        turnComplete: true
      }
    }

    @ws.send(message.to_json)
    collect_response
  end

  # Send audio data to Gemini
  # @param audio_data [String] Base64-encoded 16-bit PCM audio at 16kHz mono
  # @param end_of_turn [Boolean] Whether this is the final audio chunk
  def send_audio(audio_data, end_of_turn: true)
    raise "Not connected" unless @connected && @setup_complete

    # Use mediaChunks format (as per SDK sample)
    message = {
      realtimeInput: {
        mediaChunks: [
          {
            data: audio_data,
            mimeType: "audio/pcm;rate=16000"
          }
        ]
      }
    }

    json_msg = message.to_json
    Rails.logger.info "[GeminiLive] Sending audio: #{audio_data.length} bytes base64, msg size: #{json_msg.bytesize}"

    # Save for debugging
    File.binwrite(Rails.root.join("tmp", "debug_msg.json"), json_msg)

    @ws.send(json_msg)

    # realtimeInput uses VAD, so we don't send turnComplete
    # Just wait for response
    collect_audio_response if end_of_turn
  end

  # Send text and receive audio response (for audio modality)
  # @param text [String] Text to speak
  # @return [Hash] { audio_data: String, mime_type: String }
  def send_text_for_audio(text)
    raise "Not connected" unless @connected && @setup_complete
    raise "Must be in audio modality" unless @modality == :audio

    message = {
      clientContent: {
        turns: [ { parts: [ { text: text } ] } ],
        turnComplete: true
      }
    }

    @ws.send(message.to_json)
    collect_audio_response
  end

  def setup_callbacks
    service = self

    @ws.on :open do
      Rails.logger.info "[GeminiLive] WebSocket connected"
      service.signal_connected
    end

    @ws.on :message do |msg|
      Rails.logger.debug "[GeminiLive] Received: #{msg.data}"
      service.handle_message(msg.data)
    end

    @ws.on :error do |e|
      Rails.logger.error "[GeminiLive] WebSocket error: #{e.inspect}"
    end

    @ws.on :close do |e|
      Rails.logger.info "[GeminiLive] WebSocket closed: #{e.inspect}"
      service.instance_variable_set(:@connected, false)
      service.instance_variable_set(:@setup_complete, false)
    end
  end

  def signal_connected
    @mutex.synchronize do
      @connected = true
      @connection_cv.broadcast
    end
  end

  def signal_setup_complete
    @mutex.synchronize do
      @setup_complete = true
      @setup_cv.broadcast
    end
  end

  def wait_for_connection(timeout: 5)
    @mutex.synchronize do
      deadline = Time.now + timeout
      while !@connected && Time.now < deadline
        remaining = deadline - Time.now
        break if remaining <= 0
        @connection_cv.wait(@mutex, remaining)
      end
      raise "Connection timeout" unless @connected
    end
  end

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

    Rails.logger.info "[GeminiLive] Sending setup: #{setup.to_json}"
    @ws.send(setup.to_json)
  end

  def wait_for_setup(timeout: 10)
    @mutex.synchronize do
      deadline = Time.now + timeout
      while !@setup_complete && Time.now < deadline
        remaining = deadline - Time.now
        break if remaining <= 0
        @setup_cv.wait(@mutex, remaining)
      end
      raise "Setup timeout" unless @setup_complete
    end
    # Extra delay to ensure connection is fully ready for messages
    sleep 0.3
  end

  def handle_message(data)
    Rails.logger.info "[GeminiLive] Raw message (first 300): #{data[0..300]}"
    parsed = JSON.parse(data)
    Rails.logger.info "[GeminiLive] Message keys: #{parsed.keys}"

    if parsed.key?("setupComplete")
      signal_setup_complete
      Rails.logger.info "[GeminiLive] Setup complete"
    elsif parsed.key?("serverContent")
      Rails.logger.info "[GeminiLive] serverContent turnComplete=#{parsed.dig('serverContent', 'turnComplete')}"
      @response_queue.push(parsed)
    elsif parsed.key?("error")
      Rails.logger.error "[GeminiLive] API Error: #{parsed['error']}"
      # Also push error to queue so collect_audio_response can see it
      @response_queue.push(parsed)
    else
      Rails.logger.info "[GeminiLive] Unknown message: #{data[0..200]}"
    end
  rescue JSON::ParserError => e
    Rails.logger.error "[GeminiLive] JSON parse error: #{e.message}"
  end

  private

  def collect_response(timeout: 30)
    full_response = ""
    start = Time.now

    loop do
      begin
        msg = @response_queue.pop(true)
        content = msg.dig("serverContent", "modelTurn", "parts")
        if content
          content.each do |part|
            full_response += part["text"] if part["text"]
          end
        end

        break if msg.dig("serverContent", "turnComplete")
      rescue ThreadError
        break if Time.now - start > timeout
        sleep 0.05
      end
    end

    @responses << full_response
    full_response
  end

  # Collect audio response chunks and assemble into complete audio
  # @return [Hash] { audio_data: String (base64), mime_type: String }
  def collect_audio_response(timeout: 30)
    audio_chunks = []
    start = Time.now

    loop do
      begin
        msg = @response_queue.pop(true)
        content = msg.dig("serverContent", "modelTurn", "parts")

        if content
          content.each do |part|
            inline_data = part["inlineData"]
            if inline_data && inline_data["data"]
              audio_chunks << inline_data["data"]
              Rails.logger.debug "[GeminiLive] Received audio chunk: #{inline_data["data"].length} bytes"
            end
          end
        end

        break if msg.dig("serverContent", "turnComplete")
      rescue ThreadError
        break if Time.now - start > timeout
        sleep 0.05
      end
    end

    combined_audio = audio_chunks.join
    Rails.logger.info "[GeminiLive] Collected #{audio_chunks.size} audio chunks, total: #{combined_audio.length} bytes"

    result = { audio_data: combined_audio, mime_type: "audio/pcm;rate=24000" }
    @responses << result
    result
  end
end
