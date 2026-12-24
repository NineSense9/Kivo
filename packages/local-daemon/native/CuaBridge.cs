using System;
using System.Collections.Generic;
using System.Collections.Specialized;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Forms;

class CuaBridge {
  [StructLayout(LayoutKind.Sequential)]
  struct RECT { public int Left, Top, Right, Bottom; }

  delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

  [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int maxCount);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] static extern IntPtr OpenInputDesktop(uint dwFlags, bool fInherit, uint dwDesiredAccess);
  [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr hDesktop);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] static extern void mouse_event(uint dwFlags, uint dx, uint dy, int dwData, UIntPtr dwExtraInfo);

  const int SW_RESTORE = 9;
  const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
  const uint MOUSEEVENTF_LEFTUP = 0x0004;
  const uint MOUSEEVENTF_WHEEL = 0x0800;

  static bool IsDesktopLocked() {
    IntPtr desk = OpenInputDesktop(0, false, 0x0001);
    if (desk == IntPtr.Zero) return true;
    CloseDesktop(desk);
    return false;
  }

  static IntPtr ParseHwnd(string raw) {
    if (string.IsNullOrWhiteSpace(raw)) return IntPtr.Zero;
    raw = raw.Trim();
    long val;
    if (raw.StartsWith("0x", StringComparison.OrdinalIgnoreCase)) {
      if (!long.TryParse(raw.Substring(2), System.Globalization.NumberStyles.HexNumber, null, out val)) return IntPtr.Zero;
    } else {
      if (!long.TryParse(raw, out val)) return IntPtr.Zero;
    }
    return new IntPtr(val);
  }

  static string FormatHwnd(IntPtr h) {
    return "0x" + h.ToInt64().ToString("x");
  }

  static string GetProcessName(uint pid) {
    try {
      using (var p = Process.GetProcessById((int)pid)) {
        return p.ProcessName + ".exe";
      }
    } catch {
      return "unknown.exe";
    }
  }

  static string GetTitle(IntPtr h) {
    int len = GetWindowTextLength(h);
    if (len <= 0) return "";
    var sb = new StringBuilder(len + 2);
    GetWindowText(h, sb, sb.Capacity);
    return sb.ToString().Trim();
  }

  static bool VerifyWindow(IntPtr h, int expectedPid, out string title, out string procName, out RECT rect) {
    title = "";
    procName = "";
    rect = new RECT();
    if (h == IntPtr.Zero || !IsWindow(h)) return false;
    uint actualPid = 0;
    GetWindowThreadProcessId(h, out actualPid);
    if (expectedPid > 0 && (int)actualPid != expectedPid) return false;
    title = GetTitle(h);
    procName = GetProcessName(actualPid);
    GetWindowRect(h, out rect);
    return true;
  }

  static Dictionary<string, object> ListWindows() {
    bool locked = IsDesktopLocked();
    var items = new List<Dictionary<string, object>>();
    IntPtr fg = GetForegroundWindow();
    if (!locked) {
      EnumWindows((h, lp) => {
        if (!IsWindowVisible(h)) return true;
        string title = GetTitle(h);
        if (string.IsNullOrWhiteSpace(title)) return true;
        RECT r;
        if (!GetWindowRect(h, out r)) return true;
        int w = r.Right - r.Left;
        int hh = r.Bottom - r.Top;
        bool minimized = IsIconic(h);
        if (!minimized && (w < 60 || hh < 40)) return true;
        uint pid = 0;
        GetWindowThreadProcessId(h, out pid);
        string proc = GetProcessName(pid);
        if (proc.Equals("TextInputHost.exe", StringComparison.OrdinalIgnoreCase)) return true;
        items.Add(new Dictionary<string, object> {
          { "hwnd", FormatHwnd(h) },
          { "pid", (int)pid },
          { "processName", proc },
          { "title", title.Length > 160 ? title.Substring(0, 160) : title },
          { "bounds", new Dictionary<string, object> { { "x", r.Left }, { "y", r.Top }, { "width", Math.Max(0, w) }, { "height", Math.Max(0, hh) } } },
          { "isForeground", h == fg },
          { "isMinimized", minimized }
        });
        return items.Count < 80;
      }, IntPtr.Zero);
    }
    items.Sort((a, b) => {
      bool af = (bool)a["isForeground"];
      bool bf = (bool)b["isForeground"];
      if (af != bf) return bf.CompareTo(af);
      return string.Compare((string)a["title"], (string)b["title"], StringComparison.OrdinalIgnoreCase);
    });
    return new Dictionary<string, object> {
      { "ok", true },
      { "desktopLocked", locked },
      { "capturedAt", DateTime.UtcNow.ToString("o") },
      { "windows", items }
    };
  }

  static string ShortControlType(ControlType ct) {
    if (ct == null) return "Custom";
    string s = ct.ProgrammaticName ?? "ControlType.Custom";
    int idx = s.LastIndexOf('.');
    return idx >= 0 ? s.Substring(idx + 1) : s;
  }

  static List<string> DetectPatterns(AutomationElement el) {
    var list = new List<string>();
    try {
      object pat;
      if (el.TryGetCurrentPattern(InvokePattern.Pattern, out pat)) list.Add("invoke");
      if (el.TryGetCurrentPattern(ValuePattern.Pattern, out pat)) list.Add("value");
      if (el.TryGetCurrentPattern(ScrollPattern.Pattern, out pat)) list.Add("scroll");
      if (el.TryGetCurrentPattern(TogglePattern.Pattern, out pat)) list.Add("toggle");
      if (el.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pat)) list.Add("selection");
    } catch {}
    return list;
  }

  static Dictionary<string, object> InspectTree(IntPtr h, int expectedPid, int maxNodes) {
    bool locked = IsDesktopLocked();
    if (locked) {
      return new Dictionary<string, object> { { "ok", false }, { "code", "DESKTOP_LOCKED" }, { "desktopLocked", true }, { "error", "Desktop is locked" } };
    }
    string title, procName;
    RECT wRect;
    if (!VerifyWindow(h, expectedPid, out title, out procName, out wRect)) {
      return new Dictionary<string, object> { { "ok", false }, { "code", "WINDOW_CHANGED" }, { "desktopLocked", false }, { "error", "Target window not found or PID mismatch" } };
    }

    var controls = new List<Dictionary<string, object>>();
    int redactedPasswords = 0;
    int visited = 0;
    int limit = Math.Max(10, Math.Min(160, maxNodes > 0 ? maxNodes : 100));

    try {
      var root = AutomationElement.FromHandle(h);
      var walker = TreeWalker.ControlViewWalker;
      var queue = new Queue<Tuple<AutomationElement, int>>();
      queue.Enqueue(Tuple.Create(root, 0));

      while (queue.Count > 0 && controls.Count < limit && visited < 600) {
        var pair = queue.Dequeue();
        var el = pair.Item1;
        int depth = pair.Item2;
        visited++;

        try {
          bool isPwd = el.Current.IsPassword;
          string ct = ShortControlType(el.Current.ControlType);
          string name = (el.Current.Name ?? "").Trim();
          string aid = (el.Current.AutomationId ?? "").Trim();
          string cls = (el.Current.ClassName ?? "").Trim();
          bool enabled = el.Current.IsEnabled;
          bool focused = el.Current.HasKeyboardFocus;
          Rect b = el.Current.BoundingRectangle;

          if (isPwd) redactedPasswords++;

          string valPreview = null;
          var patterns = DetectPatterns(el);
          if (!isPwd && patterns.Contains("value")) {
            try {
              var vp = (ValuePattern)el.GetCurrentPattern(ValuePattern.Pattern);
              string v = (vp.Current.Value ?? "").Trim();
              if (v.Length > 0) valPreview = v.Length > 120 ? v.Substring(0, 120) : v;
            } catch {}
          }

          bool interesting = depth == 0 || !string.IsNullOrEmpty(name) || !string.IsNullOrEmpty(aid) || patterns.Count > 0 || ct == "Edit" || ct == "Document" || ct == "Button";
          if (interesting && !double.IsInfinity(b.Width) && !double.IsInfinity(b.Height)) {
            var item = new Dictionary<string, object> {
              { "refId", "c-" + (controls.Count + 1) },
              { "controlType", ct },
              { "name", name.Length > 120 ? name.Substring(0, 120) : name },
              { "automationId", aid },
              { "className", cls },
              { "bounds", new Dictionary<string, object> { { "x", (int)b.X }, { "y", (int)b.Y }, { "width", Math.Max(0, (int)b.Width) }, { "height", Math.Max(0, (int)b.Height) } } },
              { "enabled", enabled },
              { "focused", focused },
              { "isPassword", isPwd },
              { "patterns", patterns },
              { "depth", depth }
            };
            if (valPreview != null) item["valuePreview"] = valPreview;
            controls.Add(item);
          }

          if (depth < 6) {
            var child = walker.GetFirstChild(el);
            int childCount = 0;
            while (child != null && childCount < 60) {
              queue.Enqueue(Tuple.Create(child, depth + 1));
              child = walker.GetNextSibling(child);
              childCount++;
            }
          }
        } catch {}
      }
    } catch (Exception ex) {
      return new Dictionary<string, object> {
        { "ok", false },
        { "code", "UIA_FAILED" },
        { "desktopLocked", false },
        { "error", ex.Message }
      };
    }

    return new Dictionary<string, object> {
      { "ok", true },
      { "hwnd", FormatHwnd(h) },
      { "pid", expectedPid },
      { "processName", procName },
      { "title", title },
      { "desktopLocked", false },
      { "capturedAt", DateTime.UtcNow.ToString("o") },
      { "totalNodes", visited },
      { "redactedPasswords", redactedPasswords },
      { "controls", controls }
    };
  }

  static AutomationElement FindControl(AutomationElement root, string targetAid, string targetName, string targetType) {
    var walker = TreeWalker.ControlViewWalker;
    var queue = new Queue<Tuple<AutomationElement, int>>();
    queue.Enqueue(Tuple.Create(root, 0));
    AutomationElement partialMatch = null;
    int visited = 0;

    while (queue.Count > 0 && visited < 700) {
      var pair = queue.Dequeue();
      var el = pair.Item1;
      int depth = pair.Item2;
      visited++;
      try {
        string ct = ShortControlType(el.Current.ControlType);
        string name = (el.Current.Name ?? "").Trim();
        string aid = (el.Current.AutomationId ?? "").Trim();

        bool typeOk = string.IsNullOrEmpty(targetType) || ct.Equals(targetType, StringComparison.OrdinalIgnoreCase)
          || (targetType.Equals("Edit", StringComparison.OrdinalIgnoreCase) && (ct == "Edit" || ct == "Document"));

        if (!string.IsNullOrEmpty(targetAid) && aid.Equals(targetAid, StringComparison.OrdinalIgnoreCase) && typeOk) {
          return el;
        }
        if (!string.IsNullOrEmpty(targetName) && name.Equals(targetName, StringComparison.OrdinalIgnoreCase) && typeOk) {
          return el;
        }
        if (partialMatch == null) {
          if (!string.IsNullOrEmpty(targetName) && name.IndexOf(targetName, StringComparison.OrdinalIgnoreCase) >= 0 && typeOk) {
            partialMatch = el;
          } else if (string.IsNullOrEmpty(targetAid) && string.IsNullOrEmpty(targetName) && !string.IsNullOrEmpty(targetType) && typeOk && depth > 0) {
            partialMatch = el;
          }
        }

        if (depth < 7) {
          var child = walker.GetFirstChild(el);
          int cc = 0;
          while (child != null && cc < 60) {
            queue.Enqueue(Tuple.Create(child, depth + 1));
            child = walker.GetNextSibling(child);
            cc++;
          }
        }
      } catch {}
    }
    return partialMatch;
  }

  static bool FocusWindow(IntPtr h) {
    if (IsIconic(h)) ShowWindow(h, SW_RESTORE);
    SetForegroundWindow(h);
    Thread.Sleep(120);
    return GetForegroundWindow() == h;
  }

  static string MapKeyChord(string raw) {
    string k = (raw ?? "").Trim().ToLowerInvariant();
    if (k == "enter" || k == "return") return "{ENTER}";
    if (k == "ctrl+enter") return "^{ENTER}";
    if (k == "ctrl+a") return "^a";
    if (k == "ctrl+v") return "^v";
    if (k == "ctrl+s") return "^s";
    if (k == "alt+s") return "%s";
    if (k == "escape" || k == "esc") return "{ESC}";
    if (k == "tab") return "{TAB}";
    if (k == "pagedown") return "{PGDN}";
    if (k == "pageup") return "{PGUP}";
    return "";
  }

  static Dictionary<string, object> PerformAction(Dictionary<string, object> req) {
    if (IsDesktopLocked()) {
      return new Dictionary<string, object> { { "ok", false }, { "code", "DESKTOP_LOCKED" }, { "windowIdentityValid", false }, { "error", "Desktop is locked" } };
    }
    IntPtr h = ParseHwnd(req.ContainsKey("hwnd") ? Convert.ToString(req["hwnd"]) : "");
    int expectedPid = req.ContainsKey("pid") ? Convert.ToInt32(req["pid"]) : 0;
    string kind = req.ContainsKey("kind") ? Convert.ToString(req["kind"]) : "";
    string targetAid = req.ContainsKey("targetAutomationId") ? Convert.ToString(req["targetAutomationId"]) : "";
    string targetName = req.ContainsKey("targetName") ? Convert.ToString(req["targetName"]) : "";
    string targetType = req.ContainsKey("targetControlType") ? Convert.ToString(req["targetControlType"]) : "";
    string value = req.ContainsKey("value") ? Convert.ToString(req["value"]) : "";

    string title, procName;
    RECT wRect;
    if (!VerifyWindow(h, expectedPid, out title, out procName, out wRect)) {
      return new Dictionary<string, object> { { "ok", false }, { "code", "WINDOW_CHANGED" }, { "windowIdentityValid", false }, { "error", "Target window disappeared or PID changed" } };
    }

    try {
      var root = AutomationElement.FromHandle(h);
      bool changed = false;
      string summary = "";

      if (kind == "focus") {
        changed = FocusWindow(h);
        summary = changed ? ("已聚焦窗口：" + title) : ("已尝试聚焦窗口：" + title);
      } else if (kind == "read_text") {
        var tree = InspectTree(h, expectedPid, 80);
        var parts = new List<string>();
        if (tree.ContainsKey("controls")) {
          foreach (var c in (List<Dictionary<string, object>>)tree["controls"]) {
            if (c.ContainsKey("isPassword") && (bool)c["isPassword"]) continue;
            string n = c.ContainsKey("name") ? Convert.ToString(c["name"]) : "";
            string vp = c.ContainsKey("valuePreview") ? Convert.ToString(c["valuePreview"]) : "";
            if (!string.IsNullOrEmpty(vp)) parts.Add(vp);
            else if (!string.IsNullOrEmpty(n) && n != title) parts.Add(n);
            if (parts.Count >= 12) break;
          }
        }
        changed = true;
        summary = parts.Count > 0 ? string.Join(" | ", parts) : ("窗口可读文本较少（" + title + "）");
      } else if (kind == "scroll") {
        FocusWindow(h);
        string dir = (value ?? "down").Trim().ToLowerInvariant();
        int delta = (dir == "up" || dir == "pageup") ? 360 : -360;
        int cx = (wRect.Left + wRect.Right) / 2;
        int cy = (wRect.Top + wRect.Bottom) / 2;
        SetCursorPos(cx, cy);
        mouse_event(MOUSEEVENTF_WHEEL, 0, 0, delta, UIntPtr.Zero);
        changed = true;
        summary = "已在授权窗口内滚动（" + dir + "）";
      } else if (kind == "invoke" || kind == "click_control") {
        var el = FindControl(root, targetAid, targetName, targetType);
        if (el == null) {
          return new Dictionary<string, object> { { "ok", false }, { "code", "CONTROL_NOT_FOUND" }, { "windowIdentityValid", true }, { "error", "未在授权窗口内找到目标控件：" + (targetName ?? targetAid ?? targetType) } };
        }
        if (el.Current.IsPassword) {
          return new Dictionary<string, object> { { "ok", false }, { "code", "PASSWORD_FIELD_BLOCKED" }, { "windowIdentityValid", true }, { "error", "禁止对密码输入框执行自动化操作" } };
        }
        object pat;
        if (el.TryGetCurrentPattern(InvokePattern.Pattern, out pat)) {
          ((InvokePattern)pat).Invoke();
          changed = true;
          summary = "已通过 UIA Invoke 触发控件：" + (el.Current.Name ?? targetName);
        } else {
          FocusWindow(h);
          Rect cb = el.Current.BoundingRectangle;
          if (double.IsInfinity(cb.X) || cb.Width <= 0 || cb.Height <= 0) {
            return new Dictionary<string, object> { { "ok", false }, { "code", "CONTROL_NOT_VISIBLE" }, { "windowIdentityValid", true }, { "error", "目标控件无有效可见区域" } };
          }
          int cx = (int)(cb.X + cb.Width / 2);
          int cy = (int)(cb.Y + cb.Height / 2);
          if (cx < wRect.Left || cx > wRect.Right || cy < wRect.Top || cy > wRect.Bottom) {
            return new Dictionary<string, object> { { "ok", false }, { "code", "OUT_OF_WINDOW_BOUNDS" }, { "windowIdentityValid", true }, { "error", "目标控件超出已授权窗口边界，已拦截点击" } };
          }
          SetCursorPos(cx, cy);
          Thread.Sleep(40);
          mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, UIntPtr.Zero);
          Thread.Sleep(25);
          mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, UIntPtr.Zero);
          changed = true;
          summary = "已点击窗口内控件：" + (el.Current.Name ?? targetName);
        }
      } else if (kind == "set_value") {
        var el = FindControl(root, targetAid, targetName, string.IsNullOrEmpty(targetType) ? "Edit" : targetType);
        if (el == null) {
          return new Dictionary<string, object> { { "ok", false }, { "code", "CONTROL_NOT_FOUND" }, { "windowIdentityValid", true }, { "error", "未在授权窗口内找到可编辑控件：" + (targetName ?? targetAid ?? "Edit") } };
        }
        if (el.Current.IsPassword) {
          return new Dictionary<string, object> { { "ok", false }, { "code", "PASSWORD_FIELD_BLOCKED" }, { "windowIdentityValid", true }, { "error", "安全策略禁止向密码框填入文本" } };
        }
        object pat;
        if (el.TryGetCurrentPattern(ValuePattern.Pattern, out pat) && !((ValuePattern)pat).Current.IsReadOnly) {
          ((ValuePattern)pat).SetValue(value ?? "");
          changed = true;
          summary = "已通过 UIA ValuePattern 填入草稿（长度 " + (value ?? "").Length + "）";
        } else {
          FocusWindow(h);
          try { el.SetFocus(); } catch {}
          Thread.Sleep(80);
          Clipboard.SetText(value ?? "", TextDataFormat.UnicodeText);
          SendKeys.SendWait("^v");
          Thread.Sleep(80);
          changed = true;
          summary = "已粘贴草稿到目标编辑区（长度 " + (value ?? "").Length + "）";
        }
      } else if (kind == "send_keys") {
        string mapped = MapKeyChord(value);
        if (string.IsNullOrEmpty(mapped)) {
          return new Dictionary<string, object> { { "ok", false }, { "code", "UNSUPPORTED_KEY" }, { "windowIdentityValid", true }, { "error", "不支持的快捷键：" + value } };
        }
        if (!FocusWindow(h)) {
          return new Dictionary<string, object> { { "ok", false }, { "code", "FOCUS_LOST" }, { "windowIdentityValid", false }, { "error", "未能将授权窗口置于前台，取消按键" } };
        }
        SendKeys.SendWait(mapped);
        changed = true;
        summary = "已向授权窗口发送快捷键：" + value;
      } else if (kind == "attach_file") {
        if (string.IsNullOrWhiteSpace(value) || !File.Exists(value)) {
          return new Dictionary<string, object> { { "ok", false }, { "code", "FILE_NOT_FOUND" }, { "windowIdentityValid", true }, { "error", "附件文件不存在" } };
        }
        string full = Path.GetFullPath(value);
        FocusWindow(h);
        var el = FindControl(root, targetAid, targetName, "Edit");
        if (el != null) { try { el.SetFocus(); } catch {} }
        Thread.Sleep(80);
        var list = new StringCollection();
        list.Add(full);
        Clipboard.SetFileDropList(list);
        SendKeys.SendWait("^v");
        Thread.Sleep(120);
        changed = true;
        summary = "已附加文件到目标窗口草稿：" + Path.GetFileName(full);
      } else {
        return new Dictionary<string, object> { { "ok", false }, { "code", "UNKNOWN_ACTION" }, { "windowIdentityValid", true }, { "error", "未知动作类型：" + kind } };
      }

      // Post-action verification: confirm window identity & unlocked desktop still hold!
      string postTitle, postProc;
      RECT postRect;
      bool validAfter = !IsDesktopLocked() && VerifyWindow(h, expectedPid, out postTitle, out postProc, out postRect);
      return new Dictionary<string, object> {
        { "ok", true },
        { "changed", changed },
        { "windowIdentityValid", validAfter },
        { "summary", summary }
      };
    } catch (Exception ex) {
      return new Dictionary<string, object> {
        { "ok", false },
        { "code", "ACTION_ERROR" },
        { "windowIdentityValid", IsWindow(h) },
        { "error", ex.Message }
      };
    }
  }

  [STAThread]
  static int Main() {
    Console.InputEncoding = Encoding.UTF8;
    Console.OutputEncoding = Encoding.UTF8;
    var ser = new JavaScriptSerializer { MaxJsonLength = 16 * 1024 * 1024 };
    try {
      string raw = Console.In.ReadToEnd();
      var req = string.IsNullOrWhiteSpace(raw)
        ? new Dictionary<string, object>()
        : ser.Deserialize<Dictionary<string, object>>(raw);
      string cmd = req.ContainsKey("command") ? Convert.ToString(req["command"]) : "list_windows";
      Dictionary<string, object> res;
      if (cmd == "list_windows") {
        res = ListWindows();
      } else if (cmd == "inspect_tree") {
        IntPtr h = ParseHwnd(req.ContainsKey("hwnd") ? Convert.ToString(req["hwnd"]) : "");
        int pid = req.ContainsKey("pid") ? Convert.ToInt32(req["pid"]) : 0;
        int maxNodes = req.ContainsKey("maxNodes") ? Convert.ToInt32(req["maxNodes"]) : 100;
        res = InspectTree(h, pid, maxNodes);
      } else if (cmd == "perform_action") {
        res = PerformAction(req);
      } else {
        res = new Dictionary<string, object> { { "ok", false }, { "error", "Unknown command: " + cmd } };
      }
      Console.Out.Write(ser.Serialize(res));
      return 0;
    } catch (Exception ex) {
      Console.Out.Write(ser.Serialize(new Dictionary<string, object> { { "ok", false }, { "error", ex.Message } }));
      return 1;
    }
  }
}
