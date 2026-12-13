// events_info (0.2.0): the running game's level event definitions as JSON, for comparing our field dictionaries
// (editor/src/data/refdict.json, pacl2.json) with the game after a game or PACL2 update (editor/tools/events-diff.mjs).
//   Read only and fixed: it reads GCS.levelEventsInfo / GCS.settingsInfo (name → LevelEventInfo → propertiesInfo) and
//   writes a fixed set of members per property. It takes no member names, type names or method names from the request
//   and calls nothing in the game; members it cannot find (a game update renamed them) are left out, never guessed.
//   The answer is game data: tools save it under work/ (not in git, not published).
// Selection (status): scnEditor.selectedFloors (scrFloor.seqID), read the same way.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Reflection;
using System.Text;
using UnityEngine;

namespace VfxBridge
{
    public partial class Runner
    {
        static readonly CultureInfo ICI = CultureInfo.InvariantCulture;
        const BindingFlags PUB = BindingFlags.Public | BindingFlags.Instance;

        // ------------------------------------------------------------------ selected tiles (status)
        /// tile numbers selected in the editor (sorted), or null when the list cannot be read
        static List<int> SelectedTiles(scnEditor ed)
        {
            var f = typeof(scnEditor).GetField("selectedFloors", PUB);
            if (!(f?.GetValue(ed) is IEnumerable list)) return null;
            var o = new List<int>();
            foreach (var x in list)
            {
                if (x == null) continue;
                var sf = x.GetType().GetField("seqID", PUB);
                if (sf != null && sf.GetValue(x) is int i) o.Add(i);
            }
            o.Sort();
            return o;
        }
        /// {count, first, last, contiguous, tiles (up to 200)}
        static string SelectionJson(List<int> t)
        {
            var j = new J().N("count", t.Count);
            if (t.Count > 0)
            {
                bool run = t.Last() - t[0] == t.Count - 1 && t.Distinct().Count() == t.Count;
                j.N("first", t[0]).N("last", t.Last()).B("contiguous", run);
                j.Raw("tiles", J.Nums(t.Take(200).Select(x => (double)x)));
                if (t.Count > 200) j.B("truncated", true);
            }
            return j.ToString();
        }

        // ------------------------------------------------------------------ events_info
        string EventsInfo()
        {
            var gcs = typeof(scnEditor).Assembly.GetType("GCS");
            if (gcs == null) throw new BridgeError("game_changed", "게임에서 GCS 를 찾지 못함 (게임 업데이트로 바뀜?)", 500);
            var ev = gcs.GetField("levelEventsInfo", BindingFlags.Public | BindingFlags.Static)?.GetValue(null) as IDictionary;
            var st = gcs.GetField("settingsInfo", BindingFlags.Public | BindingFlags.Static)?.GetValue(null) as IDictionary;
            if (ev == null) throw new BridgeError("not_ready", "게임이 아직 이벤트 정의를 읽지 않음 (GCS.levelEventsInfo 없음; 편집기를 한 번 연 뒤 다시)", 409);
            var j = new J().B("ok", true).S("bridge", Main.Version).S("game", Application.version).S("unity", Application.unityVersion)
                .S("pacl2", Pacl2.Version).B("pacl2Active", Pacl2.ModActive()).S("taken", DateTime.UtcNow.ToString("o", ICI));
            var skipped = new SortedSet<string>();
            j.Raw("events", InfoMap(ev, skipped));
            if (st != null) j.Raw("settings", InfoMap(st, skipped));
            if (skipped.Count > 0) j.Raw("missingMembers", J.Arr(skipped.Select(s => { var b = new StringBuilder(); J.Str(b, s); return b.ToString(); })));
            return j.ToString();
        }

