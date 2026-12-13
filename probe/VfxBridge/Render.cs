// render: PACL2 timeline -> video. For every video frame the timeline is moved to that frame's song time, the bridge
// waits until PACL2 has drawn exactly that time, and at the end of the frame the game cameras are rendered into a W x H
// texture of ours that is kept between frames (0.1.1; HallOfMirrors builds up as in play; source=screen grabs the screen as
// before). Raw RGB frames go
// straight into ffmpeg's stdin (no PNG). UI stays hidden for the whole render, vsync and the frame cap are lifted so
// frames come as fast as the game can draw them, and everything is put back afterwards (also when the render is
// cancelled, times out or the caller hangs up).
//
//   POST /api/render?game0=<s>&game1=<s>&fps=60&width=1920|full&ffmpeg=<...\ffmpeg.exe>&out=<...\x.mkv|.mp4>
//                    [&mode=lossless|hq|share][&codec=av1|h264|hevc][&crf=..&preset=..][&denoise=none|light|strong]
//                    [&audio=<cut audio file>][&dump=k1,k2]
//   POST /api/render_cancel        (answers at once; the render stops after the current frame and deletes its file)
//   status.render                  progress while a render runs (frame, frames, fps, eta, bytes written so far)
//
// mode lossless (default): FFV1 in .mkv, frames bit-exact as grabbed. hq: x264 slow CRF 18 in .mp4. share: SVT-AV1
// preset 6 CRF 32 10-bit (or x264 slow CRF 23 / x265 medium CRF 24) in .mp4. The target-size mode is the MCP's: it
// renders lossless and encodes two passes itself.
// Time: video frame k shows game time game0 + k * pitch / fps (the game clock runs at pitch x real time, so the video
// plays at the speed a player sees). The MCP server cuts the song to the same span and passes it as audio=.
using System;
using System.Collections;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Text;
using System.Threading;
using UnityEngine;

namespace VfxBridge
{
    public partial class Runner
    {
        volatile bool renderActive, renderCancel;
        volatile int renderFrame, renderFrames;
        DateTime renderStarted; string renderOut;

        /// progress for status (null when no render runs)
        string RenderStatus()
        {
            if (!renderActive) return null;
            double el = (DateTime.UtcNow - renderStarted).TotalSeconds, fps = renderFrame / Math.Max(0.001, el);
            return new J().N("frame", renderFrame).N("frames", renderFrames).N("fps", Math.Round(fps, 1)).N("elapsed", Math.Round(el, 1))
                .N("eta", fps > 0 ? Math.Round((renderFrames - renderFrame) / fps, 1) : -1).S("out", renderOut).N("bytes", OutBytes()).B("cancelling", renderCancel).ToString();
        }
        long OutBytes() { try { var f = new FileInfo(renderOut); return f.Exists ? f.Length : 0; } catch { return 0; }
        }

        static int RenderFrameCount(Dictionary<string, string> q, double pitch)
        {
            double a = Num(q, "game0"), b = Num(q, "game1"); int fps = (int)Num(q, "fps", 60);
            if (double.IsNaN(a) || double.IsNaN(b) || b <= a) return 1;
            return Math.Max(1, (int)Math.Round((b - a) / (pitch / Math.Max(1, fps))));
        }
        static double Num(Dictionary<string, string> q, string k, double def = double.NaN)
        {
            string v; return q.TryGetValue(k, out v) && double.TryParse(v, NumberStyles.Float, IC, out var x) ? x : def;
        }

