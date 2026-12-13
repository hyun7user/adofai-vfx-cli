// VfxBridge — connects the vfx CLI / MCP server to the game's level editor and the PACL2 timeline.
//   HTTP on 127.0.0.1 only. Port and a random token are written to <mod folder>/bridge.json while the mod runs.
//   Every request needs the header  X-Vfx-Token: <token>  (header only since 0.2.0: a ?token= in the URL is not accepted,
//   so the token never lands in a URL, a log or a history). Arguments go in the query string.
//   POST /api/<command>  — status | timing | events_info | open | reload | seek | capture | strip | playstrip  (see README.md)
//   Answers are JSON; images come back as base64 PNG.
//   test_* commands (TestHooks.cs) act out a person for the automated test; they answer only while test-mode.on exists.
// Requests are queued and run one at a time on Unity's main thread (status and timing answer at once, even while
// another command is busy). Every command has a time limit; a command that runs over it is stopped and its UI changes
// are undone. PNG encoding runs on a worker thread so the game does not stall.
// Time: "game" seconds = the game's song clock = scrFloor.entryTime = the PACL2 timeline clock (PACL2 copies entryTime).
// PACL2 is reached only by class / member names via reflection; nothing of PACL2 is copied or referenced at build time.
// The mod never writes level files, game files or PACL2 files.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Text;
using System.Threading;
using UnityEngine;
using UnityEngine.Experimental.Rendering;
using UnityModManagerNet;

namespace VfxBridge
{
    public static class Main
    {
        internal static UnityModManager.ModEntry mod;
        internal static Runner runner;
        public const string Version = "0.2.0";

        public static bool Load(UnityModManager.ModEntry modEntry)
        {
            mod = modEntry;
            // 7th Beat Games modding guidelines: leave a "this game is modded" mark in the player log
            Debug.Log("This game is modded: VfxBridge " + Version + " (unofficial, not affiliated with 7th Beat Games)");
            Application.runInBackground = true;
            modEntry.OnToggle = (m, on) =>
            {
                try
                {
                    if (on && runner == null)
                    {
                        var go = new GameObject("VfxBridge");
                        UnityEngine.Object.DontDestroyOnLoad(go);
                        runner = go.AddComponent<Runner>();
                    }
                    else if (!on && runner != null) { UnityEngine.Object.Destroy(runner.gameObject); runner = null; }
                }
                catch (Exception e) { m.Logger.Error("VfxBridge toggle failed: " + e); return false; }
                return true;
            };
            modEntry.OnGUI = (m) => GUILayout.Label(runner != null ? runner.GuiText : "off");
            return true;
        }
    }

    // ------------------------------------------------------------------ small JSON writer
    public class J
    {
        static readonly CultureInfo IC = CultureInfo.InvariantCulture;
        readonly StringBuilder sb = new StringBuilder();
        bool first = true;
        public J() { sb.Append('{'); }
        J Key(string k) { if (!first) sb.Append(','); first = false; Str(sb, k); sb.Append(':'); return this; }
        public static void Str(StringBuilder b, string s)
        {
            if (s == null) { b.Append("null"); return; }
            b.Append('"');
            foreach (var c in s)
            {
                if (c == '"' || c == '\\') b.Append('\\').Append(c);
                else if (c == '\n') b.Append("\\n");
                else if (c == '\r') b.Append("\\r");
                else if (c == '\t') b.Append("\\t");
                else if (c < 0x20) b.Append("\\u").Append(((int)c).ToString("x4"));
                else b.Append(c);
            }
            b.Append('"');
        }
        public static string Num(double v) => double.IsNaN(v) || double.IsInfinity(v) ? "null" : v.ToString("0.######", IC);
        public J S(string k, string v) { Key(k); Str(sb, v); return this; }
        public J N(string k, double v) { Key(k); sb.Append(Num(v)); return this; }
        public J B(string k, bool v) { Key(k); sb.Append(v ? "true" : "false"); return this; }
        public J Raw(string k, string json) { Key(k); sb.Append(json ?? "null"); return this; }
        public static string Arr(IEnumerable<string> items) => "[" + string.Join(",", items) + "]";
        public static string Nums(IEnumerable<double> v) => "[" + string.Join(",", v.Select(Num)) + "]";
        public override string ToString() => sb.ToString() + "}";
    }

    public class BridgeError : Exception
    {
        public readonly string Code; public readonly int Http;
        public BridgeError(string code, string msg, int http = 400) : base(msg) { Code = code; Http = http; }
    }

    // ------------------------------------------------------------------ PACL2 access (reflection, names only)
    public static class Pacl2
    {
        const BindingFlags ALL = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance | BindingFlags.Static;
        static Type tInit;
        static string version;

        public static Type FindType(string full)
        {
            foreach (var asm in AppDomain.CurrentDomain.GetAssemblies())
            {
                string n; try { n = asm.GetName().Name; } catch { continue; }
                if (!n.StartsWith("PACL2")) continue;
                var t = asm.GetType(full, false);
                if (t != null) return t;
            }
            return null;
        }
        static BridgeError Changed(string what) => new BridgeError("pacl2_changed", "PACL2 내부 이름을 찾지 못함: " + what + " (PACL2 " + Version + "이 연결 모드가 아는 2.5.501과 다를 수 있음)", 503);
        public static object Get(object o, string name)
        {
            if (o == null || (o is UnityEngine.Object uo && uo == null)) throw new BridgeError("pacl2_not_ready", "PACL2 객체가 아직 없음 (" + name + ")", 409);
            var t = o as Type ?? o.GetType();
            object inst = o is Type ? null : o;
            var p = t.GetProperty(name, ALL); if (p != null) return p.GetValue(inst);
            var f = t.GetField(name, ALL); if (f != null) return f.GetValue(inst);
            throw Changed(t.Name + "." + name);
        }
        public static double Num(object v, string what)
        {
            try { return Convert.ToDouble(v, CultureInfo.InvariantCulture); } catch { throw Changed(what + " (숫자가 아님)"); }
        }
        public static bool Bool(object v, string what) { if (v is bool b) return b; throw Changed(what + " (bool이 아님)"); }
        public static bool Has(object o, string name) { var t = o.GetType(); return t.GetProperty(name, ALL) != null || t.GetField(name, ALL) != null; }
        public static void Set(object o, string name, object v)
        {
            var t = o.GetType();
            var p = t.GetProperty(name, ALL); if (p != null) { p.SetValue(o, v); return; }
            var f = t.GetField(name, ALL); if (f != null) { f.SetValue(o, v); return; }
            throw Changed(t.Name + "." + name);
        }
        public static object Call(object o, string name, params object[] args)
        {
            var t = o as Type ?? o.GetType();
            object inst = o is Type ? null : o;
            var m = t.GetMethods(ALL).FirstOrDefault(x => x.Name == name && x.GetParameters().Length == args.Length);
            if (m == null) throw Changed(t.Name + "." + name + "()");
            try { return m.Invoke(inst, args); }
            catch (TargetInvocationException e) { throw new BridgeError("pacl2_error", "PACL2 " + name + " 실패: " + (e.InnerException ?? e).Message, 500); }
        }

        public static string Version
        {
            get
            {
                if (version != null) return version;
                try
                {
                    var info = Path.Combine(Path.GetDirectoryName(Main.mod.Path.TrimEnd('\\', '/')), "PACL2", "Info.json");
                    var m = System.Text.RegularExpressions.Regex.Match(File.ReadAllText(info), "\"Version\"\\s*:\\s*\"([^\"]+)\"");
                    version = m.Success ? m.Groups[1].Value : "?";
                }
                catch { version = "(설치 안 됨)"; }
                return version;
            }
        }

        public static bool ModActive()
        {
            var m = UnityModManager.FindMod("PACL2");
            return m != null && m.Active;
        }

        static bool Alive(object o) => o != null && !(o is UnityEngine.Object uo && uo == null);

        /// throws BridgeError when PACL2 is not usable right now
        public static object Container()
        {
            if (!ModActive()) throw new BridgeError("pacl2_off", "PACL2가 꺼져 있거나 설치되어 있지 않음 (UMM 창에서 PACL2를 켜고 게임을 다시 시작)", 503);
            if (tInit == null) tInit = FindType("PACL2.UI.PACL2Initializer");
            if (tInit == null) throw Changed("PACL2.UI.PACL2Initializer");
            var c = Get(Get(tInit, "Instance"), "UIContainerInstance");
            if (!Alive(c)) throw new BridgeError("pacl2_not_ready", "PACL2 편집기 UI가 아직 없음 (편집기를 연 뒤 다시 시도)", 409);
            return c;
        }
        public static object TL() { var t = Get(Container(), "timelineContainer"); if (!Alive(t)) throw new BridgeError("pacl2_not_ready", "PACL2 타임라인이 아직 없음", 409); return t; }
        public static object Handler() { var h = Get(TL(), "handler"); if (!Alive(h)) throw new BridgeError("pacl2_not_ready", "PACL2 타임라인이 아직 없음", 409); return h; }
        public static object Preview() => Get(Container(), "PreviewManager");
        public static bool TimelineOn() => Bool(Get(TL(), "Enabled"), "Enabled");
        public static double CenterSec() => Num(Get(Handler(), "CenterBarTimeSec"), "CenterBarTimeSec");
        public static int CenterFloor() => (int)Num(Get(Handler(), "CenterBarFloor"), "CenterBarFloor");
        public static bool CamLock() => Bool(Get(Preview(), "CameraLockZoomEnabled"), "CameraLockZoomEnabled");

