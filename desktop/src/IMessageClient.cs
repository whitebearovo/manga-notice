using System.Collections.Generic;

namespace MangaNotice
{
    public interface IMessageClient
    {
        string ChannelName { get; }

        Dictionary<string, object> SendGroupMessage(
            string groupId,
            List<Dictionary<string, object>> message,
            string selfId,
            string replyTo);

        Dictionary<string, object> SendPrivateMessage(
            string userId,
            List<Dictionary<string, object>> message,
            string selfId,
            string replyTo);
    }
}