        IEnumerator RenderCmd(Dictionary<string, string> q, Action<string> set)
        {
            var ed = Editor(); var path = ADOBase.levelPath;
            double g0 = Num(q, "game0"), g1 = Num(q, "game1");
            if (double.IsNaN(g0) || double.IsNaN(g1) || g1 <= g0) throw new BridgeError("bad_args", "game0 < game1 (게임 초)가 필요함");
            int fps = (int)Num(q, "fps", 60);
            if (fps < 1 || fps > 240) throw new BridgeError("bad_args", "fps는 1~240");
            int width = Width(q, 1920);
            string ff; q.TryGetValue("ffmpeg", out ff);
            if (string.IsNullOrEmpty(ff) || !File.Exists(ff) || !string.Equals(Path.GetFileName(ff), "ffmpeg.exe", StringComparison.OrdinalIgnoreCase))
                throw new BridgeError("no_ffmpeg", "ffmpeg=(ffmpeg.exe 경로)가 필요함: " + ff, 400);
            // mode: lossless = FFV1 (level 3, range coder) in .mkv, every frame bit-exact as grabbed (RGB, no chroma
            // subsampling); hq = H.264 CRF (default 18) yuv420p in .mp4, much smaller
            // share = small file: codec av1 (SVT-AV1 preset 6, CRF 32, 10-bit; default), h264 (x264 slow CRF 23) or
            // hevc (x265 medium CRF 24), all .mp4. denoise=light|strong puts hqdn3d before a lossy encoder.
            string mode; if (!q.TryGetValue("mode", out mode) || mode == "") mode = "lossless";
            if (mode != "lossless" && mode != "hq" && mode != "share") throw new BridgeError("bad_args", "mode는 lossless, hq, share 중 하나");
            string codec; if (!q.TryGetValue("codec", out codec) || codec == "") codec = mode == "share" ? "av1" : mode == "hq" ? "h264" : "ffv1";
            if (mode == "share" && codec != "av1" && codec != "h264" && codec != "hevc") throw new BridgeError("bad_args", "share의 codec은 av1, h264, hevc 중 하나");
            if (mode == "hq" && codec != "h264") throw new BridgeError("bad_args", "hq의 codec은 h264뿐");
            string ext = mode == "lossless" ? ".mkv" : ".mp4";
            string outp; q.TryGetValue("out", out outp);
            if (string.IsNullOrEmpty(outp) || !outp.EndsWith(ext, StringComparison.OrdinalIgnoreCase) || !Directory.Exists(Path.GetDirectoryName(Path.GetFullPath(outp))))
                throw new BridgeError("bad_args", "out=(있는 폴더의 " + ext + " 경로)가 필요함 (mode " + mode + "): " + outp);
            outp = Path.GetFullPath(outp);
            int crfDef = mode == "hq" ? 18 : codec == "av1" ? 32 : codec == "hevc" ? 24 : 23;
            int crf = (int)Num(q, "crf", crfDef); if (crf < 0 || crf > (codec == "av1" ? 63 : 51)) throw new BridgeError("bad_args", "crf 범위 밖(x264·x265 0~51, AV1 0~63)");
            string preset; if (!q.TryGetValue("preset", out preset) || preset == "") preset = codec == "av1" ? "6" : codec == "hevc" ? "medium" : "slow";
            if (codec == "av1" ? !(int.TryParse(preset, out var pn) && pn >= 0 && pn <= 13)
                : Array.IndexOf(new[] { "ultrafast", "superfast", "veryfast", "faster", "fast", "medium", "slow", "slower", "veryslow" }, preset) < 0)
                throw new BridgeError("bad_args", "preset: x264·x265는 ultrafast~veryslow, AV1은 0~13");
            string denoise; if (!q.TryGetValue("denoise", out denoise) || denoise == "") denoise = "none";
            if (denoise != "none" && denoise != "light" && denoise != "strong") throw new BridgeError("bad_args", "denoise는 none, light, strong");
            if (mode == "lossless" && denoise != "none") throw new BridgeError("bad_args", "무손실 모드에는 denoise를 쓸 수 없음");
            // audio: an already cut audio file (same length as the video) muxed in by the same ffmpeg, so there is no
            // second pass over a big video file
            string audio; q.TryGetValue("audio", out audio);
            if (!string.IsNullOrEmpty(audio) && !File.Exists(audio)) throw new BridgeError("bad_args", "audio 파일이 없음: " + audio);
            // dump=k1,k2: also write those frames' raw bytes (RGB24, top row first) to <out>.frame<k>.rgb (lossless check)
            var dump = new HashSet<int>(); string dq;
            if (q.TryGetValue("dump", out dq)) foreach (var s in dq.Split(',')) { int k; if (int.TryParse(s, out k)) dump.Add(k); }

            double pitch = 1; try { pitch = Math.Max(0.01, scnGame.instance.levelData.pitch / 100.0); } catch { }
            double step = pitch / fps;
            int n = Math.Max(1, (int)Math.Round((g1 - g0) / step));
            int sw = Screen.width, sh = Screen.height;
            int W = width > 0 ? width : sw; W -= W % 2;
            int H = (int)Math.Round((double)W * sh / sw); H -= H % 2;
            int ss = Mathf.Clamp(Mathf.CeilToInt((float)W / sw), 1, 4);   // source=screen: render bigger than the window for 1920/3840
            // default (0.1.1): the game cameras render straight into a W x H texture of ours that is kept from frame to frame,
            // so other mods' IMGUI overlays stay out and HallOfMirrors builds up like in real play (see Main.cs GameCams)
            bool cams = Source(q) != "screen";
            string homNote = null; bool rendered0 = false;

            Pacl2.Ensure();
            double before = Pacl2.CenterSec();
            int vsync0 = QualitySettings.vSyncCount, target0 = Application.targetFrameRate;
            List<Hidden> hidden = null;
            Process proc = null; Thread writer = null; var queue = new BlockingCollection<byte[]>(8);
            string writeErr = null; var stderr = new StringBuilder();
            RenderTexture rt = null; Texture2D tex = null;
            int unconfirmed = 0, done = 0; double maxErr = 0; bool cancelled = false;
            var clock = Stopwatch.StartNew(); var loop = new Stopwatch(); double grabMs = 0, waitFrames = 0; var dumped = new List<string>();
            renderActive = true; renderCancel = false; renderFrame = 0; renderFrames = n; renderStarted = DateTime.UtcNow; renderOut = outp;
            try
            {
                string venc = mode == "lossless"
                    ? "-c:v ffv1 -level 3 -coder 1 -context 0 -g 1 -slices 24 -slicecrc 1 -threads " + Math.Max(2, Math.Min(16, Environment.ProcessorCount))
                    : (codec == "av1" ? "-c:v libsvtav1 -preset " + preset + " -crf " + crf + " -pix_fmt yuv420p10le"
                      : codec == "hevc" ? "-c:v libx265 -preset " + preset + " -crf " + crf + " -pix_fmt yuv420p -tag:v hvc1 -x265-params log-level=error"
                      : "-c:v libx264 -preset " + preset + " -crf " + crf + " -pix_fmt yuv420p") + " -movflags +faststart";
                string vf = "vflip" + (denoise == "light" ? ",hqdn3d=2:1.5:3:2.25" : denoise == "strong" ? ",hqdn3d=6:4.5:9:6.75" : "");
                var psi = new ProcessStartInfo(ff, string.Join(" ", new[] {
                    "-y -hide_banner -loglevel error",
                    "-f rawvideo -pix_fmt rgb24 -s " + W + "x" + H + " -r " + fps + " -i -",
                    string.IsNullOrEmpty(audio) ? "" : "-i \"" + audio + "\" -map 0:v -map 1:a -c:a copy",
                    "-vf " + vf + " " + venc,
                    "\"" + outp + "\"" }))
                { UseShellExecute = false, RedirectStandardInput = true, RedirectStandardError = true, RedirectStandardOutput = true, CreateNoWindow = true };
                psi.EnvironmentVariables["SVT_LOG"] = "1";   // SVT-AV1: errors only (it prints its banner otherwise)
                proc = Process.Start(psi);
                proc.ErrorDataReceived += (s, e) => { if (e.Data != null) lock (stderr) { if (stderr.Length < 4000) stderr.AppendLine(e.Data); } };
                proc.BeginErrorReadLine();
                proc.OutputDataReceived += (s, e) => { };
                proc.BeginOutputReadLine();
                var stdin = proc.StandardInput.BaseStream;
                writer = new Thread(() =>
                {
                    try { foreach (var f in queue.GetConsumingEnumerable()) stdin.Write(f, 0, f.Length); stdin.Flush(); }
                    catch (Exception e) { writeErr = e.Message; }
                    finally { try { stdin.Close(); } catch { } }
                }) { IsBackground = true, Name = "VfxBridge render writer" };
                writer.Start();

                QualitySettings.vSyncCount = 0; Application.targetFrameRate = -1;
                hidden = HideUI();
                rt = cams ? NewTarget(W, H) : new RenderTexture(W, H, 0, RenderTextureFormat.ARGB32);
                tex = new Texture2D(W, H, TextureFormat.RGB24, false);
                ourMove = true;
                if (cams)
                {
                    yield return MoveDrawn(g0);
                    yield return new WaitForEndOfFrame();
                    if (HomOn()) { yield return HomPreroll(ed, path, g0, step, rt, v => homNote = v); rendered0 = true; }   // ends with frame 0 in rt
                }
                else Pacl2.Move(g0);
                const double Tol = 1e-4;
                for (int k = 0; k < n; k++)
                {
                    double t = g0 + k * step;
                    // wait until PACL2 has drawn exactly t (usually the very next frame)
                    int f = 0;
                    while (true)
                    {
                        yield return null; f++;
                        if (renderCancel) break;
                        if (scnEditor.instance != ed || ADOBase.levelPath != path) throw new BridgeError("level_changed", "렌더 도중 레벨이 바뀌었거나 편집기를 나감", 409);
                        double c = Pacl2.CenterSec(), dr = Pacl2.DrawnSec();
                        bool at = Math.Abs(c - t) < Tol && (double.IsNaN(dr) || Math.Abs(dr - t) < Tol);
                        if (at && Pacl2.Pending() == null) { maxErr = Math.Max(maxErr, double.IsNaN(dr) ? Math.Abs(c - t) : Math.Abs(dr - t)); break; }
                        if (Math.Abs(c - t) >= Tol && f % 30 == 0) Pacl2.Move(t);
                        if (f > 600) { unconfirmed++; break; }   // ~a few seconds: take it anyway and report
                    }
                    waitFrames += f;
                    if (renderCancel) { cancelled = true; break; }
                    yield return new WaitForEndOfFrame();
                    var g = Stopwatch.StartNew();
                    var shot = cams ? null : ScreenCapture.CaptureScreenshotAsTexture(ss);
                    var prev = RenderTexture.active;
                    try
                    {
                        if (cams) { if (!(k == 0 && rendered0)) RenderCams(rt); }   // no clear in between: HoM keeps building up
                        else Graphics.Blit(shot, rt);
                        RenderTexture.active = rt;
                        tex.ReadPixels(new Rect(0, 0, W, H), 0, 0, false);
                        tex.Apply(false);
                    }
                    finally { RenderTexture.active = prev; if (shot != null) UnityEngine.Object.Destroy(shot); }
                    var bytes = tex.GetRawTextureData();   // a fresh copy each time
                    grabMs += g.Elapsed.TotalMilliseconds;
                    if (k == 0) loop.Restart();
                    if (dump.Contains(k))
                    {
                        string df = outp + ".frame" + k + ".rgb"; int row = W * 3; var src = bytes; dumped.Add(df);
                        ThreadPool.QueueUserWorkItem(_ => { var o = new byte[src.Length]; for (int y = 0; y < H; y++) Buffer.BlockCopy(src, (H - 1 - y) * row, o, y * row, row); File.WriteAllBytes(df, o); });
                    }
                    if (k + 1 < n) Pacl2.Move(g0 + (k + 1) * step);   // PACL2 draws it during the next frame
                    while (!queue.TryAdd(bytes))
                    {
                        if (writeErr != null || proc.HasExited) break;
                        yield return null;   // ffmpeg is behind: let it catch up
                    }
                    if (writeErr != null || proc.HasExited) { lock (stderr) throw new BridgeError("ffmpeg_failed", "ffmpeg가 멈춤: " + (writeErr ?? "") + " " + stderr, 500); }
                    done = k + 1; renderFrame = done;
                }
                loop.Stop();
            }
            finally
            {
                // put everything back, whatever happened
                queue.CompleteAdding();
                Restore(hidden);
                QualitySettings.vSyncCount = vsync0; Application.targetFrameRate = target0;
                if (rt != null) { rt.Release(); UnityEngine.Object.Destroy(rt); }
                if (tex != null) UnityEngine.Object.Destroy(tex);
                renderActive = false;
                if (renderCancel || done < n) { cancelled = true; }
                if (cancelled && proc != null) { try { if (!proc.HasExited) { writer?.Join(2000); if (!proc.WaitForExit(3000)) proc.Kill(); } } catch { } try { File.Delete(outp); } catch { } foreach (var d in dumped) try { File.Delete(d); } catch { } }
            }
            // let ffmpeg finish the file (on its own thread; the game keeps running)
            var encodeWait = Stopwatch.StartNew();
            while (writer.IsAlive || !proc.HasExited) { yield return null; if (encodeWait.Elapsed.TotalSeconds > 300) { try { proc.Kill(); } catch { } throw new BridgeError("ffmpeg_failed", "ffmpeg가 5분 안에 끝나지 않음", 500); } }
            string err; lock (stderr) err = stderr.ToString().Trim();
            yield return SeekTo(ed, before, null);
            if (cancelled) throw new BridgeError("cancelled", "렌더를 취소함 (" + done + "/" + n + "프레임에서 멈춤, 파일은 지움)", 409);
            if (proc.ExitCode != 0 || !File.Exists(outp)) throw new BridgeError("ffmpeg_failed", "ffmpeg 오류(코드 " + proc.ExitCode + "): " + err, 500);
            double secs = clock.Elapsed.TotalSeconds;
            long bytesOut = 0; try { bytesOut = new FileInfo(outp).Length; } catch { }
            set(new J().B("ok", true).S("out", outp).S("mode", mode).S("codec", codec).N("crf", mode == "lossless" ? -1 : crf).S("preset", mode == "lossless" ? null : preset).S("denoise", denoise).N("bytes", bytesOut).B("audio", !string.IsNullOrEmpty(audio)).N("frames", done).N("fps", fps).N("width", W).N("height", H).N("superSize", cams ? 1 : ss).S("capture", cams ? "cameras" : "screen").S("warning", homNote)
                .N("pitch", pitch).N("game0", g0).N("step", step).N("gameEnd", g0 + done * step).N("seconds", Math.Round(secs, 2))
                .N("renderFps", Math.Round(done / Math.Max(0.001, secs), 2)).N("loopSeconds", Math.Round(loop.Elapsed.TotalSeconds, 3)).N("encodeWaitSeconds", Math.Round(encodeWait.Elapsed.TotalSeconds, 2))
                .N("avgGrabMs", Math.Round(grabMs / Math.Max(1, done), 2)).N("avgWaitFrames", Math.Round(waitFrames / Math.Max(1, done), 2))
                .N("unconfirmed", unconfirmed).N("maxDrawErrMs", Math.Round(maxErr * 1000, 4)).S("ffmpegLog", err == "" ? null : err).ToString());
        }
    }
}
