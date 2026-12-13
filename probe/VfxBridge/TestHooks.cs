// Test-only commands for editor/mcp/test-game.mjs: they act out what a person would do in the game (click the PACL2
// timeline button, drag the timeline with the mouse, edit the level, play, leave the editor) so the bridge's handling
// of those situations can be tested without anyone touching the game.
//
// They only answer while the file  <mod folder>/test-mode.on  exists (the test script creates it and deletes it at the
// end). Otherwise they are refused like an unknown command. Nothing here writes files; the game itself may write its
// own "backup.adofai" next to the open level after test_edit (the editor's autosave of unsaved changes), which is why
// tests only use copies of levels.
//
// The human paths go through Unity's EventSystem exactly like real input: the pointer events are sent with
// ExecuteEvents to the object that a raycast at that screen position hits, so PACL2 receives OnPointerDown / Move / Up
// (or the UI Button's click) the same way as from a mouse.
using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using UnityEngine;
using UnityEngine.EventSystems;

namespace VfxBridge
{
    public partial class Runner
    {
        static string TestFlagFile => Path.Combine(Main.mod.Path, "test-mode.on");
        static bool TestMode { get { try { return File.Exists(TestFlagFile); } catch { return false; } } }
        string testDrag = "null";   // JSON of the last scheduled drag (shown in status while test mode is on)

        IEnumerator TestDispatch(Job j, Action<string> set)
        {
            if (!TestMode) throw new BridgeError("unknown_command", "알 수 없는 명령: " + j.Cmd + " (시험 명령은 test-mode.on이 있을 때만)", 404);
            switch (j.Cmd)
            {
                case "test_timeline_click": return TestTimelineClick(set);
                case "test_edit": return TestEdit(j.Q, set);
                case "test_select": return TestSelect(j.Q, set);
                case "test_play": return TestPlay(j.Q, set);
                case "test_scene": return TestScene(j.Q, set);
                case "test_drag": return TestDrag(j.Q, set);
                case "test_audioclock": return TestAudioClock(set);
                default: throw new BridgeError("unknown_command", "알 수 없는 시험 명령: " + j.Cmd, 404);
            }
        }

        static PointerEventData Pointer(Vector2 screen)
        {
            var es = EventSystem.current;
            if (es == null) throw new BridgeError("test_failed", "EventSystem이 없음", 500);
            return new PointerEventData(es) { position = screen, pressPosition = screen, button = PointerEventData.InputButton.Left, pointerId = -1, clickCount = 1 };
        }
        /// what a mouse at this screen point would hit first (the topmost UI object), or null
        static GameObject HitAt(Vector2 screen)
        {
            var hits = new List<RaycastResult>();
            EventSystem.current.RaycastAll(Pointer(screen), hits);
            return hits.Count > 0 ? hits[0].gameObject : null;
        }
        static string HitList(Vector2 screen)
        {
            var hits = new List<RaycastResult>();
            EventSystem.current.RaycastAll(Pointer(screen), hits);
            return string.Join(" | ", hits.Take(6).Select(h => NameOf(h.gameObject) + "(alpha " + AlphaOf(h.gameObject).ToString("0.##", IC) + ")"));
        }
        static float AlphaOf(GameObject g) { float a = 1; foreach (var cg in g.GetComponentsInParent<CanvasGroup>()) a *= cg.alpha; return a; }
        static Vector2 ScreenCenter(RectTransform rt)
        {
            var c = new Vector3[4]; rt.GetWorldCorners(c);
            var canvas = rt.GetComponentInParent<Canvas>();
            Camera cam = canvas != null && canvas.renderMode != RenderMode.ScreenSpaceOverlay ? canvas.worldCamera : null;
            var a = RectTransformUtility.WorldToScreenPoint(cam, c[0]); var b = RectTransformUtility.WorldToScreenPoint(cam, c[2]);
            return (a + b) / 2;
        }
        static string NameOf(GameObject g) { var s = g.name; var t = g.transform.parent; for (int i = 0; t != null && i < 3; i++, t = t.parent) s = t.name + "/" + s; return s; }