        public static void Move(double gameSec)
        {
            var h = Handler();
            double x = Num(Call(h.GetType(), "GetTLPositionByTimeSec", gameSec), "GetTLPositionByTimeSec");
            double y = Num(Get(h, "_tlPy"), "_tlPy");
            Call(h, "Move", x, y);
        }

        static readonly string[] Flags = { "ApplyEventsToFloorsRequiredControlFlag", "InitializeLevelRequiredControlFlag", "AnalyzeRequiredControlFlag", "ClearCacheRequiredControlFlag", "RefreshRequiredControlFlag" };
        /// null when PACL2 has applied everything it was asked to (no pending re-analysis / refresh), else the pending flag names
        public static string Pending()
        {
            var pm = Preview(); var tl = TL();
            var pend = Flags.Where(f => Bool(Get(pm, f), f)).ToList();
            if (Has(tl, "Playing") && Bool(Get(tl, "Playing"), "Playing")) pend.Add("Playing");
            return pend.Count == 0 ? null : string.Join(",", pend);
        }
        /// the time PACL2 last drew (private field of the timeline container); NaN if PACL2 changed that field
        public static double DrawnSec() { var tl = TL(); return Has(tl, "_oldX") ? Num(Get(tl, "_oldX"), "_oldX") : double.NaN; }

        /// timeline on + camera zoom lock on; returns what was changed
        public static string Ensure()
        {
            var parts = new List<string>();
            var tl = TL();
            if (!Bool(Get(tl, "Enabled"), "Enabled")) { Call(tl, "ToggleTimeline"); parts.Add("timeline on"); }
            var pm = Preview();
            if (!Bool(Get(pm, "CameraLockZoomEnabled"), "CameraLockZoomEnabled")) { Set(pm, "CameraLockZoomEnabled", true); parts.Add("camera zoom lock on"); }
            return string.Join(", ", parts);
        }

        static object listenedHandler;
        static Action listener;
        /// register a "timeline moved" listener on the current handler (again when PACL2 rebuilt it)
        public static void Listen(Action onMove)
        {
            var h = Handler();
            listener = onMove;
            if (ReferenceEquals(h, listenedHandler)) return;
            var dt = h.GetType().GetNestedType("TimelineUIHandlerListener", ALL);
            if (dt == null) throw Changed("PACL2UITimelineHandler.TimelineUIHandlerListener");
            var d = Delegate.CreateDelegate(dt, typeof(Pacl2).GetMethod(nameof(OnMove), BindingFlags.NonPublic | BindingFlags.Static));
            Call(h, "AddTimelineImmediateMoveListener", d);
            listenedHandler = h;
        }
        static void OnMove(object handler) { try { listener?.Invoke(); } catch { } }
    }

    // ------------------------------------------------------------------ HTTP (background threads)
    public class Job
    {
        public string Cmd; public Dictionary<string, string> Q;
        public DateTime Deadline;                 // UTC; the main thread gives up on the command at this time
        public volatile bool Abandoned;           // the HTTP side stopped waiting
        public readonly ManualResetEventSlim Done = new ManualResetEventSlim(false);
        public int Http = 200; public string Json;
        public void Fail(string code, string msg, int http) { if (Done.IsSet) return; Http = http; Json = new J().B("ok", false).S("code", code).S("error", msg).ToString(); Done.Set(); }
    }

    public class HttpServer
    {
        TcpListener listener; Thread thread; volatile bool stop;
        public int Port; public string Token;
        int active;
        const int MaxConnections = 16;
        readonly Func<Job, double> submit;   // returns seconds the command may take
        public HttpServer(Func<Job, double> submit) { this.submit = submit; }

        public void Start()
        {
            Token = Guid.NewGuid().ToString("N");
            for (int p = 47800; p < 47810 && listener == null; p++)
            {
                try { var l = new TcpListener(IPAddress.Loopback, p); l.Start(); listener = l; Port = p; } catch { }
            }
            if (listener == null) { listener = new TcpListener(IPAddress.Loopback, 0); listener.Start(); Port = ((IPEndPoint)listener.LocalEndpoint).Port; }
            thread = new Thread(Loop) { IsBackground = true, Name = "VfxBridge HTTP" };
            thread.Start();
        }
        public void Stop() { stop = true; try { listener.Stop(); } catch { } }

        void Loop()
        {
            while (!stop)
            {
                TcpClient c;
                try { c = listener.AcceptTcpClient(); } catch { if (stop) return; Thread.Sleep(50); continue; }
                if (Interlocked.Increment(ref active) > MaxConnections)
                {
                    Interlocked.Decrement(ref active);
                    try { using (c) Write(c.GetStream(), 503, new J().B("ok", false).S("code", "busy").S("error", "동시 요청이 너무 많음").ToString()); } catch { }
                    continue;
                }
                var t = new Thread(() => { try { Serve(c); } finally { Interlocked.Decrement(ref active); } }) { IsBackground = true, Name = "VfxBridge request" };
                t.Start();
            }
        }

        void Serve(TcpClient c)
        {
            try
            {
                using (c)
                {
                    c.ReceiveTimeout = 10000; c.SendTimeout = 30000;
                    var s = c.GetStream();
                    var head = ReadHead(s);
                    if (head == null) return;
                    var lines = head.Split(new[] { "\r\n" }, StringSplitOptions.None);
                    var req = lines[0].Split(' ');
                    if (req.Length < 2) return;
                    var headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                    foreach (var l in lines.Skip(1)) { int i = l.IndexOf(':'); if (i > 0) headers[l.Substring(0, i).Trim()] = l.Substring(i + 1).Trim(); }
                    // drain a body if any (arguments are in the query string)
                    if (headers.TryGetValue("Content-Length", out var cl) && int.TryParse(cl, out var n) && n > 0 && n < 1 << 20) { var buf = new byte[n]; int got = 0; while (got < n) { int r = s.Read(buf, got, n - got); if (r <= 0) break; got += r; } }
                    var target = req[1];
                    int qi = target.IndexOf('?');
                    var pathPart = qi >= 0 ? target.Substring(0, qi) : target;
                    var q = ParseQuery(qi >= 0 ? target.Substring(qi + 1) : "");
                    string tok; headers.TryGetValue("X-Vfx-Token", out tok);
                    if (tok != Token) { Write(s, 401, new J().B("ok", false).S("code", "bad_token").S("error", "토큰이 맞지 않음 (bridge.json의 token)").ToString()); return; }
                    if (!pathPart.StartsWith("/api/")) { Write(s, 404, new J().B("ok", false).S("code", "not_found").S("error", "경로는 /api/<명령>").ToString()); return; }
                    var job = new Job { Cmd = pathPart.Substring(5).Trim('/'), Q = q };
                    double limit = submit(job);
                    // wait a little longer than the main thread's own limit so its own timeout answer gets through;
                    // if the caller hangs up meanwhile, give the command up so it does not hold the queue
                    var until = DateTime.UtcNow.AddSeconds(limit + 5);
                    while (!job.Done.Wait(250))
                    {
                        if (Gone(c)) { job.Abandoned = true; return; }
                        if (DateTime.UtcNow > until)
                        {
                            job.Abandoned = true;
                            Write(s, 504, new J().B("ok", false).S("code", "timeout").S("error", "게임이 " + (int)limit + "초 안에 답하지 않음 (게임이 멈췄거나 로딩 중일 수 있음)").ToString());
                            return;
                        }
                    }
                    Write(s, job.Http, job.Json);
                }
            }
            catch { }
        }

        /// the client closed its side (readable with nothing to read = end of stream)
        static bool Gone(TcpClient c)
        {
            try { var so = c.Client; return so.Poll(0, SelectMode.SelectRead) && so.Available == 0; } catch { return true; }
        }

        static string ReadHead(NetworkStream s)
        {
            var ms = new MemoryStream(); int b, state = 0;
            while ((b = s.ReadByte()) >= 0)
            {
                ms.WriteByte((byte)b);
                state = (b == '\r' && (state == 0 || state == 2)) ? state + 1 : (b == '\n' && (state == 1 || state == 3)) ? state + 1 : 0;
                if (state == 4) return Encoding.UTF8.GetString(ms.ToArray());
                if (ms.Length > 65536) return null;
            }
            return null;
        }