        /// name → { type, typeId, isDecoration, pro, categories, fields: { name → {...} } }
        static string InfoMap(IDictionary d, SortedSet<string> skipped)
        {
            var sb = new StringBuilder("{"); bool first = true;
            foreach (var key in d.Keys.Cast<object>().Select(k => k?.ToString()).Where(k => k != null).OrderBy(k => k, StringComparer.Ordinal))
            {
                var info = d[key];
                if (info == null) continue;
                if (!first) sb.Append(','); first = false;
                J.Str(sb, key); sb.Append(':');
                var e = new J();
                var t = Member(info, "type", skipped, "LevelEventInfo");
                if (t != null) { e.S("type", t.ToString()); try { e.N("typeId", Convert.ToInt64(t, ICI)); } catch { } }
                foreach (var b in new[] { "isDecoration", "pro", "taroDLC" }) if (Member(info, b, skipped, "LevelEventInfo") is bool v && v) e.B(b, true);
                if (Member(info, "executionTime", skipped, "LevelEventInfo") is object x) e.S("executionTime", x.ToString());
                if (Member(info, "categories", skipped, "LevelEventInfo") is IEnumerable cats) e.Raw("categories", Strs(cats));
                var props = Member(info, "propertiesInfo", skipped, "LevelEventInfo") as IDictionary;
                if (props != null) e.Raw("fields", Fields(props, skipped));
                sb.Append(e.ToString());
            }
            return sb.Append('}').ToString();
        }

        /// field name → { type, order, default, min, max, enum, enumType, unit, ... } in the order the game lists them
        static string Fields(IDictionary props, SortedSet<string> skipped)
        {
            var rows = new List<KeyValuePair<string, object>>();
            foreach (DictionaryEntry de in props) if (de.Key != null && de.Value != null) rows.Add(new KeyValuePair<string, object>(de.Key.ToString(), de.Value));
            var sb = new StringBuilder("{"); bool first = true;
            foreach (var kv in rows)
            {
                var p = kv.Value;
                if (!first) sb.Append(','); first = false;
                J.Str(sb, kv.Key); sb.Append(':');
                var f = new J();
                var type = Member(p, "type", skipped, "PropertyInfo")?.ToString();
                f.S("type", type);
                if (Member(p, "order", skipped, "PropertyInfo") is int ord && ord != 0) f.N("order", ord);
                f.Raw("default", Val(Member(p, "value_default", skipped, "PropertyInfo")));
                switch (type)
                {
                    case "Int":
                        if (Member(p, "int_min", skipped, "PropertyInfo") is int a && a != int.MinValue) f.N("min", a);
                        if (Member(p, "int_max", skipped, "PropertyInfo") is int b && b != int.MaxValue) f.N("max", b);
                        break;
                    case "Float":
                        if (Member(p, "float_min", skipped, "PropertyInfo") is float c && !float.IsInfinity(c)) f.N("min", c);
                        if (Member(p, "float_max", skipped, "PropertyInfo") is float dd && !float.IsInfinity(dd)) f.N("max", dd);
                        break;
                    case "Vector2":
                        if (Member(p, "minVec", skipped, "PropertyInfo") is Vector2 v0) f.Raw("min", Vec(v0));
                        if (Member(p, "maxVec", skipped, "PropertyInfo") is Vector2 v1) f.Raw("max", Vec(v1));
                        break;
                    case "String": case "LongString":
                        if (Member(p, "string_maxLength", skipped, "PropertyInfo") is int ml && ml > 0) f.N("maxLength", ml);
                        break;
                    case "Color":
                        if (Member(p, "color_usesAlpha", skipped, "PropertyInfo") is bool ua) f.B("alpha", ua);
                        break;
                    case "File":
                        if (Member(p, "fileType", skipped, "PropertyInfo") is object ft) f.S("fileType", ft.ToString());
                        break;
                }
                if (Member(p, "enumType", skipped, "PropertyInfo") is Type et && et.IsEnum)
                {
                    f.S("enumType", et.Name);
                    f.Raw("enum", Strs(Enum.GetNames(et)));
                    if (Member(p, "enumExceptions", skipped, "PropertyInfo") is IEnumerable ex) { var s = Strs(ex); if (s != "[]") f.Raw("enumExceptions", s); }
                }
                else if (Member(p, "enumTypeString", skipped, "PropertyInfo") is string ets && ets.Length > 0) f.S("enumType", ets);
                if (Member(p, "unit", skipped, "PropertyInfo") is string u && u.Length > 0) f.S("unit", u);
                // flags only when they differ from the usual value: encode false = not written to the level file (editor-only
                // or a mod's virtual field, e.g. a duration in degrees next to the one in beats)
                foreach (var bn in new[] { "pro", "canBeDisabled", "invisible", "required", "affectsFloors" })
                    if (Member(p, bn, skipped, "PropertyInfo") is bool bv && bv) f.B(bn, true);
                if (Member(p, "encode", skipped, "PropertyInfo") is bool enc && !enc) f.B("encode", false);
                sb.Append(f.ToString());
            }
            return sb.Append('}').ToString();
        }

