using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

internal static class BailianQuotaHost
{
    internal const int MaxRequestBytes = 4096;
    private const int MaxCliOutputChars = 262144;
    private const int CliTimeoutMs = 9000;
    private static readonly Encoding Utf8 = new UTF8Encoding(false, true);
    private static readonly JavaScriptSerializer Json = new JavaScriptSerializer
    {
        MaxJsonLength = MaxCliOutputChars,
        RecursionLimit = 32
    };
    private static readonly Dictionary<string, string> Units = new Dictionary<string, string>(StringComparer.Ordinal)
    {
        { "qwen-audio-3.1-tts-flash", "tokens" },
        { "qwen-audio-3.1-tts-plus", "characters" },
        { "qwen-audio-3.0-tts-flash", "characters" },
        { "qwen-audio-3.0-tts-plus", "characters" },
        { "cosyvoice-v3.5-flash", "characters" },
        { "cosyvoice-v3.5-plus", "characters" },
        { "cosyvoice-v3-flash", "characters" },
        { "cosyvoice-v3-plus", "characters" },
        { "cosyvoice-v2", "characters" }
    };

    internal sealed class HostError : Exception
    {
        internal readonly string Code;
        internal HostError(string code) { Code = code; }
    }

    private sealed class HostConfig
    {
        internal string Origin;
        internal string Executable;
        internal string Script;
        internal string Profile;
    }

    private static void Main(string[] args)
    {
        var input = Console.OpenStandardInput();
        var output = Console.OpenStandardOutput();
        try
        {
            var request = ReadRequest(input);
            HostConfig config = LoadConfig();
            if (args.Length == 0 || !String.Equals(args[0], config.Origin, StringComparison.Ordinal))
                throw new HostError("INVALID_REQUEST");
            WriteResponse(output, Query(request, command => RunCli(config, command)));
        }
        catch (HostError error)
        {
            WriteResponse(output, new { ok = false, code = error.Code });
        }
        catch (Exception)
        {
            // Never forward CLI stderr, authentication details, filesystem paths or exception messages.
            WriteResponse(output, new { ok = false, code = "QUOTA_UNAVAILABLE" });
        }
    }

