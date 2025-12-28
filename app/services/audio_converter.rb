require "open3"
require "base64"
require "tempfile"

# Audio format conversion utilities for Gemini Live API
# Input: 16-bit PCM, 16kHz, mono
# Output: 16-bit PCM, 24kHz, mono
#
# Note: WebM→PCM conversion requires FFmpeg. Install with:
#   brew install ffmpeg
#
# For POC without FFmpeg, browser can send raw PCM directly via AudioWorklet.
class AudioConverter
  GEMINI_INPUT_RATE = 16_000
  GEMINI_OUTPUT_RATE = 24_000

  class << self
    # Convert audio file to Gemini-compatible PCM format
    # @param input_path [String] Path to input audio file (WebM, WAV, etc.)
    # @return [String] Base64-encoded PCM data
    def to_gemini_pcm(input_path)
      output = Tempfile.new([ "pcm", ".raw" ])
      begin
        convert_to_pcm(input_path, output.path, sample_rate: GEMINI_INPUT_RATE)
        Base64.strict_encode64(File.binread(output.path))
      ensure
        output.close
        output.unlink
      end
    end

    # Convert raw audio bytes to Gemini-compatible PCM
    # @param audio_bytes [String] Raw audio bytes (WebM, WAV, etc.)
    # @param format [String] Input format hint (webm, wav, etc.)
    # @return [String] Base64-encoded PCM data
    def bytes_to_gemini_pcm(audio_bytes, format: "webm")
      input = Tempfile.new([ "input", ".#{format}" ])
      begin
        input.binmode
        input.write(audio_bytes)
        input.close
        to_gemini_pcm(input.path)
      ensure
        input.unlink
      end
    end

    # Convert Gemini output PCM to WAV for browser playback
    # @param base64_pcm [String] Base64-encoded PCM from Gemini (24kHz)
    # @return [String] Binary WAV data
    def gemini_pcm_to_wav(base64_pcm)
      pcm_data = Base64.decode64(base64_pcm)
      pcm_to_wav(pcm_data, sample_rate: GEMINI_OUTPUT_RATE)
    end

    # Wrap raw PCM in WAV header
    # @param pcm_data [String] Raw PCM bytes
    # @param sample_rate [Integer] Sample rate
    # @param channels [Integer] Number of channels
    # @param bits_per_sample [Integer] Bits per sample
    # @return [String] WAV file bytes
    def pcm_to_wav(pcm_data, sample_rate: 24_000, channels: 1, bits_per_sample: 16)
      byte_rate = sample_rate * channels * bits_per_sample / 8
      block_align = channels * bits_per_sample / 8
      data_size = pcm_data.bytesize

      header = [
        "RIFF",
        36 + data_size,
        "WAVE",
        "fmt ",
        16,
        1,
        channels,
        sample_rate,
        byte_rate,
        block_align,
        bits_per_sample,
        "data",
        data_size
      ].pack("A4VA4A4VvvVVvvA4V")

      header + pcm_data
    end

    # Encode raw PCM bytes to base64 for Gemini
    # Use when browser sends raw PCM via AudioWorklet
    # @param pcm_bytes [String] Raw 16-bit PCM bytes at 16kHz mono
    # @return [String] Base64-encoded PCM data
    def encode_pcm(pcm_bytes)
      Base64.strict_encode64(pcm_bytes)
    end

    # Check if FFmpeg is available for format conversion
    def ffmpeg_available?
      @ffmpeg_available ||= system("which ffmpeg > /dev/null 2>&1")
    end

    private

    def convert_to_pcm(input_path, output_path, sample_rate:)
      unless ffmpeg_available?
        raise "FFmpeg not installed. Install with: brew install ffmpeg"
      end

      cmd = [
        "ffmpeg",
        "-y",
        "-i", input_path,
        "-f", "s16le",
        "-acodec", "pcm_s16le",
        "-ar", sample_rate.to_s,
        "-ac", "1",
        output_path
      ]

      _stdout, stderr, status = Open3.capture3(*cmd)
      unless status.success?
        Rails.logger.error "[AudioConverter] FFmpeg error: #{stderr}"
        raise "Audio conversion failed: #{stderr}"
      end
    end
  end
end
