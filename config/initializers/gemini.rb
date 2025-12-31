# Gemini Live API configuration
module Gemini
  class Configuration
    attr_accessor :api_key, :model, :websocket_url, :system_instruction

    def initialize
      @api_key = Rails.application.credentials.dig(:gemini, :api_key) || ENV["GEMINI_API_KEY"]
      @model = "models/gemini-2.0-flash-exp"
      @websocket_url = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContent"
      @system_instruction = <<~INSTRUCTION.strip
        You are JARVIS, an intelligent AI assistant. Maintain context throughout our conversation.
        Remember what we've discussed and reference it when relevant. Be concise and helpful.
      INSTRUCTION
    end

    def websocket_url_with_key
      "#{websocket_url}?key=#{api_key}"
    end
  end

  class << self
    def configuration
      @configuration ||= Configuration.new
    end

    def configure
      yield(configuration)
    end
  end
end
