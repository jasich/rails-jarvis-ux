# Synchronous WebSocket client using websocket gem + Ruby sockets
# No background threads - works with Puma's threading model
class SyncWebsocketClient
  attr_reader :connected

  def initialize(url)
    @url = url
    @uri = URI.parse(url)
    @connected = false
    @handshake = nil
  end

  def connect
    @socket = create_socket
    perform_handshake
    @connected = true
  end

  def send_text(data)
    raise "Not connected" unless @connected
    frame = WebSocket::Frame::Outgoing::Client.new(
      version: @handshake.version,
      data: data,
      type: :text
    )
    @socket.write(frame.to_s)
  end

  def receive
    raise "Not connected" unless @connected
    frame = WebSocket::Frame::Incoming::Client.new(version: @handshake.version)

    loop do
      data = @socket.readpartial(4096)
      frame << data
      while (msg = frame.next)
        return msg
      end
    end
  end

  # Receive with timeout
  def receive_with_timeout(timeout: 30)
    raise "Not connected" unless @connected
    frame = WebSocket::Frame::Incoming::Client.new(version: @handshake.version)
    deadline = Time.now + timeout

    loop do
      remaining = deadline - Time.now
      raise "Timeout waiting for message" if remaining <= 0

      ready = IO.select([@socket], nil, nil, [remaining, 1].min)
      next unless ready

      begin
        data = @socket.read_nonblock(4096)
        frame << data
        while (msg = frame.next)
          return msg
        end
      rescue IO::WaitReadable
        # Continue waiting
      end
    end
  end

  def close
    return unless @connected
    begin
      frame = WebSocket::Frame::Outgoing::Client.new(
        version: @handshake.version,
        type: :close
      )
      @socket.write(frame.to_s)
    rescue
      # Ignore errors on close
    end
    @socket.close
    @connected = false
  end

  private

  def create_socket
    tcp = TCPSocket.new(@uri.host, @uri.port || 443)
    if @uri.scheme == "wss"
      ctx = OpenSSL::SSL::SSLContext.new
      ctx.verify_mode = OpenSSL::SSL::VERIFY_PEER
      ctx.cert_store = OpenSSL::X509::Store.new.tap(&:set_default_paths)
      ssl = OpenSSL::SSL::SSLSocket.new(tcp, ctx)
      ssl.hostname = @uri.host
      ssl.sync_close = true
      ssl.connect
      ssl
    else
      tcp
    end
  end

  def perform_handshake
    @handshake = WebSocket::Handshake::Client.new(url: @url)

    @socket.write(@handshake.to_s)

    # Read handshake response - feed chunks incrementally
    loop do
      chunk = @socket.readpartial(1024)
      @handshake << chunk
      break if @handshake.finished?
    end

    raise "Handshake failed: #{@handshake.error}" unless @handshake.valid?
  end
end