    private static HostConfig LoadConfig()
    {
        var path = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "settings.json");
        if (!File.Exists(path) || new FileInfo(path).Length > MaxRequestBytes) throw new HostError("HOST_UNAVAILABLE");
        var settings = Json.DeserializeObject(File.ReadAllText(path, Utf8)) as Dictionary<string, object>;
        var extensionId = GetString(settings, "extensionId");
        var executable = GetString(settings, "executable");
        var script = GetString(settings, "script");
        var profile = GetString(settings, "profile");
        if (!Regex.IsMatch(extensionId, @"\A[a-p]{32}\z") ||
            !Regex.IsMatch(profile, @"\A[A-Za-z0-9][A-Za-z0-9_-]{0,63}\z"))
            throw new HostError("HOST_UNAVAILABLE");
        if (!IsLocalAbsolutePath(executable) || !File.Exists(executable)) throw new HostError("CLI_NOT_FOUND");
        if (script.Length == 0)
        {
            if (!String.Equals(Path.GetFileName(executable), "bl.exe", StringComparison.OrdinalIgnoreCase))
                throw new HostError("CLI_NOT_FOUND");
        }
        else if (!String.Equals(Path.GetFileName(executable), "node.exe", StringComparison.OrdinalIgnoreCase) ||
            !IsLocalAbsolutePath(script) ||
            !script.EndsWith(@"\node_modules\bailian-cli\dist\bailian.mjs", StringComparison.OrdinalIgnoreCase) ||
            !File.Exists(script))
        {
            throw new HostError("CLI_NOT_FOUND");
        }
        return new HostConfig
        {
            Origin = "chrome-extension://" + extensionId + "/",
            Executable = executable,
            Script = script,
            Profile = profile
        };
    }

    private static bool IsLocalAbsolutePath(string value)
    {
        return Regex.IsMatch(value, @"\A[A-Za-z]:\\") && value.IndexOf('"') < 0;
    }

    internal static Dictionary<string, object> ReadRequest(Stream input)
    {
        byte[] header = new byte[4];
        if (!ReadAll(input, header)) throw new HostError("INVALID_REQUEST");
        int length = BitConverter.ToInt32(header, 0);
        if (length < 2 || length > MaxRequestBytes) throw new HostError("INVALID_REQUEST");
        byte[] body = new byte[length];
        if (!ReadAll(input, body)) throw new HostError("INVALID_REQUEST");
        try
        {
            var request = Json.DeserializeObject(Utf8.GetString(body)) as Dictionary<string, object>;
            if (request != null) return request;
        }
        catch (ArgumentException) { }
        catch (InvalidOperationException) { }
        throw new HostError("INVALID_REQUEST");
    }

    private static bool ReadAll(Stream input, byte[] buffer)
    {
        int offset = 0;
        while (offset < buffer.Length)
        {
            int count = input.Read(buffer, offset, buffer.Length - offset);
            if (count == 0) return false;
            offset += count;
        }
        return true;
    }

    internal static void WriteResponse(Stream output, object response)
    {
        var payload = Utf8.GetBytes(Json.Serialize(response));
        var size = BitConverter.GetBytes(payload.Length);
        output.Write(size, 0, size.Length);
        output.Write(payload, 0, payload.Length);
        output.Flush();
    }

    private static string GetString(Dictionary<string, object> values, string key)
    {
        return (GetValue(values, key) as string) ?? "";
    }

    private static object GetValue(Dictionary<string, object> values, string key)
    {
        object value;
        return values != null && values.TryGetValue(key, out value) ? value : null;
    }

    private static object[] ParseRows(string response)
    {
        try
        {
            var rows = Json.DeserializeObject(response) as object[];
            if (rows != null) return rows;
        }
        catch (ArgumentException) { }
        catch (InvalidOperationException) { }
        throw new HostError("QUOTA_UNAVAILABLE");
    }

    internal static object Query(Dictionary<string, object> request, Func<string, string> run)
    {
        string model = GetString(request, "model");
        string workspace = GetString(request, "workspaceId");
        string unit;
        if (request == null || request.Count != 4 || GetString(request, "action") != "queryFreeQuota" ||
            !Units.TryGetValue(model, out unit) ||
            !Regex.IsMatch(workspace, @"\A[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\z") ||
            Regex.IsMatch(workspace, @"\A[0-9]+\z"))
            throw new HostError("INVALID_REQUEST");
        if (GetString(request, "regionId") != "cn-beijing") throw new HostError("UNSUPPORTED_REGION");

        var workspaces = ParseRows(run("workspace list"));
        bool found = false;
        foreach (var row in workspaces)
        {
            if (GetString(row as Dictionary<string, object>, "workspaceId") == workspace)
            {
                found = true;
                break;
            }
        }
        if (!found) throw new HostError("WORKSPACE_MISMATCH");

        var rows = ParseRows(run("usage free --all --model " + model + " --workspace-id " + workspace));
        object quota = null;
        bool matched = false;
        foreach (var row in rows)
        {
            var fields = row as Dictionary<string, object>;
            string actualModel = GetString(fields, "model");
            if (actualModel.Length == 0) throw new HostError("QUOTA_UNAVAILABLE");
            if (actualModel != model) continue;
            if (matched) throw new HostError("QUOTA_UNAVAILABLE");
            matched = true;
            quota = ParseQuota(fields, unit);
        }
        long checkedAt = (long)(DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds;
        return new { ok = true, quota = quota, checkedAt = checkedAt };
    }

    private static object ParseQuota(Dictionary<string, object> fields, string unit)
    {
        // bl 2.0.1 emits both keys with null values when the backend has no quantities.
        if (!fields.ContainsKey("remaining") || !fields.ContainsKey("total") || !fields.ContainsKey("expires"))
            throw new HostError("QUOTA_UNAVAILABLE");
        object rawRemaining = fields["remaining"];
        object rawTotal = fields["total"];
        if (rawRemaining == null && rawTotal == null) return null;
        long remaining = ParseAmount(rawRemaining);
        long total = ParseAmount(rawTotal);
        if (remaining > total) throw new HostError("QUOTA_UNAVAILABLE");
        string expiresAt = fields["expires"] as string;
        DateTime date;
        if (fields["expires"] != null && (expiresAt == null ||
            !DateTime.TryParseExact(expiresAt, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out date)))
            throw new HostError("QUOTA_UNAVAILABLE");
        var autoStop = GetValue(fields, "autoStop") as bool?;
        object remainingPercent;
        // CLI 2.15 suppresses the percentage when an otherwise quantified allowance has expired.
        if (expiresAt != null && total > 0 && fields.TryGetValue("remainingPercent", out remainingPercent) && remainingPercent == null)
            return new { remaining = remaining, total = total, unit = unit, expiresAt = expiresAt, autoStop = autoStop, expired = true };
        return new { remaining = remaining, total = total, unit = unit, expiresAt = expiresAt, autoStop = autoStop };
    }

    private static long ParseAmount(object value)
    {
        if (!(value is int || value is long || value is double || value is decimal))
            throw new HostError("QUOTA_UNAVAILABLE");
        double amount = Convert.ToDouble(value, CultureInfo.InvariantCulture);
        if (Double.IsNaN(amount) || amount < 0 || amount > 9007199254740991 || amount != Math.Truncate(amount))
            throw new HostError("QUOTA_UNAVAILABLE");
        return (long)amount;
    }

    private static string RunCli(HostConfig config, string command)
    {
        var start = new ProcessStartInfo
        {
            FileName = config.Executable,
            Arguments = (config.Script.Length == 0 ? "" : "\"" + config.Script + "\" ") +
                command + " --config " + config.Profile + " --console-region cn-beijing --console-site domestic --output json",
            WorkingDirectory = AppDomain.CurrentDomain.BaseDirectory,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = Utf8,
            StandardErrorEncoding = Utf8
        };
        // Resolve identity from the installed CLI's selected profile and standard home config.
        // Avoid accidental environment overrides from a browser launched through another workspace or gateway.
        var remove = new List<string>();
        foreach (DictionaryEntry entry in start.EnvironmentVariables)
        {
            string name = (string)entry.Key;
            if (name.StartsWith("BAILIAN_", StringComparison.OrdinalIgnoreCase) ||
                name.StartsWith("DASHSCOPE_", StringComparison.OrdinalIgnoreCase) ||
                name.Equals("NODE_OPTIONS", StringComparison.OrdinalIgnoreCase) ||
                name.Equals("NODE_PATH", StringComparison.OrdinalIgnoreCase))
                remove.Add(name);
        }
        foreach (var name in remove) start.EnvironmentVariables.Remove(name);
        start.EnvironmentVariables["NO_COLOR"] = "1";
        start.EnvironmentVariables["CI"] = "1";
        start.EnvironmentVariables["TZ"] = "Asia/Shanghai";
        try
        {
            using (var process = Process.Start(start))
            {
                process.StandardInput.Close();
                var stdout = ReadLimitedAsync(process.StandardOutput, MaxCliOutputChars);
                var stderr = ReadLimitedAsync(process.StandardError, 0);
                if (!process.WaitForExit(CliTimeoutMs))
                {
                    try { process.Kill(); } catch (InvalidOperationException) { }
                    throw new HostError("QUOTA_UNAVAILABLE");
                }
                if (!Task.WaitAll(new Task[] { stdout, stderr }, 1000))
                    throw new HostError("QUOTA_UNAVAILABLE");
                if (process.ExitCode == 3) throw new HostError("CONSOLE_LOGIN_REQUIRED");
                if (process.ExitCode != 0 || stdout.Result == null) throw new HostError("QUOTA_UNAVAILABLE");
                return stdout.Result;
            }
        }
        catch (System.ComponentModel.Win32Exception) { throw new HostError("CLI_NOT_FOUND"); }
    }

    private static async Task<string> ReadLimitedAsync(StreamReader reader, int cap)
    {
        var result = new StringBuilder();
        var buffer = new char[4096];
        bool overflow = false;
        int count;
        while ((count = await reader.ReadAsync(buffer, 0, buffer.Length).ConfigureAwait(false)) != 0)
        {
            overflow |= result.Length + count > cap;
            if (!overflow) result.Append(buffer, 0, count);
        }
        return overflow ? null : result.ToString();
    }
}