        static Dictionary<string, string> ParseQuery(string qs)
        {
            var d = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            foreach (var part in qs.Split('&'))
            {
                if (part.Length == 0) continue;
                int i = part.IndexOf('=');
                var k = Uri.UnescapeDataString((i >= 0 ? part.Substring(0, i) : part).Replace('+', ' '));
                var v = i >= 0 ? Uri.UnescapeDataString(part.Substring(i + 1).Replace('+', ' ')) : "1";
                d[k] = v;
            }
            return d;
        }

        static void Write(NetworkStream s, int code, string json)
        {
            var body = Encoding.UTF8.GetBytes(json ?? "{}");
            var head = "HTTP/1.1 " + code + " " + (code == 200 ? "OK" : "Error") + "\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: " + body.Length + "\r\nConnection: close\r\n\r\n";
            var hb = Encoding.ASCII.GetBytes(head);
            s.Write(hb, 0, hb.Length); s.Write(body, 0, body.Length); s.Flush();
        }
    }

    // ------------------------------------------------------------------ main-thread runner
    public partial class Runner : MonoBehaviour
    {
        static readonly CultureInfo IC = CultureInfo.InvariantCulture;
        const BindingFlags ALL = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance | BindingFlags.Static;
        const int MaxQueue = 32;
        HttpServer http;
        readonly Queue<Job> queue = new Queue<Job>();
        readonly Queue<Job> quick = new Queue<Job>();
        readonly object qlock = new object();
        Job current; string currentCmd;
        Stack<IEnumerator> running;  // the command's iterator stack (disposed on shutdown so its finally blocks run)
        static volatile float levelPitch = 1f;   // pitch of the open level (playback runs at this speed); read by Limit
        public string GuiText = "";
        // user timeline position: set when the timeline moves and we did not move it
        double userSec = double.NaN; DateTime userAt; int userMoves; bool ourMove; double lastSeen = double.NaN;
        bool lastTimelineOn = true; // PACL2 timeline state last frame
        float quietUntil;            // ignore timeline changes until then (our own commands, PACL2's reset to 0 after a load)
        scnEditor lastEditor; string lastPath; float ensureAt = -1; string lastEnsure = "";
        int loadId;                  // +1 whenever the open level (or its content) is loaded again
        string BridgeFile => Path.Combine(Main.mod.Path, "bridge.json");

        void Start()
        {
            try
            {
                http = new HttpServer(Submit);
                http.Start();
                WriteAtomic(BridgeFile, new J().N("port", http.Port).S("token", http.Token).N("pid", System.Diagnostics.Process.GetCurrentProcess().Id).S("version", Main.Version).S("started", DateTime.UtcNow.ToString("o", IC)).ToString());
                GuiText = "VfxBridge " + Main.Version + " listening on 127.0.0.1:" + http.Port + " (bridge.json)";
            }
            catch (Exception e) { GuiText = "VfxBridge failed to start: " + e.Message; }
            Main.mod.Logger.Log(GuiText);
            Application.quitting += Cleanup;
        }
        static void WriteAtomic(string file, string text)
        {
            var tmp = file + ".tmp";
            File.WriteAllText(tmp, text);
            if (File.Exists(file)) File.Replace(tmp, file, null); else File.Move(tmp, file);
        }
        void OnDestroy() { Cleanup(); }
        string CancelRender()
        {
            bool was = renderActive; if (was) renderCancel = true;
            return new J().B("ok", true).B("cancelling", was).S("note", was ? "현재 프레임을 마치고 멈춥니다" : "렌더 중이 아님").ToString();
        }
        void Cleanup()
        {
            try { http?.Stop(); } catch { }
            try { if (File.Exists(BridgeFile)) File.Delete(BridgeFile); } catch { }
            lock (qlock)
            {
                foreach (var j in quick.Concat(queue)) j.Fail("game_quitting", "게임 또는 연결 모드가 꺼지는 중", 503);
                quick.Clear(); queue.Clear();
            }
            if (running != null) { DisposeAll(running); running = null; }
            current?.Fail("game_quitting", "게임 또는 연결 모드가 꺼지는 중", 503);
        }

        /// time limit (s) for each command; the main thread stops a command that runs over it
        static double Limit(Job j)
        {
            int n = 1; string v;
            foreach (var k in new[] { "editor", "game", "tile" }) if (j.Q.TryGetValue(k, out v)) n = Math.Max(1, v.Split(',').Length);
            switch (j.Cmd)
            {
                case "status": case "timing": case "events_info": return 10;
                case "test_scene": return 60;
                case "test_audioclock": return 45;
                case "render_cancel": return 10;
                case "render": return Math.Min(6 * 3600, 240 + RenderFrameCount(j.Q, levelPitch) * 0.5);   // >= 2 frames/s
                case "open": return 150;
                case "reload": return 100;
                case "seek": return 30;
                case "capture": return 60;                 // HallOfMirrors pre-roll can take a few seconds
                case "strip": return 30 + 8 * n;
                case "playstrip":
                    double last = 0;
                    foreach (var k in new[] { "game", "editor" }) if (j.Q.TryGetValue(k, out v)) foreach (var s in v.Split(',')) if (double.TryParse(s, NumberStyles.Float, IC, out var x)) last = Math.Max(last, x + 5);
                    if (j.Q.ContainsKey("tile")) last = 1800;
                    return Math.Min(1800, last / Math.Max(0.1f, levelPitch) + 90);
                default: return 10;
            }
        }

        double Submit(Job j)
        {
            double limit = Limit(j);
            j.Deadline = DateTime.UtcNow.AddSeconds(limit);
            lock (qlock)
            {
                if (j.Cmd == "status" || j.Cmd == "timing" || j.Cmd == "render_cancel" || j.Cmd == "events_info") quick.Enqueue(j);
                else if (renderActive || (current != null && current.Cmd == "render"))
                    j.Fail("rendering", "영상 렌더 중이라 받지 않음 (" + renderFrame + "/" + renderFrames + "프레임). 끝날 때까지 기다리거나 render_cancel로 멈추세요", 409);
                else if (queue.Count >= MaxQueue) j.Fail("busy", "대기 중인 명령이 너무 많음 (" + MaxQueue + "개)", 503);
                else queue.Enqueue(j);
            }
            return limit;
        }

        void Update()
        {
            Application.runInBackground = true;
            Job j;
            while (true)
            {
                lock (qlock) { j = quick.Count > 0 ? quick.Dequeue() : null; }
                if (j == null) break;
                var jj = j;
                Finish(jj, () => jj.Cmd == "timing" ? Timing() : jj.Cmd == "render_cancel" ? CancelRender() : jj.Cmd == "events_info" ? EventsInfo() : Status());
            }
            if (current == null)
            {
                lock (qlock) { j = queue.Count > 0 ? queue.Dequeue() : null; }
                if (j != null)
                {
                    if (j.Abandoned || DateTime.UtcNow > j.Deadline) j.Fail("timeout", "앞의 명령을 기다리다 시간 제한을 넘김", 504);
                    else StartCoroutine(Exec(j));
                }
            }
            try { WatchEditor(); } catch { }
        }

        // auto: when an editor level is (re)opened, turn on the PACL2 timeline and the camera zoom lock; watch user moves
        void WatchEditor()
        {
            var ed = scnEditor.instance;
            if (ed == null) { lastEditor = null; return; }
            var p = ADOBase.levelPath;
            if (ed != lastEditor || p != lastPath) { try { levelPitch = Math.Max(0.1f, scnGame.instance.levelData.pitch / 100f); } catch { } lastEditor = ed; lastPath = p; ensureAt = Time.realtimeSinceStartup + 1.5f; userSec = double.NaN; quietUntil = Time.realtimeSinceStartup + 3f; loadId++; }
            if (ed.isLoading) quietUntil = Time.realtimeSinceStartup + 2f;
            if (ensureAt > 0 && Time.realtimeSinceStartup > ensureAt && !ed.isLoading && current == null)
            {
                ensureAt = -1;
                if (!string.IsNullOrEmpty(p) && ed.floors != null && ed.floors.Count > 1)
                    try { lastEnsure = Pacl2.Ensure(); Pacl2.Listen(OnUserMove); } catch (Exception e) { lastEnsure = "실패: " + e.Message; }
            }
            if (current == null && !ed.playMode)
            {
                try
                {
                    // turning the timeline off / on resets its position: that is not a move to a chosen time
                    bool on = Pacl2.TimelineOn();
                    if (on != lastTimelineOn) { lastTimelineOn = on; quietUntil = Math.Max(quietUntil, Time.realtimeSinceStartup + 1f); }
                    double c = Pacl2.CenterSec();
                    if (on && !double.IsNaN(lastSeen) && Math.Abs(c - lastSeen) > 1e-6 && !ourMove && Time.realtimeSinceStartup > quietUntil)
                    {
                        // one drag / scroll / click is many frames of change: count it once (a pause of 0.5 s separates moves)
                        if ((DateTime.UtcNow - userAt).TotalSeconds > 0.5) userMoves++;
                        userSec = c; userAt = DateTime.UtcNow;
                    }
                    lastSeen = c;
                }
                catch { }
            }
        }
        // PACL2's "immediate move" listener fires only for Move() calls made by code (a mouse drag, scroll or a click on a tile
        // changes the timeline position without it), so moves are detected per frame in WatchEditor instead. The listener
        // stays registered only as a check that PACL2's handler type is still the one this mod knows (Listen throws
        // pacl2_changed otherwise).
        void OnUserMove() { }

