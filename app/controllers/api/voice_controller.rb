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
      pcm_base64 = AudioConverter.bytes_to_gemini_pcm(audio_bytes, format: detect_format(audio_file))

      gemini = GeminiLiveSyncService.new(modality: :audio)
      gemini.connect
      response = gemini.send_audio(pcm_base64)
      gemini.disconnect

      if response[:audio_data].blank?
        return render json: { error: I18n.t("voice.errors.processing_failed") }, status: :unprocessable_entity
      end

      wav_data = AudioConverter.gemini_pcm_to_wav(response[:audio_data])

      send_data wav_data,
                type: "audio/wav",
                disposition: "inline",
                filename: "response.wav"
    end

    # POST /api/voice/stream
    # Accepts audio upload, streams response chunks via ActionCable
    def stream
      stream_id = params[:stream_id]
      unless stream_id.present?
        return render json: { error: "Missing stream_id" }, status: :bad_request
      end

      unless params[:audio].present?
        return render json: { error: I18n.t("voice.errors.no_audio") }, status: :bad_request
      end

      audio_file = params[:audio]
      audio_bytes = audio_file.read
      pcm_base64 = AudioConverter.bytes_to_gemini_pcm(audio_bytes, format: detect_format(audio_file))

      gemini = GeminiLiveSyncService.new(modality: :audio)
      gemini.connect

      chunk_count = 0
      gemini.send_audio(pcm_base64) do |chunk|
        chunk_count += 1
        ActionCable.server.broadcast("voice_#{stream_id}", {
          type: "audio_chunk",
          audio: chunk
        })
      end

      gemini.disconnect
      ActionCable.server.broadcast("voice_#{stream_id}", { type: "complete" })

      render json: { status: "complete", chunks: chunk_count }
    end

    # GET /api/voice/test - test text-to-audio (no microphone needed)
    def test
      gemini = GeminiLiveSyncService.new(modality: :audio)
      gemini.connect
      response = gemini.send_text_for_audio("Hello, this is a test.")
      gemini.disconnect

      if response[:audio_data].blank?
        return render json: { error: "No audio response" }, status: :unprocessable_entity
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