        /// a mouse click on PACL2's timeline on/off button
        IEnumerator TestTimelineClick(Action<string> set)
        {
            var ed = Editor();
            bool before = Pacl2.TimelineOn();
            var tb = Pacl2.FindType("PACL2.UI.PACL2TimelineButton");
            if (tb == null) throw new BridgeError("test_failed", "PACL2TimelineButton 형을 찾지 못함", 500);
            var btn = UnityEngine.Object.FindObjectsByType(tb, FindObjectsInactive.Exclude, FindObjectsSortMode.None).Cast<Component>().FirstOrDefault();
            if (btn == null) throw new BridgeError("test_failed", "화면에 PACL2 타임라인 버튼이 없음", 500);
            CloseUmm();   // an open UMM window puts a click blocker over the whole screen (a person would close it first)
            yield return Frames(2);
            // a person clicks somewhere on the button where nothing else is on top: try points across the button
            var rt = (RectTransform)btn.transform; var corners = new Vector3[4]; rt.GetWorldCorners(corners);
            Vector2 at = ScreenCenter(rt); GameObject hit = null, target = null;
            for (int gy = 1; gy <= 5 && target == null; gy++)
                for (int gx = 1; gx <= 5 && target == null; gx++)
                {
                    var pt = new Vector2(Mathf.Lerp(corners[0].x, corners[2].x, gx / 6f), Mathf.Lerp(corners[0].y, corners[2].y, gy / 6f));
                    var h = HitAt(pt); var t = h != null ? ExecuteEvents.GetEventHandler<IPointerClickHandler>(h) : null;
                    if (t != null && (t == btn.gameObject || t.transform.IsChildOf(btn.transform) || btn.transform.IsChildOf(t.transform))) { at = pt; hit = h; target = t; }
                }
            string how;
            if (target != null)
            {
                var p = Pointer(at); p.pointerPress = target; p.rawPointerPress = hit;
                ExecuteEvents.Execute(target, p, ExecuteEvents.pointerDownHandler);
                ExecuteEvents.Execute(target, p, ExecuteEvents.pointerUpHandler);
                ExecuteEvents.Execute(target, p, ExecuteEvents.pointerClickHandler);
                how = "pointer click at screen (" + at.x.ToString("0", IC) + "," + at.y.ToString("0", IC) + ") on " + NameOf(target);
            }
            else
            {
                // the button is covered or has no click handler: press it the way its own click handler would
                ExecuteEvents.Execute(btn.gameObject, Pointer(at), ExecuteEvents.pointerClickHandler);
                how = "button covered at (" + at.x.ToString("0", IC) + "," + at.y.ToString("0", IC) + ") screen " + Screen.width + "x" + Screen.height + ", hits: " + HitList(at) + "; clicked the button object directly";
            }
            yield return Wait(0.8f);
            set(new J().B("ok", true).B("before", before).B("after", Pacl2.TimelineOn()).S("how", how).ToString());
        }

        /// a real edit through the editor: select one tile and add an event to it (like the event picker)
        IEnumerator TestEdit(Dictionary<string, string> q, Action<string> set)
        {
            var ed = Editor();
            int tile = 1; string v; if (q.TryGetValue("tile", out v)) int.TryParse(v, out tile);
            tile = Math.Max(1, Math.Min(ed.floors.Count - 1, tile));
            bool before = Unsaved(ed); int n0 = ed.events.Count;
            ed.SelectFloor(ed.floors[tile], false);
            yield return Frames(2);
            ed.AddEventAtSelected(ADOFAI.LevelEventType.Flash);
            yield return Frames(2);
            int n1 = ed.events.Count;
            try { ed.DeselectFloors(); } catch { }
            yield return Frames(1);
            set(new J().B("ok", true).N("tile", tile).B("unsavedBefore", before).B("unsavedAfter", Unsaved(ed)).N("eventsBefore", n0).N("eventsAfter", n1).ToString());
        }