        void Finish(Job j, Func<string> f)
        {
            try { j.Json = f(); j.Http = 200; }
            catch (BridgeError e) { j.Http = e.Http; j.Json = Err(e.Code, e.Message); }
            catch (Exception e) { j.Http = 500; j.Json = Err("error", (e.InnerException ?? e).ToString()); }
            j.Done.Set();
        }
        static string Err(string code, string msg) => new J().B("ok", false).S("code", code).S("error", msg).ToString();

        /// Runs a command's coroutine (and the coroutines it yields) itself, so it can stop the whole stack when the time
        /// limit passes or the caller went away. Stopping disposes the iterators, which runs their finally blocks.
        IEnumerator Exec(Job j)
        {
            current = j; currentCmd = j.Cmd;
            string result = null;
            var stack = running = new Stack<IEnumerator>();
            try { stack.Push(Dispatch(j, r => result = r)); }
            catch (BridgeError e) { j.Http = e.Http; j.Json = Err(e.Code, e.Message); }
            catch (Exception e) { j.Http = 500; j.Json = Err("error", e.ToString()); }
            while (stack.Count > 0)
            {
                if (j.Abandoned || DateTime.UtcNow > j.Deadline)
                {
                    DisposeAll(stack);
                    j.Http = 504; j.Json = Err("timeout", "명령 '" + j.Cmd + "'이 시간 제한(" + (int)Limit(j) + "초)을 넘어 멈춤");
                    result = null;
                    break;
                }
                object cur = null; bool step;
                try { step = stack.Peek().MoveNext(); if (step) cur = stack.Peek().Current; }
                catch (BridgeError e) { DisposeAll(stack); j.Http = e.Http; j.Json = Err(e.Code, e.Message); result = null; break; }
                catch (Exception e) { DisposeAll(stack); j.Http = 500; j.Json = Err("error", (e.InnerException ?? e).ToString()); result = null; break; }
                if (!step) { stack.Pop(); continue; }
                if (cur is IEnumerator sub) { stack.Push(sub); continue; }
                yield return cur;
            }
            if (result != null) { j.Http = 200; j.Json = result; }
            ourMove = false;
            quietUntil = Time.realtimeSinceStartup + 2f;
            try { lastSeen = Pacl2.CenterSec(); } catch { }
            if (j.Json == null) { j.Http = 500; j.Json = Err("error", "결과 없음"); }
            current = null; currentCmd = null; running = null;
            j.Done.Set();
        }
        static void DisposeAll(Stack<IEnumerator> st) { while (st.Count > 0) { try { (st.Pop() as IDisposable)?.Dispose(); } catch { } } }

        IEnumerator Dispatch(Job j, Action<string> set)
        {
            switch (j.Cmd)
            {
                case "open": return Open(j.Q, set);
                case "reload": return Reload(j.Q, set);
                case "seek": return SeekCmd(j.Q, set);
                case "capture": return CaptureCmd(j.Q, set);
                case "strip": return StripCmd(j.Q, set);
                case "playstrip": return PlayStrip(j.Q, set);
                case "render": return RenderCmd(j.Q, set);   // Render.cs
                default:
                    if (j.Cmd.StartsWith("test_", StringComparison.Ordinal)) return TestDispatch(j, set);   // TestHooks.cs
                    throw new BridgeError("unknown_command", "알 수 없는 명령: " + j.Cmd + " (status, timing, events_info, open, reload, seek, capture, strip, playstrip)", 404);
            }
        }

        // ------------------------------------------------------------------ helpers
        static scnEditor Editor()
        {
            var ed = scnEditor.instance;
            if (ed == null || ed.floors == null || ed.floors.Count < 2 || string.IsNullOrEmpty(ADOBase.levelPath))
                throw new BridgeError("not_editor", "게임 편집기에 레벨이 열려 있지 않음 (game_open으로 열거나, 게임에서 편집기를 열고 레벨을 불러오세요)", 409);
            if (ed.isLoading) throw new BridgeError("loading", "편집기가 레벨을 불러오는 중", 409);
            if (ed.playMode) throw new BridgeError("playing", "편집기가 재생 중임 (재생을 멈춘 뒤 다시 시도)", 409);
            return ed;
        }
        /// the level / editor a multi-step command started with must stay the same
        static void Same(scnEditor ed, string path)
        {
            if (scnEditor.instance != ed || ADOBase.levelPath != path) throw new BridgeError("level_changed", "명령 도중 게임의 레벨이 바뀌었거나 편집기를 나감", 409);
            if (ed.playMode) throw new BridgeError("playing", "명령 도중 재생이 시작됨", 409);
        }
        static bool Unsaved(scnEditor ed)
        {
            var p = typeof(scnEditor).GetProperty("unsavedChanges", ALL);
            if (p != null) return (bool)p.GetValue(ed);
            var f = typeof(scnEditor).GetField("_unsavedChanges", ALL);
            return f != null && (bool)f.GetValue(ed);
        }
        /// cheap fingerprint of the tile clock: changes when a speed / pitch edit in the game shifts any tile
        static double EntrySum(scnEditor ed) { double s = 0; foreach (var f in ed.floors) s += f.entryTime; return Math.Round(s, 6); }
        static bool SamePath(string a, string b)
        {
            if (string.IsNullOrEmpty(a) || string.IsNullOrEmpty(b)) return false;
            try { a = Path.GetFullPath(a); b = Path.GetFullPath(b); } catch { }
            return string.Equals(a.Replace('/', '\\').TrimEnd('\\'), b.Replace('/', '\\').TrimEnd('\\'), StringComparison.OrdinalIgnoreCase);
        }
        static double Entry1(scnEditor ed) => ed.floors.Count > 1 ? ed.floors[1].entryTime : 0;
        static bool Flag(Dictionary<string, string> q, string k) { string v; return q.TryGetValue(k, out v) && (v == "1" || v == "true" || v == "yes"); }
        static int Width(Dictionary<string, string> q, int def)
        {
            string v; if (!q.TryGetValue("width", out v) || v == "") return def;
            if (v == "full" || v == "original" || v == "0") return 0;
            if (int.TryParse(v, NumberStyles.Integer, IC, out var w) && w >= 64 && w <= 7680) return w;
            throw new BridgeError("bad_args", "width는 64~7680 또는 full");
        }

        /// game seconds from editor= / game= / tile= (single or comma list). editor = game - entryTime[1] (simple offset;
        /// the MCP server converts editor/beat itself with the level's own timing table and always sends game=).
        static double[] Times(scnEditor ed, Dictionary<string, string> q, bool required)
        {
            string v; string kind = q.TryGetValue("game", out v) ? "game" : q.TryGetValue("editor", out v) ? "editor" : q.TryGetValue("tile", out v) ? "tile" : null;
            if (kind == null) { if (required) throw new BridgeError("bad_args", "game=(게임 곡 초), editor=(편집기 초), tile=(타일 번호) 중 하나가 필요함"); return null; }
            var list = new List<double>();
            foreach (var s in v.Split(new[] { ',', ' ' }, StringSplitOptions.RemoveEmptyEntries))
            {
                if (!double.TryParse(s, NumberStyles.Float, IC, out var x) || double.IsNaN(x) || double.IsInfinity(x)) throw new BridgeError("bad_args", kind + " 값이 숫자가 아님: " + s);
                if (kind == "editor") x += Entry1(ed);
                else if (kind == "tile") { int t = (int)Math.Round(x); if (t < 0 || t >= ed.floors.Count) throw new BridgeError("bad_args", "타일 번호 범위 밖: " + t + " (0~" + (ed.floors.Count - 1) + ")"); x = ed.floors[t].entryTime + 0.001; }
                list.Add(x);
            }
            if (list.Count == 0) throw new BridgeError("bad_args", kind + " 값이 비어 있음");
            if (list.Count > 32) throw new BridgeError("bad_args", "한 번에 32개까지");
            return list.ToArray();
        }

        static IEnumerator Frames(int n) { for (int i = 0; i < n; i++) yield return null; }
        static IEnumerator Wait(float s) { float t0 = Time.realtimeSinceStartup; while (Time.realtimeSinceStartup - t0 < s) yield return null; }

        static int TileAt(scnEditor ed, double game)
        {
            var f = ed.floors; int lo = 0, hi = f.Count - 1;
            if (game < f[0].entryTime) return 0;
            while (lo < hi) { int m = (lo + hi + 1) >> 1; if (f[m].entryTime <= game) lo = m; else hi = m - 1; }
            return lo;
        }
        static string Where(scnEditor ed, double game, string extra = null)
        {
            var j = new J().N("game", game).N("tile", TileAt(ed, game));
            if (extra != null) j.S("note", extra);
            return j.ToString();
        }

