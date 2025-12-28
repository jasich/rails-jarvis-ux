module Api
  class VoiceController < ApplicationController
    skip_before_action :verify_authenticity_token

    # POST /api/voice
    # Accepts audio upload, returns audio response from Gemini
    def create
      unless params[:audio].present?
        return render json: { error: I18n.t("voice.errors.no_audio") }, status: :bad_request
      end

      audio_file = params[:audio]
      audio_bytes = audio_file.read
      Rails.logger.info "[Voice] Received #{audio_bytes.bytesize} bytes, type: #{audio_file.content_type}"

      # Save for debugging
      debug_path = Rails.root.join("tmp", "debug_audio.webm")
      File.binwrite(debug_path, audio_bytes)
      Rails.logger.info "[Voice] Saved to #{debug_path}"

      Rails.logger.info "[Voice] Converting audio to PCM..."
      Rails.logger.info "[Voice] WebM header: #{audio_bytes[0..20].bytes.map{|b| b.to_s(16).rjust(2,'0')}.join(' ')}"
      pcm_base64 = AudioConverter.bytes_to_gemini_pcm(audio_bytes, format: detect_format(audio_file))
      Rails.logger.info "[Voice] PCM base64 length: #{pcm_base64.length}"

      # Verify PCM data
      pcm_raw = Base64.decode64(pcm_base64)
      Rails.logger.info "[Voice] PCM raw: #{pcm_raw.bytesize} bytes, first samples: #{pcm_raw[0..20].unpack('s<*').inspect}"

      Rails.logger.info "[Voice] Connecting to Gemini..."
      start_time = Time.now

      gemini = GeminiLiveSyncService.new(modality: :audio)
      gemini.connect
      response = gemini.send_audio(pcm_base64)
      gemini.disconnect

      elapsed = Time.now - start_time
      Rails.logger.info "[Voice] Got response: #{response[:audio_data]&.length || 0} bytes in #{elapsed.round(2)}s"

      if response[:audio_data].blank?
        return render json: { error: I18n.t("voice.errors.processing_failed") }, status: :unprocessable_entity
      end

      wav_data = AudioConverter.gemini_pcm_to_wav(response[:audio_data])
      Rails.logger.info "[Voice] Sending WAV response: #{wav_data.bytesize} bytes"

      send_data wav_data,
                type: "audio/wav",
                disposition: "inline",
                filename: "response.wav"
    end

    # GET /api/voice/test - test text-to-audio (no microphone needed)
    def test
      Rails.logger.info "[Voice] Testing text-to-audio..."
      start_time = Time.now

      gemini = GeminiLiveSyncService.new(modality: :audio)
      gemini.connect
      response = gemini.send_text_for_audio("Hello, this is a test.")
      gemini.disconnect

      elapsed = Time.now - start_time
      Rails.logger.info "[Voice] Test complete in #{elapsed.round(2)}s"

      if response[:audio_data].blank?
        return render json: { error: "No audio response", elapsed: elapsed }, status: :unprocessable_entity
      end

      wav_data = AudioConverter.gemini_pcm_to_wav(response[:audio_data])
      send_data wav_data, type: "audio/wav", disposition: "inline", filename: "test.wav"
    end

    private

    def detect_format(file)
      content_type = file.content_type
      case content_type
      when "audio/webm", "audio/webm;codecs=opus"
        "webm"
      when "audio/wav", "audio/wave"
        "wav"
      when "audio/ogg"
        "ogg"
      else
        "webm"
      end
    end
  end
end