        /// select tiles like a click (from=N) or a shift-click range (from=N&to=M); none=1 clears the selection.
        /// The selection stays (status.selection shows it); nothing in the level changes.
        IEnumerator TestSelect(Dictionary<string, string> q, Action<string> set)
        {
            var ed = Editor();
            int last = ed.floors.Count - 1, a = 0, b = -1; string v;
            if (Flag(q, "none")) ed.DeselectFloors();
            else
            {
                if (q.TryGetValue("from", out v)) int.TryParse(v, out a);
                b = a; if (q.TryGetValue("to", out v)) int.TryParse(v, out b);
                a = Math.Max(0, Math.Min(last, a)); b = Math.Max(0, Math.Min(last, b));
                if (a == b) ed.SelectFloor(ed.floors[a], false);
                else ed.MultiSelectFloors(ed.floors[Math.Min(a, b)], ed.floors[Math.Max(a, b)], true);
            }
            yield return Frames(2);
            var sel = SelectedTiles(ed);
            set(new J().B("ok", true).Raw("selection", sel == null ? "null" : SelectionJson(sel)).B("unsaved", Unsaved(ed)).ToString());
        }

        /// start (on=1) or stop (on=0) playback in the editor, like pressing Space / Esc
        IEnumerator TestPlay(Dictionary<string, string> q, Action<string> set)
        {
            var ed = scnEditor.instance;
            if (ed == null) throw new BridgeError("not_editor", "편집기가 아님", 409);
            bool on = !q.ContainsKey("on") || Flag(q, "on");
            if (on && !ed.playMode) { ed.SelectFloor(ed.floors[0], false); yield return null; ed.Play(); }
            if (!on && ed.playMode) ed.SwitchToEditMode();
            float t0 = Time.realtimeSinceStartup;
            while (ed.playMode != on && Time.realtimeSinceStartup - t0 < 5) yield return null;
            yield return Wait(0.5f);
            set(new J().B("ok", true).B("playMode", ed.playMode).ToString());
        }

        /// play from tile 0 and sample the song's own playback position (AudioSource.time, song-file seconds) against the
        /// game clock (songposition_minusi) for a few seconds: shows how song-file time and game time pair up
        IEnumerator TestAudioClock(Action<string> set)
        {
            var ed = Editor();
            var diffs = new List<double>(); double pitch = 1, calib = 0, addoffset = 0, firstG = double.NaN, lastG = double.NaN;
            bool auto0 = RDC.auto;
            try
            {
                ed.SelectFloor(ed.floors[0], false); yield return null;
                RDC.auto = true;   // autoplay, or the run stops at the first missed tile
                ed.Play();
                float t0 = Time.realtimeSinceStartup;
                float next = 0;
                while (Time.realtimeSinceStartup - t0 < 20f && diffs.Count < 120)
                {
                    yield return null;
                    RDC.auto = true;
                    if (Time.realtimeSinceStartup < next) continue;
                    var c = scrConductor.instance;
                    if (c == null || !c.hasSongStarted || c.song == null || !c.song.isPlaying || c.song.clip == null) continue;
                    double a = (double)c.song.timeSamples / c.song.clip.frequency, g = c.songposition_minusi;
                    if (g < 2) continue;   // let the clocks settle after the start
                    next = Time.realtimeSinceStartup + 0.05f;
                    if (double.IsNaN(firstG)) firstG = g; lastG = g;
                    diffs.Add(a - g); pitch = c.song.pitch; calib = scrConductor.calibration_i; addoffset = c.addoffset;
                }
            }
            finally { RDC.auto = auto0; try { if (ed.playMode) ed.SwitchToEditMode(); } catch { } }
            yield return Wait(1f);
            if (diffs.Count == 0) throw new BridgeError("test_failed", "곡이 재생되지 않음", 500);
            diffs.Sort();
            double med = diffs[diffs.Count / 2], lo = diffs[diffs.Count / 10], hi = diffs[diffs.Count * 9 / 10];
            set(new J().B("ok", true).N("samples", diffs.Count).N("songMinusGameMedian", med).N("p10", lo).N("p90", hi)
                .N("pitch", pitch).N("calibration_i", calib).N("addoffset", addoffset).N("gameFrom", firstG).N("gameTo", lastG).ToString());
        }