        /// Move the timeline and wait until PACL2 has really drawn that time: the center bar is at the target, PACL2's
        /// last drawn time equals it, and no re-analysis / refresh flag is pending for two frames in a row.
        IEnumerator SeekTo(scnEditor ed, double game, Action<string> verdict)
        {
            Pacl2.Ensure();
            if (game < 0) game = 0;   // the timeline cannot go below 0
            const double Tol = 1e-4;  // 0.1 ms: well under one frame, above float round-trip error of the timeline position
            ourMove = true;
            Pacl2.Move(game);
            var t0 = Time.realtimeSinceStartup; int calm = 0, still = 0; string why = "", note = null; double prev = double.NaN;
            while (true)
            {
                yield return null;
                double c = Pacl2.CenterSec(), drawn = Pacl2.DrawnSec();
                string pend = Pacl2.Pending();
                bool at = Math.Abs(c - game) < Tol && (double.IsNaN(drawn) || Math.Abs(drawn - game) < Tol);
                still = !double.IsNaN(prev) && Math.Abs(c - prev) < 1e-9 ? still + 1 : 0; prev = c;
                if (at && pend == null) { if (++calm >= 2) break; }
                else
                {
                    calm = 0;
                    why = !at ? "타임라인 " + c.ToString("0.####", IC) + " (그린 시각 " + drawn.ToString("0.####", IC) + ")" : "PACL2 대기 " + pend;
                    if (!at && Math.Abs(c - game) >= Tol && still >= 15 && pend == null && Time.realtimeSinceStartup - t0 > 1f)
                    {
                        // the timeline stays put somewhere else even after moving it again: PACL2 clamped it (past the end)
                        note = "타임라인이 " + game.ToString("0.###", IC) + "초까지 가지 못하고 " + c.ToString("0.###", IC) + "초에 멈춤 (레벨 범위 밖)";
                        game = c; continue;
                    }
                    if (!at && Math.Abs(c - game) >= Tol && Time.realtimeSinceStartup - t0 > 0.5f) Pacl2.Move(game);   // something moved it away
                }
                if (Time.realtimeSinceStartup - t0 > 20f) { verdict?.Invoke("갱신 확인 실패(20초): " + why); yield break; }
            }
            lastSeen = Pacl2.CenterSec();
            verdict?.Invoke(note);
        }