        /// a public instance field or property by a fixed name; a name the game no longer has is noted, not guessed
        static object Member(object o, string name, SortedSet<string> skipped, string owner)
        {
            var t = o.GetType();
            var f = t.GetField(name, PUB);
            if (f != null) { try { return f.GetValue(o); } catch { return null; } }
            var p = t.GetProperty(name, PUB);
            if (p != null && p.GetIndexParameters().Length == 0) { try { return p.GetValue(o, null); } catch { return null; } }
            skipped.Add(owner + "." + name);
            return null;
        }

        static string Vec(Vector2 v) => "[" + J.Num(v.x) + "," + J.Num(v.y) + "]";
        static string Strs(IEnumerable xs)
        {
            var sb = new StringBuilder("["); bool first = true;
            foreach (var x in xs) { if (!first) sb.Append(','); first = false; J.Str(sb, x?.ToString()); }
            return sb.Append(']').ToString();
        }
        /// a default value as JSON: numbers, bools, strings, enums (name), Vector2, Color (hex), lists of those
        static string Val(object v, int depth = 0)
        {
            switch (v)
            {
                case null: return "null";
                case bool b: return b ? "true" : "false";
                case string s: { var sb = new StringBuilder(); J.Str(sb, s); return sb.ToString(); }
                case Enum e: { var sb = new StringBuilder(); J.Str(sb, e.ToString()); return sb.ToString(); }
                case int i: return i.ToString(ICI);
                case long l: return l.ToString(ICI);
                case float f: return J.Num(f);
                case double d: return J.Num(d);
                case Vector2 v2: return Vec(v2);
                case Vector3 v3: return "[" + J.Num(v3.x) + "," + J.Num(v3.y) + "," + J.Num(v3.z) + "]";
                case Color c: { var sb = new StringBuilder(); J.Str(sb, ColorUtility.ToHtmlStringRGBA(c).ToLowerInvariant()); return sb.ToString(); }
            }
            var vt = v.GetType();
            if (depth < 2 && vt.IsGenericType && vt.Name.StartsWith("Tuple`", StringComparison.Ordinal))   // FloatPair = Tuple<float, float>
            {
                var parts = new List<string>();
                for (int i = 1; i <= 7; i++) { var ip = vt.GetProperty("Item" + i); if (ip == null) break; parts.Add(Val(ip.GetValue(v, null), depth + 1)); }
                return J.Arr(parts);
            }
            if (depth < 2 && v is IEnumerable en) { var parts = new List<string>(); foreach (var x in en) { parts.Add(Val(x, depth + 1)); if (parts.Count >= 64) break; } return J.Arr(parts); }
            if (v.GetType().IsPrimitive) { try { return J.Num(Convert.ToDouble(v, ICI)); } catch { } }
            { var sb = new StringBuilder(); J.Str(sb, v.GetType().Name); return "{\"_type\":" + sb + "}"; }
        }
    }
}