        /// leave the editor: name=menu (main menu / level select) or name=game&path=<level> (play the level in the game)
        IEnumerator TestScene(Dictionary<string, string> q, Action<string> set)
        {
            string name; q.TryGetValue("name", out name);
            var from = UnityEngine.SceneManagement.SceneManager.GetActiveScene().name;
            if (name == "menu") ADOBase.GoToLevelSelect();
            else if (name == "game")
            {
                string p; if (!q.TryGetValue("path", out p) || !File.Exists(p)) throw new BridgeError("bad_args", "path=(있는 레벨 파일)이 필요함");
                if (scnEditor.instance != null && Unsaved(scnEditor.instance)) throw new BridgeError("unsaved", "저장 안 한 변경이 있어 편집기를 나가지 않음", 409);
                scrController.instance.LoadCustomLevel(p);
            }
            else throw new BridgeError("bad_args", "name=menu 또는 name=game");
            float t0 = Time.realtimeSinceStartup;
            while (UnityEngine.SceneManagement.SceneManager.GetActiveScene().name == from && Time.realtimeSinceStartup - t0 < 30) yield return null;
            yield return Wait(3f);
            set(new J().B("ok", true).S("from", from).S("scene", UnityEngine.SceneManagement.SceneManager.GetActiveScene().name).ToString());
        }

        /// schedule a mouse drag on the PACL2 timeline. It runs after this command has finished and the bridge's quiet
        /// time after its own commands is over, so the bridge sees it as a person's move. dx = screen pixels (negative =
        /// drag left = later in the song). The outcome shows up in status.test.drag.
        IEnumerator TestDrag(Dictionary<string, string> q, Action<string> set)
        {
            Editor();
            float dx = -240; string v; if (q.TryGetValue("dx", out v)) float.TryParse(v, System.Globalization.NumberStyles.Float, IC, out dx);
            int id = UnityEngine.Random.Range(1, 1 << 30);
            testDrag = new J().N("id", id).S("state", "scheduled").ToString();
            StartCoroutine(DoDrag(id, dx));
            yield return null;
            set(new J().B("ok", true).N("id", id).S("state", "scheduled").ToString());
        }

        IEnumerator DoDrag(int id, float dx)
        {
            // wait until no command runs and the post-command quiet time has passed (like a person acting later)
            while (current != null || Time.realtimeSinceStartup < quietUntil + 0.3f) yield return null;
            var r = new J().N("id", id);
            try
            {
                var h = (Component)Pacl2.Handler();
                var panel = Pacl2.Get(h, "panel") as RectTransform;
                if (panel == null) throw new BridgeError("test_failed", "PACL2 타임라인 패널을 찾지 못함", 500);
                double before = Pacl2.CenterSec();
                var start = ScreenCenter(panel);
                var hit = HitAt(start);
                var down = hit != null ? ExecuteEvents.GetEventHandler<IPointerDownHandler>(hit) : null;
                r.N("before", before).S("hit", hit != null ? NameOf(hit) : null).S("receiver", down != null ? NameOf(down) : null);
                if (down == null || down.GetComponent(h.GetType()) == null) { r.S("state", "blocked: the timeline panel is not what the mouse would hit there"); testDrag = r.ToString(); yield break; }
                testDrag = new J().N("id", id).S("state", "dragging").ToString();
                StartCoroutine(Drag(id, r, h.gameObject, hit, start, dx, before));
            }
            catch (Exception e) { r.S("state", "failed: " + (e.InnerException ?? e).Message); testDrag = r.ToString(); }
        }

        IEnumerator Drag(int id, J r, GameObject target, GameObject hit, Vector2 start, float dx, double before)
        {
            var p = Pointer(start); p.pointerPress = target; p.rawPointerPress = hit; p.pointerEnter = target;
            ExecuteEvents.Execute(target, p, ExecuteEvents.pointerDownHandler);
            yield return null;
            const int Steps = 12;
            for (int i = 1; i <= Steps; i++)
            {
                var pos = start + new Vector2(dx * i / Steps, 0);
                p.delta = pos - p.position; p.position = pos;
                ExecuteEvents.Execute(target, p, ExecuteEvents.pointerMoveHandler);
                yield return null;
            }
            ExecuteEvents.Execute(target, p, ExecuteEvents.pointerUpHandler);
            ExecuteEvents.Execute(target, p, ExecuteEvents.pointerClickHandler);   // the input module sends it too; PACL2 ignores it after a drag
            yield return Frames(3);
            double after = double.NaN; try { after = Pacl2.CenterSec(); } catch { }
            r.N("after", after).S("state", "done");
            testDrag = r.ToString();
        }
    }
}