        // ------------------------------------------------------------------ status / timing
        string Status()
        {
            var j = new J().B("ok", true).S("bridge", Main.Version).S("scene", UnityEngine.SceneManagement.SceneManager.GetActiveScene().name).S("busy", currentCmd)
                .N("queue", queue.Count).B("focused", Application.isFocused).N("loadId", loadId);
            var ed = scnEditor.instance;
            j.B("editor", ed != null);
            if (ed != null)
            {
                j.B("playMode", ed.playMode).B("loading", ed.isLoading).S("levelPath", ADOBase.levelPath);
                try
                {
                    var p = ADOBase.levelPath;
                    if (!string.IsNullOrEmpty(p) && File.Exists(p)) { var fi = new FileInfo(p); j.Raw("levelFile", new J().N("size", fi.Length).N("mtimeMs", (fi.LastWriteTimeUtc - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds).ToString()); }
                }
                catch { }
                if (ed.floors != null && !ed.isLoading) { j.N("tiles", ed.floors.Count); if (ed.floors.Count > 1) j.N("entryTime1", Entry1(ed)).N("entrySum", EntrySum(ed)); }
                try { j.B("unsaved", Unsaved(ed)); } catch { }
                try { var sel = SelectedTiles(ed); if (sel != null) j.Raw("selection", SelectionJson(sel)); } catch { }   // EventsInfo.cs
                try { if (ed.events != null) j.N("events", ed.events.Count); } catch { }
                j.B("noticePopup", NoticeUp());   // the editor's notice window is up (it blocks a person's clicks)
            }
            var pj = new J().S("version", Pacl2.Version).B("active", Pacl2.ModActive());
            try
            {
                pj.B("timeline", Pacl2.TimelineOn()).B("cameraZoomLock", Pacl2.CamLock());
                double c = Pacl2.CenterSec();
                pj.N("game", c).N("tile", Pacl2.CenterFloor()).S("pending", Pacl2.Pending()).B("ok", true);
            }
            catch (BridgeError e) { pj.B("ok", false).S("code", e.Code).S("error", e.Message); }
            catch (Exception e) { pj.B("ok", false).S("error", e.Message); }
            pj.S("autoSetup", lastEnsure);
            j.Raw("pacl2", pj.ToString());
            var u = new J().N("moves", userMoves);
            if (!double.IsNaN(userSec)) u.N("game", userSec).S("at", userAt.ToString("o", IC));
            j.Raw("user", u.ToString());
            var rs = RenderStatus(); if (rs != null) j.Raw("render", rs);
            if (TestMode) j.Raw("test", new J().B("mode", true).Raw("drag", testDrag).ToString());
            return j.ToString();
        }

        /// every tile's entryTime (game clock) plus the level settings that shape it
        string Timing()
        {
            var ed = scnEditor.instance;
            if (ed == null || ed.floors == null || ed.floors.Count < 2) throw new BridgeError("not_editor", "게임 편집기에 레벨이 열려 있지 않음", 409);
            if (ed.isLoading) throw new BridgeError("loading", "편집기가 레벨을 불러오는 중", 409);
            var e = new double[ed.floors.Count];
            for (int i = 0; i < e.Length; i++) e[i] = ed.floors[i].entryTime;
            var j = new J().B("ok", true).S("levelPath", ADOBase.levelPath).N("loadId", loadId).N("entrySum", EntrySum(ed)).Raw("entry", J.Nums(e));
            try { var ld = scnGame.instance.levelData; j.N("pitch", ld.pitch).N("bpm", ld.bpm).N("offset", ld.offset); } catch { }
            return j.ToString();
        }

        // ------------------------------------------------------------------ open / reload
        IEnumerator Open(Dictionary<string, string> q, Action<string> set)
        {
            string path; if (!q.TryGetValue("path", out path) || string.IsNullOrEmpty(path)) throw new BridgeError("bad_args", "path=(레벨 .adofai 경로)가 필요함");
            path = Path.GetFullPath(path);
            if (!File.Exists(path)) throw new BridgeError("no_file", "게임에서 파일이 보이지 않음: " + path + " (Claude 앱이 AppData 아래에 쓴 파일은 게임에 안 보일 수 있음)", 404);
            var ed = scnEditor.instance;
            var sw = System.Diagnostics.Stopwatch.StartNew();
            if (ed != null && ed.isLoading) throw new BridgeError("loading", "편집기가 레벨을 불러오는 중", 409);
            if (ed != null && !ed.playMode && ed.floors != null)
            {
                if (Unsaved(ed) && !Flag(q, "force")) throw new BridgeError("unsaved", "게임 편집기에 저장 안 한 변경이 있음. 게임에서 저장하거나 force=1", 409);
                ed.OpenLevel(path);
            }
            else if (ed != null && ed.playMode) throw new BridgeError("playing", "편집기가 재생 중임 (재생을 멈춘 뒤 다시 시도)", 409);
            else
            {
                scnEditor.levelToOpenOnLoad = path;
                UnityEngine.SceneManagement.SceneManager.LoadScene("scnEditor");
            }
            yield return Frames(2);
            while (true)
            {
                ed = scnEditor.instance;
                if (ed != null && !ed.isLoading && ed.floors != null && ed.floors.Count > 1 && SamePath(ADOBase.levelPath, path)) break;
                if (ed != null && !ed.isLoading && sw.Elapsed.TotalSeconds > 20 && !SamePath(ADOBase.levelPath, path))
                    throw new BridgeError("open_failed", "레벨을 열지 못함 (게임 화면의 오류 창 확인): " + path, 500);
                yield return null;
            }
            yield return Wait(1f);
            string notice = ClosePopup();
            string setup; try { setup = Pacl2.Ensure(); Pacl2.Listen(OnUserMove); } catch (Exception e) { setup = "PACL2 준비 실패: " + ((e as BridgeError)?.Message ?? (e.InnerException ?? e).Message); }
            lastEnsure = setup; ensureAt = -1; lastEditor = ed; lastPath = ADOBase.levelPath; loadId++;
            string ready = null;
            if (setup.IndexOf("실패", StringComparison.Ordinal) < 0) yield return SeekTo(ed, 0, v => ready = v);   // waits for PACL2's first analysis
            yield return Dismiss(t => notice = Join(notice, t));   // a notice can appear late or twice
            set(new J().B("ok", true).S("levelPath", ADOBase.levelPath).N("tiles", ed.floors.Count).N("entryTime1", Entry1(ed)).N("seconds", sw.Elapsed.TotalSeconds).S("pacl2Setup", setup).S("warning", ready).S("gameNotice", notice).N("loadId", loadId).ToString());
        }

        IEnumerator Reload(Dictionary<string, string> q, Action<string> set)
        {
            var ed = Editor();
            if (Unsaved(ed) && !Flag(q, "force")) throw new BridgeError("unsaved", "게임 편집기에 저장 안 한 변경이 있어서 다시 불러오지 않음 (게임에서 저장하거나 버린 뒤, 또는 force=1)", 409);
            double before = double.NaN; try { before = Pacl2.CenterSec(); } catch { }
            var path = ADOBase.levelPath;
            if (!File.Exists(path)) throw new BridgeError("no_file", "게임에서 레벨 파일이 보이지 않음: " + path, 404);
            var sw = System.Diagnostics.Stopwatch.StartNew();
            ed.OpenLevel(path);
            yield return Frames(2);
            while (scnEditor.instance == null || scnEditor.instance.isLoading) yield return null;
            ed = scnEditor.instance;
            if (!SamePath(ADOBase.levelPath, path)) throw new BridgeError("open_failed", "다시 불러오지 못함 (게임 화면의 오류 창 확인)", 500);
            yield return Frames(3);
            string notice = ClosePopup();
            string setup; try { setup = Pacl2.Ensure(); Pacl2.Listen(OnUserMove); } catch (Exception e) { setup = "PACL2 준비 실패: " + ((e as BridgeError)?.Message ?? (e.InnerException ?? e).Message); }
            lastEnsure = setup; ensureAt = -1; lastPath = ADOBase.levelPath; lastEditor = ed; loadId++;
            string at = "null", warn = null;
            bool keep = !q.ContainsKey("keep") || Flag(q, "keep");
            if (setup.IndexOf("실패", StringComparison.Ordinal) < 0)
            {
                double target = keep && !double.IsNaN(before) ? before : 0;
                yield return SeekTo(ed, target, v => warn = v);   // also waits until PACL2 has analysed the new content
                at = Where(ed, target);
            }
            yield return Dismiss(t => notice = Join(notice, t));
            set(new J().B("ok", true).S("levelPath", path).N("tiles", ed.floors.Count).N("seconds", sw.Elapsed.TotalSeconds).S("pacl2Setup", setup).Raw("restoredTo", at).S("warning", warn).S("gameNotice", notice).N("loadId", loadId).ToString());
        }

        /// Closes what the editor may show over everything after loading, the way a person would, and returns the text of
        /// a notice it closed (e.g. "these files could not be loaded") so it is not lost: the notice popup gets its own OK
        /// button pressed; the older save / unsaved popup is hidden with ShowPopup(false).
        string ClosePopup()
        {
            string notice = null;
            var ed = scnEditor.instance;
            if (ed == null) return null;
            try
            {
                var box = typeof(scnEditor).GetField("notificationPopupContainer", ALL)?.GetValue(ed) as GameObject;
                var ok = typeof(scnEditor).GetField("notificationOkButton", ALL)?.GetValue(ed) as UnityEngine.UI.Button;
                if (box != null && box.activeInHierarchy && ok != null && ok.gameObject.activeInHierarchy)
                {
                    var content = typeof(scnEditor).GetField("notificationPopupContent", ALL)?.GetValue(ed);
                    notice = content?.GetType().GetProperty("text")?.GetValue(content) as string;
                    ok.onClick.Invoke();   // same as clicking OK (runs the popup's own callback, then closes it)
                }
            }
            catch { }
            try
            {
                // only when a popup is really up: hiding switches the dimming panel on for its 0.5 s close animation,
                // which would swallow a person's clicks for that time if nothing was showing
                var showing = typeof(scnEditor).GetField("showingPopup", ALL)?.GetValue(ed) as bool?;
                var m = typeof(scnEditor).GetMethods(ALL).FirstOrDefault(x => x.Name == "ShowPopup" && x.GetParameters().Length > 0 && x.GetParameters()[0].ParameterType == typeof(bool));
                if (m != null && showing != false)
                {
                    var args = m.GetParameters().Select(p => p.HasDefaultValue ? p.DefaultValue : (p.ParameterType.IsValueType ? Activator.CreateInstance(p.ParameterType) : null)).ToArray();
                    args[0] = false;
                    m.Invoke(ed, args);
                }
            }
            catch { }
            return notice;
        }
        /// keep closing the editor's notice popup until it has really gone (its close animation finished and no new
        /// notice came up) for half a second, at most 3 s; every notice text closed on the way is passed to add
        IEnumerator Dismiss(Action<string> add)
        {
            float t0 = Time.realtimeSinceStartup, clearSince = -1; int stuck = 0;
            while (Time.realtimeSinceStartup - t0 < 3f)
            {
                var n = ClosePopup(); if (!string.IsNullOrEmpty(n)) add(n);
                bool up = NoticeUp();
                // still up after its OK button was pressed twice (the button had no action left): use the editor's own close
                if (up && ++stuck >= 3) { try { typeof(scnEditor).GetMethod("CloseNotificationPopup", ALL)?.Invoke(scnEditor.instance, null); } catch { } stuck = 0; }
                if (up) clearSince = -1; else { stuck = 0; if (clearSince < 0) clearSince = Time.realtimeSinceStartup; }
                if (clearSince > 0 && Time.realtimeSinceStartup - clearSince > 0.5f) yield break;
                yield return Wait(up ? 0.6f : 0.1f);   // give the close animation time before pressing again
            }
        }
        bool NoticeUp()
        {
            try { var box = typeof(scnEditor).GetField("notificationPopupContainer", ALL)?.GetValue(scnEditor.instance) as GameObject; return box != null && box.activeInHierarchy; }
            catch { return false; }
        }
        static string Join(string a, string b) => string.IsNullOrEmpty(a) ? b : string.IsNullOrEmpty(b) ? a : a + " / " + b;

        // ------------------------------------------------------------------ seek / capture / strip
        /// at=user: the user's last own timeline position (or the current one if the user has not moved it);
        /// at=current or no time: do not move
        double? Target(scnEditor ed, Dictionary<string, string> q, out string note)
        {
            note = null; string at;
            if (q.TryGetValue("at", out at))
            {
                if (at == "user") { if (!double.IsNaN(userSec)) { note = "사용자가 마지막으로 옮긴 시각"; return userSec; } note = "사용자 이동 기록이 없어 현재 시각"; return null; }
                if (at == "current") return null;
                throw new BridgeError("bad_args", "at은 user 또는 current");
            }
            var ts = Times(ed, q, false);
            return ts == null ? (double?)null : ts[0];
        }

        IEnumerator SeekCmd(Dictionary<string, string> q, Action<string> set)
        {
            var ed = Editor();
            string note; var t = Target(ed, q, out note);
            if (t == null && !q.ContainsKey("at")) Times(ed, q, true);   // throws the "need a time" error
            double game = t ?? Pacl2.CenterSec();
            string warn = null;
            yield return SeekTo(ed, game, v => warn = v);
            set(new J().B("ok", true).Raw("at", Where(ed, Pacl2.CenterSec(), note)).S("warning", warn).ToString());
        }

        IEnumerator CaptureCmd(Dictionary<string, string> q, Action<string> set)
        {
            var ed = Editor(); var path = ADOBase.levelPath;
            string note; var t = Target(ed, q, out note);
            double before = Pacl2.CenterSec();
            double game = t ?? before;
            string warn = null;
            yield return SeekTo(ed, game, v => warn = v);   // also confirms the current time is fully drawn
            Same(ed, path);
            game = Pacl2.CenterSec();
            Shot shot = null;
            yield return ShotAt(ed, path, game, q, Width(q, 960), s => shot = s, v => warn = Join(warn, v));
            game = Pacl2.CenterSec();
            bool restore = t != null && (!q.ContainsKey("restore") || Flag(q, "restore"));
            if (restore && Math.Abs(before - game) > 1e-6) yield return SeekTo(ed, before, null);
            set(new J().B("ok", true).S("source", "pacl2-timeline").Raw("at", Where(ed, game, note)).S("warning", warn).N("width", shot.W).N("height", shot.H).B("restored", restore).S("png", shot.Png).ToString());
        }

        IEnumerator StripCmd(Dictionary<string, string> q, Action<string> set)
        {
            var ed = Editor(); var path = ADOBase.levelPath;
            var ts = Times(ed, q, true);
            var items = new List<string>();
            int w = Width(q, 480);
            double before = Pacl2.CenterSec();
            foreach (var t in ts)
            {
                string warn = null;
                yield return SeekTo(ed, t, v => warn = v);
                Same(ed, path);
                Shot shot = null;
                yield return ShotAt(ed, path, t, q, w, s => shot = s, v => warn = Join(warn, v));
                items.Add(new J().Raw("at", Where(ed, Pacl2.CenterSec())).S("warning", warn).N("width", shot.W).N("height", shot.H).S("png", shot.Png).ToString());
            }
            bool restore = !q.ContainsKey("restore") || Flag(q, "restore");
            if (restore) yield return SeekTo(ed, before, null);
            set(new J().B("ok", true).S("source", "pacl2-timeline").B("restored", restore).Raw("images", J.Arr(items)).ToString());
        }

        // real playback from tile 0 (secondary: planets etc. that PACL2 does not draw)
        IEnumerator PlayStrip(Dictionary<string, string> q, Action<string> set)
        {
            var ed = Editor(); var path = ADOBase.levelPath;
            var ts = Times(ed, q, true).OrderBy(x => x).ToArray();
            int w = Width(q, 480);
            double before = double.NaN; try { before = Pacl2.CenterSec(); } catch { }
            bool pacl2 = Pacl2.ModActive();
            bool auto0 = RDC.auto;
            var items = new List<string>();
            int k = 0; List<Hidden> hidden = null; bool ended = false;
            var sw = System.Diagnostics.Stopwatch.StartNew();
            try
            {
                ed.SelectFloor(ed.floors[0], false);
                yield return null;
                RDC.auto = true;
                ourMove = true;
                ed.Play();
                float started = Time.realtimeSinceStartup, lastMoveAt = started + 10f;   // allow the countdown / load
                double lastT = double.NegativeInfinity, lastEntry = ed.floors[ed.floors.Count - 1].entryTime;
                while (k < ts.Length)
                {
                    RDC.auto = true;
                    yield return new WaitForEndOfFrame();
                    if (scnEditor.instance != ed || ADOBase.levelPath != path) throw new BridgeError("level_changed", "재생 도중 레벨이 바뀌었거나 편집기를 나감", 409);
                    if (!ed.playMode)
                    {
                        if (Time.realtimeSinceStartup - started < 5f) continue;   // still starting
                        if (k == 0) throw new BridgeError("play_stopped", "첫 시각(게임 " + ts[0].ToString("0.###", IC) + "초)에 닿기 전에 재생이 끝나거나 멈춤", 409);
                        ended = true; break;   // song over (or stopped): return what was captured
                    }
                    var cond = scrConductor.instance;
                    if (cond == null || !cond.hasSongStarted) continue;
                    double t = cond.songposition_minusi;
                    // the song clock stopped moving (level finished but still in play mode, or paused) or ran past the last tile
                    if (t > lastT + 1e-4) { lastT = t; lastMoveAt = Time.realtimeSinceStartup; }
                    if (Time.realtimeSinceStartup - lastMoveAt > 3f || t > lastEntry + 3)
                    {
                        if (k == 0) throw new BridgeError("play_stopped", "첫 시각(게임 " + ts[0].ToString("0.###", IC) + "초)에 닿기 전에 재생이 끝나거나 멈춤", 409);
                        ended = true; break;
                    }
                    if (hidden == null && t >= ts[k] - 0.2) { hidden = HideUI(); continue; }
                    if (t >= ts[k])
                    {
                        RawShot raw;
                        try { raw = Source(q) == "screen" ? Grab(w) : GrabCams(w); } finally { Restore(hidden); hidden = null; }
                        int seq = -1; try { seq = scrController.instance.currentSeqID; } catch { }
                        Shot shot = null;
                        yield return Encode(raw, s => shot = s);
                        items.Add(new J().N("game", t).N("wanted", ts[k]).N("tile", TileAt(ed, t)).N("playerTile", seq).N("width", shot.W).N("height", shot.H).S("png", shot.Png).ToString());
                        k++;
                    }
                }
            }
            finally
            {
                // also runs when the command is stopped by its time limit
                Restore(hidden);
                RDC.auto = auto0;
                try { if (scnEditor.instance == ed && ed.playMode) ed.SwitchToEditMode(); } catch { }
            }
            yield return Wait(1f);
            bool back = false;
            try { Pacl2.Ensure(); back = !double.IsNaN(before); } catch { }   // PACL2 is optional here
            if (back) yield return SeekTo(ed, before, null);
            var note = (ended ? "재생이 끝나거나 멈춰서 " + ts.Length + "장 중 " + k + "장만 찍음. " : "") + "실제 재생(타일 0부터) 캡처: 행성(ScalePlanets, ScaleRadius, 행성 색) 확인용." + (pacl2 ? " PACL2가 켜져 있으면 AnimateTrack이 만들어지지 않아 트랙 등장·사라짐 연출이 실제 바닐라 게임과 다를 수 있음." : "");
            set(new J().B("ok", true).S("source", "playback").S("note", note).N("captured", k).N("seconds", sw.Elapsed.TotalSeconds).Raw("images", J.Arr(items)).ToString());
        }

        // ------------------------------------------------------------------ game-camera grab (0.1.1)
        // The screen (back buffer) also holds things that are not the level: other mods' IMGUI overlays drawn through
        // UMM OnFixedGUI (they are not Canvases, so the CanvasGroup trick cannot hide them; e.g. a hand-chart panel at the
        // top left), and, while HallOfMirrors is on, whatever the back buffer held before (editor UI, the previous shot),
        // because HoM only stops the background camera from clearing. So stills are taken by rendering the game's own
        // cameras into a texture of ours, in depth order, the way the game itself does in play mode (it renders the same
        // cameras into its RT and shows that on a quad through the overlay camera). In play mode the overlay camera is
        // rendered instead, which shows the game's RT (planets, SetFrameRate included) without UI or IMGUI.
        // source=screen keeps the old back-buffer capture (and ui=1 always uses it).
        static string Source(Dictionary<string, string> q) { string v; return q.TryGetValue("source", out v) && v == "screen" ? "screen" : "cameras"; }

        static List<Camera> GameCams()
        {
            var sc = scrCamera.instance;
            if (sc == null) throw new BridgeError("no_camera", "게임 카메라(scrCamera)를 찾지 못함", 409);
            var list = new List<Camera>();
            if (sc.Overlaycam != null && sc.Overlaycam.isActiveAndEnabled) { list.Add(sc.Overlaycam); return list; }   // play mode: the game's RT on a quad
            foreach (var c in new[] { sc.Bgcamstatic, sc.BGcam, sc.camobj })
                if (c != null && c.isActiveAndEnabled && !list.Contains(c)) list.Add(c);
            if (list.Count == 0) throw new BridgeError("no_camera", "켜진 게임 카메라가 없음", 409);
            list.Sort((a, b) => a.depth.CompareTo(b.depth));
            return list;
        }

        /// renders the game cameras into target on top of what it holds (each camera clears as its clearFlags say)
        static void RenderCams(RenderTexture target)
        {
            foreach (var c in GameCams())
            {
                var prev = c.targetTexture;
                try { c.targetTexture = target; c.Render(); }
                finally { c.targetTexture = prev; }
            }
        }

        static RenderTexture NewTarget(int w, int h)
        {
            var rt = new RenderTexture(w, h, 24);   // same kind of texture the game renders its cameras into
            rt.Create();
            Fill(rt, Color.black);
            return rt;
        }
        static void Fill(RenderTexture rt, Color c)
        {
            var prev = RenderTexture.active;
            try { RenderTexture.active = rt; GL.Clear(true, true, c); }
            finally { RenderTexture.active = prev; }
        }

        /// pixels of a render texture, scaled to width (0 = as is)
        static RawShot ReadRT(RenderTexture src, int width)
        {
            int w = width <= 0 || width >= src.width ? src.width : width;
            int h = w == src.width ? src.height : Math.Max(1, (int)Math.Round((double)src.height * w / src.width));
            RenderTexture tmp = null; Texture2D tex = null; var prev = RenderTexture.active;
            try
            {
                var from = src;
                if (w != src.width || h != src.height) { tmp = RenderTexture.GetTemporary(w, h, 0); Graphics.Blit(src, tmp); from = tmp; }
                RenderTexture.active = from;
                tex = new Texture2D(w, h, TextureFormat.RGB24, false);
                tex.ReadPixels(new Rect(0, 0, w, h), 0, 0, false);
                tex.Apply(false);
                return new RawShot { Data = tex.GetRawTextureData(), Format = tex.graphicsFormat, W = w, H = h };
            }
            finally { RenderTexture.active = prev; if (tmp != null) RenderTexture.ReleaseTemporary(tmp); if (tex != null) UnityEngine.Object.Destroy(tex); }
        }

        /// one frame of the game cameras alone (call after WaitForEndOfFrame)
        static RawShot GrabCams(int width)
        {
            var rt = NewTarget(Screen.width, Screen.height);
            try { RenderCams(rt); return ReadRT(rt, width); }
            finally { rt.Release(); UnityEngine.Object.Destroy(rt); }
        }

        /// HallOfMirrors = the background camera does not clear (clearFlags Depth instead of Color)
        static bool HomOn()
        {
            try { var sc = scrCamera.instance; return sc != null && sc.Bgcamstatic != null && sc.Bgcamstatic.clearFlags != CameraClearFlags.Color && sc.Bgcamstatic.clearFlags != CameraClearFlags.Skybox; }
            catch { return false; }
        }

        int prerollUnconfirmed;
        /// move the timeline and wait until PACL2 has drawn that time (one confirmation, like the renderer)
        IEnumerator MoveDrawn(double s)
        {
            const double Tol = 1e-4;
            if (s < 0) s = 0;
            ourMove = true;
            Pacl2.Move(s);
            int f = 0;
            while (true)
            {
                yield return null; f++;
                double c = Pacl2.CenterSec(), dr = Pacl2.DrawnSec();
                bool at = Math.Abs(c - s) < Tol && (double.IsNaN(dr) || Math.Abs(dr - s) < Tol);
                if (at && Pacl2.Pending() == null) yield break;
                if (Math.Abs(c - s) >= Tol && f % 30 == 0) Pacl2.Move(s);
                if (f > 600) { prerollUnconfirmed++; yield break; }
            }
        }

        public const double HomLookback = 8.0;   // game seconds of HoM history rebuilt at most
        /// HallOfMirrors is on at time t: rebuild what real play would show. In play mode the game renders its cameras into
        /// an RT that is never cleared while HoM is on, so the picture is the last frame before HoM came on plus every
        /// frame since (filters run again on the result each frame, so trails and colour feedback build up). Here: find
        /// when HoM came on (the latest off→on change within HomLookback), render the frame just before it normally, then
        /// render every frame step (1/60 s of song time by default) up to t into target without clearing. Ends at t.
        IEnumerator HomPreroll(scnEditor ed, string path, double t, double step, RenderTexture target, Action<string> note)
        {
            int vsync0 = QualitySettings.vSyncCount, fr0 = Application.targetFrameRate;
            var sw = System.Diagnostics.Stopwatch.StartNew();
            prerollUnconfirmed = 0;
            try
            {
                QualitySettings.vSyncCount = 0; Application.targetFrameRate = -1;   // only our own frames matter here: go fast
                double on = t, off = double.NaN, d = 0.25;
                while (true)
                {
                    double s = Math.Max(0, on - d);
                    if (s >= on) break;                                   // already at the start of the timeline
                    yield return MoveDrawn(s);
                    if (!HomOn()) { off = s; break; }
                    on = s;
                    if (t - s >= HomLookback) break;
                    d = Math.Min(d * 2, 2.0);
                }
                Same(ed, path);
                if (!double.IsNaN(off))
                {
                    while (on - off > step * 0.5)
                    {
                        double mid = (on + off) / 2;
                        yield return MoveDrawn(mid);
                        if (HomOn()) on = mid; else off = mid;
                    }
                    yield return MoveDrawn(off);
                    yield return new WaitForEndOfFrame();
                    RenderCams(target);                                   // HoM off here: the background camera clears
                }
                else
                {
                    var sc = scrCamera.instance;
                    Fill(target, sc != null && sc.Bgcamstatic != null ? sc.Bgcamstatic.backgroundColor : Color.black);
                }
                int k0 = (int)Math.Floor((t - on) / step + 1e-6);
                for (int k = k0; k >= 0; k--)
                {
                    yield return MoveDrawn(t - k * step);
                    yield return new WaitForEndOfFrame();
                    RenderCams(target);
                }
                Same(ed, path);
                lastSeen = Pacl2.CenterSec();
                note("HallOfMirrors: 게임 " + (double.IsNaN(off) ? "?" : on.ToString("0.###", IC)) + "초에 켜짐 → " + (k0 + 1) + "프레임(" + Math.Round(1 / step) + "fps) 누적해 실제 재생처럼 그림"
                    + (double.IsNaN(off) ? " (" + HomLookback + "초 넘게 켜져 있어 그 앞 잔상은 배경색으로 대신함)" : "")
                    + (prerollUnconfirmed > 0 ? ", 그림 확인 못 한 프레임 " + prerollUnconfirmed : "") + ", " + sw.Elapsed.TotalSeconds.ToString("0.0", IC) + "초");
            }
            finally { QualitySettings.vSyncCount = vsync0; Application.targetFrameRate = fr0; }
        }

        /// a still at the current (already drawn) time t: game cameras only, or the old screen grab for ui=1 / source=screen
        IEnumerator ShotAt(scnEditor ed, string path, double t, Dictionary<string, string> q, int width, Action<Shot> done, Action<string> note)
        {
            bool withUi = Flag(q, "ui");
            if (withUi || Source(q) == "screen") { yield return TakeShot(withUi, width, done); yield break; }
            var hidden = HideUI();   // Screen Space - Camera canvases would render into our texture too
            RenderTexture acc = null; RawShot raw;
            try
            {
                yield return null;
                yield return new WaitForEndOfFrame();
                if (HomOn() && !Flag(q, "nohom"))
                {
                    acc = NewTarget(Screen.width, Screen.height);
                    string n = null;
                    yield return HomPreroll(ed, path, t, 1.0 / 60, acc, v => n = v);
                    note(n);
                    raw = ReadRT(acc, width);
                }
                else raw = GrabCams(width);
            }
            finally { Restore(hidden); if (acc != null) { acc.Release(); UnityEngine.Object.Destroy(acc); } }
            yield return Encode(raw, done);
        }

        // ------------------------------------------------------------------ screen grab
        // The editor sets Canvas.enabled itself every frame, so UI is hidden with a CanvasGroup alpha for one frame.
        class Hidden { public CanvasGroup g; public float a; public bool added; }
        List<Hidden> HideUI()
        {
            var list = new List<Hidden>();
            foreach (var c in UnityEngine.Object.FindObjectsByType<Canvas>(FindObjectsSortMode.None))
            {
                if (c == null || !c.isRootCanvas) continue;
                var g = c.GetComponent<CanvasGroup>(); bool added = false;
                if (g == null) { g = c.gameObject.AddComponent<CanvasGroup>(); added = true; }
                list.Add(new Hidden { g = g, a = g.alpha, added = added });
                g.alpha = 0f;
            }
            CloseUmm();
            return list;
        }
        static void Restore(List<Hidden> list)
        {
            if (list == null) return;
            foreach (var h in list) { try { if (h.g == null) continue; if (h.added) UnityEngine.Object.Destroy(h.g); else h.g.alpha = h.a; } catch { } }
            list.Clear();
        }
        static void CloseUmm()
        {
            try
            {
                var ui = typeof(UnityModManager).GetNestedType("UI", ALL);
                var inst = ui.GetProperty("Instance", ALL).GetValue(null);
                var opened = ui.GetProperty("Opened", ALL);
                if (opened != null && !(bool)opened.GetValue(inst)) return;
                ui.GetMethod("ToggleWindow", ALL, null, new[] { typeof(bool) }, null).Invoke(inst, new object[] { false });
            }
            catch { }
        }

        public class RawShot { public byte[] Data; public GraphicsFormat Format; public int W, H; }
        public class Shot { public string Png; public int W, H; }

        IEnumerator TakeShot(bool withUi, int width, Action<Shot> done)
        {
            var hidden = withUi ? null : HideUI();
            RawShot raw;
            try
            {
                yield return null;
                yield return new WaitForEndOfFrame();
                raw = Grab(width);
            }
            finally { Restore(hidden); }
            yield return Encode(raw, done);
        }

        /// screen pixels (main thread, a few ms); width 0 = original size
        static RawShot Grab(int width)
        {
            var tex = ScreenCapture.CaptureScreenshotAsTexture();
            try
            {
                if (width <= 0 || width >= tex.width) return new RawShot { Data = tex.GetRawTextureData(), Format = tex.graphicsFormat, W = tex.width, H = tex.height };
                int h = Math.Max(1, (int)Math.Round((double)tex.height * width / tex.width));
                var rt = RenderTexture.GetTemporary(width, h, 0);
                var prev = RenderTexture.active;
                Texture2D small = null;
                try
                {
                    Graphics.Blit(tex, rt);
                    RenderTexture.active = rt;
                    small = new Texture2D(width, h, TextureFormat.RGB24, false);
                    small.ReadPixels(new Rect(0, 0, width, h), 0, 0);
                    small.Apply();
                    return new RawShot { Data = small.GetRawTextureData(), Format = small.graphicsFormat, W = width, H = h };
                }
                finally { RenderTexture.active = prev; RenderTexture.ReleaseTemporary(rt); if (small != null) UnityEngine.Object.Destroy(small); }
            }
            finally { UnityEngine.Object.Destroy(tex); }
        }

        /// PNG + base64 on a worker thread so the game keeps running
        static IEnumerator Encode(RawShot raw, Action<Shot> done)
        {
            string png = null; Exception err = null; var fin = new ManualResetEventSlim(false);
            ThreadPool.QueueUserWorkItem(_ =>
            {
                try { png = Convert.ToBase64String(ImageConversion.EncodeArrayToPNG(raw.Data, raw.Format, (uint)raw.W, (uint)raw.H)); }
                catch (Exception e) { err = e; }
                finally { fin.Set(); }
            });
            while (!fin.IsSet) yield return null;
            if (err != null) throw new BridgeError("encode_failed", "PNG 만들기 실패: " + err.Message, 500);
            done(new Shot { Png = png, W = raw.W, H = raw.H });
        }
    }
}
