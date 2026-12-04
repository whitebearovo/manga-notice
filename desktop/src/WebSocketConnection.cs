using System;
using System.IO;
using System.Net.Sockets;
using System.Text;

namespace MangaNotice
{
    internal sealed class WebSocketConnection : IDisposable
    {
        private readonly NetworkStream stream;
        private readonly Action<string> textReceived;
        private readonly AppLogger logger;
        private readonly object sendLock = new object();
        private volatile bool open = true;
        private const int MaximumPayloadBytes = 32 * 1024 * 1024;

        public WebSocketConnection(NetworkStream stream, Action<string> textReceived, AppLogger logger)
        {
            this.stream = stream;
            this.textReceived = textReceived;
            this.logger = logger;
        }

        public bool IsOpen
        {
            get { return open; }
        }

        public void ReadLoop()
        {
            MemoryStream fragmented = null;
            int fragmentedOpcode = 0;

            try
            {
                while (open)
                {
                    byte[] header = ReadExactly(2);
                    if (header == null) break;

                    bool final = (header[0] & 0x80) != 0;
                    int opcode = header[0] & 0x0f;
                    bool masked = (header[1] & 0x80) != 0;
                    long length = header[1] & 0x7f;

                    if (length == 126)
                    {
                        byte[] extended = ReadExactly(2);
                        if (extended == null) break;
                        length = (extended[0] << 8) | extended[1];
                    }
                    else if (length == 127)
                    {
                        byte[] extended = ReadExactly(8);
                        if (extended == null) break;
                        length = 0;
                        for (int i = 0; i < 8; i++)
                        {
                            length = (length << 8) | extended[i];
                        }
                    }

                    if (length < 0 || length > MaximumPayloadBytes)
                    {
                        throw new InvalidDataException("WebSocket payload is too large.");
                    }
                    if (!masked)
                    {
                        throw new InvalidDataException("Client WebSocket frames must be masked.");
                    }

                    byte[] mask = ReadExactly(4);
                    if (mask == null) break;
                    byte[] payload = ReadExactly((int)length);
                    if (payload == null) break;
                    for (int i = 0; i < payload.Length; i++)
                    {
                        payload[i] = (byte)(payload[i] ^ mask[i % 4]);
                    }

                    if (opcode == 0x8)
                    {
                        try { SendFrame(0x8, payload); }
                        catch { }
                        break;
                    }
                    if (opcode == 0x9)
                    {
                        SendFrame(0xA, payload);
                        continue;
                    }
                    if (opcode == 0xA)
                    {
                        continue;
                    }

                    if (opcode == 0x0)
                    {
                        if (fragmented == null)
                        {
                            throw new InvalidDataException("Unexpected WebSocket continuation frame.");
                        }
                        fragmented.Write(payload, 0, payload.Length);
                        if (final)
                        {
                            byte[] complete = fragmented.ToArray();
                            fragmented.Dispose();
                            fragmented = null;
                            DispatchFrame(fragmentedOpcode, complete);
                        }
                        continue;
                    }

                    if (opcode != 0x1 && opcode != 0x2)
                    {
                        logger.Debug("Ignoring unsupported WebSocket opcode: " + opcode);
                        continue;
                    }

                    if (final)
                    {
                        DispatchFrame(opcode, payload);
                        continue;
                    }

                    if (fragmented != null)
                    {
                        fragmented.Dispose();
                    }
                    fragmented = new MemoryStream();
                    fragmented.Write(payload, 0, payload.Length);
                    fragmentedOpcode = opcode;
                }
            }
            catch (Exception exception)
            {
                if (open) logger.Debug("WebSocket read loop ended: " + exception.Message);
            }
            finally
            {
                if (fragmented != null) fragmented.Dispose();
                open = false;
            }
        }

        private void DispatchFrame(int opcode, byte[] payload)
        {
            if (opcode != 0x1)
            {
                logger.Debug("Ignoring binary OneBot WebSocket message.");
                return;
            }

            string text;
            try
            {
                text = new UTF8Encoding(false, true).GetString(payload);
            }
            catch (Exception exception)
            {
                logger.Warn("Ignoring invalid UTF-8 OneBot message: " + exception.Message);
                return;
            }

            try
            {
                textReceived(text);
            }
            catch (Exception exception)
            {
                logger.Warn("OneBot message handler failed: " + exception.Message);
            }
        }

        public void SendText(string text)
        {
            byte[] payload = Encoding.UTF8.GetBytes(text ?? "");
            SendFrame(0x1, payload);
        }

        private void SendFrame(int opcode, byte[] payload)
        {
            if (!open) throw new InvalidOperationException("WebSocket is closed.");
            if (payload == null) payload = new byte[0];

            lock (sendLock)
            {
                if (!open) throw new InvalidOperationException("WebSocket is closed.");
                stream.WriteByte((byte)(0x80 | (opcode & 0x0f)));
                if (payload.Length <= 125)
                {
                    stream.WriteByte((byte)payload.Length);
                }
                else if (payload.Length <= 65535)
                {
                    stream.WriteByte(126);
                    stream.WriteByte((byte)(payload.Length >> 8));
                    stream.WriteByte((byte)(payload.Length & 0xff));
                }
                else
                {
                    stream.WriteByte(127);
                    long length = payload.Length;
                    for (int shift = 56; shift >= 0; shift -= 8)
                    {
                        stream.WriteByte((byte)((length >> shift) & 0xff));
                    }
                }
                stream.Write(payload, 0, payload.Length);
                stream.Flush();
            }
        }

        private byte[] ReadExactly(int length)
        {
            if (length == 0) return new byte[0];
            byte[] buffer = new byte[length];
            int offset = 0;
            while (offset < length)
            {
                int count = stream.Read(buffer, offset, length - offset);
                if (count <= 0) return null;
                offset += count;
            }
            return buffer;
        }

        public void Close()
        {
            if (!open) return;
            try { SendFrame(0x8, new byte[0]); }
            catch { }
            open = false;
            try { stream.Close(); }
            catch { }
        }

        public void Dispose()
        {
            open = false;
            try { stream.Close(); }
            catch { }
            try { stream.Dispose(); }
            catch { }
        }
    }
}
