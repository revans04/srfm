// FamilyBudgetApi/Converters/FirestoreTimestampJsonConverter.cs
using System.Globalization;
using System.Text.Json;
using System.Text.Json.Serialization;
using Google.Cloud.Firestore;

namespace FamilyBudgetApi.Converters
{
    /// <summary>
    /// JSON shape for Google.Cloud.Firestore.Timestamp on the REST API.
    ///
    /// Timestamp has no public properties, so System.Text.Json's default
    /// serialization writes it as an empty object ("{}"). The client could not
    /// read that and fell back to "now", so every account without imported
    /// transactions showed today's date as "Last updated".
    ///
    /// Write: ISO 8601 UTC string with millisecond precision
    ///   ("2026-10-30T15:04:05.123Z"). Kept to 3 fractional digits because
    ///   WebKit (the iOS Capacitor app) does not reliably parse more.
    /// Read: accepts an ISO string or a { seconds, nanoseconds } object (the
    ///   shape the Firebase JS SDK sends). Anything else yields default(Timestamp)
    ///   rather than failing the request; the server sets its own timestamps on
    ///   every write path, so incoming values are informational only.
    /// </summary>
    public sealed class FirestoreTimestampJsonConverter : JsonConverter<Timestamp>
    {
        public override Timestamp Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options)
        {
            switch (reader.TokenType)
            {
                case JsonTokenType.String:
                    return DateTimeOffset.TryParse(
                            reader.GetString(),
                            CultureInfo.InvariantCulture,
                            DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal,
                            out var parsed)
                        ? Timestamp.FromDateTimeOffset(parsed)
                        : default;

                case JsonTokenType.StartObject:
                    using (var doc = JsonDocument.ParseValue(ref reader))
                    {
                        var root = doc.RootElement;
                        var seconds = ReadLong(root, "seconds", "_seconds");
                        var nanos = ReadLong(root, "nanoseconds", "_nanoseconds", "nanosecond");
                        if (seconds is null) return default;
                        try
                        {
                            var dto = DateTimeOffset.FromUnixTimeSeconds(seconds.Value).AddTicks((nanos ?? 0) / 100);
                            return Timestamp.FromDateTimeOffset(dto);
                        }
                        catch (ArgumentOutOfRangeException)
                        {
                            return default;
                        }
                    }

                default:
                    reader.Skip();
                    return default;
            }
        }

        public override void Write(Utf8JsonWriter writer, Timestamp value, JsonSerializerOptions options)
        {
            writer.WriteStringValue(
                value.ToDateTime().ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture));
        }

        private static long? ReadLong(JsonElement obj, params string[] names)
        {
            foreach (var name in names)
            {
                if (obj.TryGetProperty(name, out var el) && el.ValueKind == JsonValueKind.Number && el.TryGetInt64(out var v))
                    return v;
            }
            return null;
        }
    }
}
