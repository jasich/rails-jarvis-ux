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

      Rails.logger.info "[Voice] Connecting to Gemini via subprocess..."

      # Run in separate process to avoid Puma thread conflicts with websocket-client-simple
      # Save PCM to temp file for subprocess to read
      pcm_path = Rails.root.join("tmp", "pcm_input_#{Process.pid}.b64")
      response_path = Rails.root.join("tmp", "audio_response_#{Process.pid}.b64")
      File.write(pcm_path, pcm_base64)

      script = <<~RUBY
        pcm_base64 = File.read("#{pcm_path}")
        gemini = GeminiLiveService.new(modality: :audio)
        gemini.connect
        response = gemini.send_audio(pcm_base64)
        gemini.disconnect
        File.write("#{response_path}", response[:audio_data] || "")
      RUBY

      success = system("bin/rails", "runner", script)
      Rails.logger.info "[Voice] Subprocess finished, success=#{success}"

      unless success && File.exist?(response_path)
        File.delete(pcm_path) if File.exist?(pcm_path)
        raise "Gemini subprocess failed"
      end

      audio_response = File.read(response_path)
      Rails.logger.info "[Voice] Got response: #{audio_response.length} bytes"

      # Cleanup temp files
      File.delete(pcm_path) if File.exist?(pcm_path)
      File.delete(response_path) if File.exist?(response_path)

      response = { audio_data: audio_response }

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
