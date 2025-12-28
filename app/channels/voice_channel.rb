class VoiceChannel < ApplicationCable::Channel
  def subscribed
    @stream_id = params[:stream_id] || SecureRandom.uuid
    stream_from "voice_#{@stream_id}"
  end

  def unsubscribed
  end
end
