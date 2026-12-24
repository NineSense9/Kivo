using System;
using System.Collections.Generic;
using System.Collections.Specialized;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;
using System.Windows.Forms;

class CuaBridge {
  [StructLayout(LayoutKind.Sequential)]
  struct RECT { public int Left, Top, Right, Bottom; }

  [StructLayout(LayoutKind.Sequential)]
  struct POINT { public int X, Y; }

  [StructLayout(LayoutKind.Sequential)]
  struct LASTINPUTINFO {
    public uint cbSize;
    public uint dwTime;
  }

  delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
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
  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT lpPoint);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] static extern void mouse_event(uint dwFlags, uint dx, uint dy, int dwData, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr hwnd, IntPtr hdcBlt, uint nFlags);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT Point);
  [DllImport("user32.dll")] static extern IntPtr ChildWindowFromPointEx(IntPtr hwndParent, POINT pt, uint uFlags);
  [DllImport("user32.dll")] static extern bool ScreenToClient(IntPtr hWnd, ref POINT lpPoint);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr hWnd, uint Msg, IntPtr wParam, string lParam);
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);

  const int SW_RESTORE = 9;
  const int SW_SHOWNOACTIVATE = 4;
  const uint PW_RENDERFULLCONTENT = 0x00000002;
  const uint CWP_SKIPINVISIBLE = 0x0001;
  const uint CWP_SKIPDISABLED = 0x0002;

  const uint WM_SETTEXT = 0x000C;
  const uint WM_CHAR = 0x0102;
  const uint WM_KEYDOWN = 0x0100;
  const uint WM_KEYUP = 0x0101;
  const uint WM_MOUSEMOVE = 0x0200;
  const uint WM_LBUTTONDOWN = 0x0201;
  const uint WM_LBUTTONUP = 0x0202;
  const uint WM_LBUTTONDBLCLK = 0x0203;
  const uint WM_RBUTTONDOWN = 0x0204;
  const uint WM_RBUTTONUP = 0x0205;
  const uint WM_MOUSEWHEEL = 0x020A;
  const int MK_LBUTTON = 0x0001;
  const int MK_RBUTTON = 0x0002;

  const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
  const uint MOUSEEVENTF_LEFTUP = 0x0004;
  const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
  const uint MOUSEEVENTF_RIGHTUP = 0x0010;
  const uint MOUSEEVENTF_WHEEL = 0x0800;

  // Retained snapshot cache in --daemon mode for fast RuntimeId/refId lookup & stale-snapshot detection
  class CachedSnapshot {
    public string SnapshotId;
    public IntPtr Hwnd;
    public int Pid;
    public RECT WindowRect;
    public int ImageWidth;
    public int ImageHeight;
    public Dictionary<string, AutomationElement> ByRef = new Dictionary<string, AutomationElement>(StringComparer.OrdinalIgnoreCase);
    public Dictionary<string, AutomationElement> ByRuntimeId = new Dictionary<string, AutomationElement>(StringComparer.OrdinalIgnoreCase);
    public List<Rectangle> PasswordScreenRects = new List<Rectangle>();
  }

  static CachedSnapshot s_lastSnap = null;
  static int s_snapCounter = 0;

  static IntPtr MakeLParam(int lo, int hi) {
    return new IntPtr(((hi & 0xFFFF) << 16) | (lo & 0xFFFF));
  }

  static bool IsDesktopLocked() {
    IntPtr desk = OpenInputDesktop(0, false, 0x0001);
    if (desk == IntPtr.Zero) return true;
    CloseDesktop(desk);
    return false;
  }

  static uint GetIdleInputMs() {
    LASTINPUTINFO lii = new LASTINPUTINFO();
    lii.cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO));
    if (!GetLastInputInfo(ref lii)) return 999999;
    uint now = (uint)Environment.TickCount;
    return unchecked(now - lii.dwTime);
  }

  // Wait for user mouse/keyboard quiet interval before any foreground action (dsh-cua USER_ACTIVE guard)
  static bool WaitQuietInput(uint quietMs, int maxWaitMs) {
    Stopwatch sw = Stopwatch.StartNew();
    while (true) {
      if (GetIdleInputMs() >= quietMs) return true;
      if (sw.ElapsedMilliseconds >= maxWaitMs) return false;
      Thread.Sleep(50);
    }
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

  static string FormatRuntimeId(AutomationElement el) {
    try {
      int[] rid = el.GetRuntimeId();
      if (rid == null || rid.Length == 0) return "";
      var sb = new StringBuilder();
      for (int i = 0; i < rid.Length; i++) {
        if (i > 0) sb.Append('/');
        sb.Append(rid[i]);
      }
      return sb.ToString();
    } catch {
      return "";
    }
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

  static IntPtr ResolveDeepChildAtScreenPoint(IntPtr rootHwnd, int screenX, int screenY) {
    IntPtr cur = rootHwnd;
    for (int depth = 0; depth < 16; depth++) {
      POINT clientPt = new POINT { X = screenX, Y = screenY };
      if (!ScreenToClient(cur, ref clientPt)) break;
      IntPtr next = ChildWindowFromPointEx(cur, clientPt, CWP_SKIPINVISIBLE | CWP_SKIPDISABLED);
      if (next == IntPtr.Zero || next == cur) break;
      cur = next;
    }
    return cur;
  }

  static bool IsScreenPointObscuredByForeignProcess(int screenX, int screenY, int expectedPid) {
    if (expectedPid <= 0) return false;
    IntPtr hit = WindowFromPoint(new POINT { X = screenX, Y = screenY });
    if (hit == IntPtr.Zero) return false;
    uint hitPid = 0;
    GetWindowThreadProcessId(hit, out hitPid);
    return (int)hitPid != expectedPid;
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
        if (proc.Equals("explorer.exe", StringComparison.OrdinalIgnoreCase) && title == "Program Manager") return true;
        if (title == "Kivo CUA Overlay") return true;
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
    string p = ct.ProgrammaticName ?? "ControlType.Custom";
    int dot = p.IndexOf('.');
    return dot >= 0 ? p.Substring(dot + 1) : p;
  }

  static bool LooksLikePasswordControl(bool isPwdFlag, string ct, string name, string aid) {
    if (isPwdFlag) return true;
    if (ct != "Edit" && ct != "Document" && ct != "Custom") return false;
    string combined = ((name ?? "") + " " + (aid ?? "")).ToLowerInvariant();
    return combined.Contains("password") || combined.Contains("passwd") || combined.Contains("pwd") || combined.Contains("密码") || combined.Contains("口令");
  }

  static Dictionary<string, object> InspectTreeInternal(IntPtr h, int expectedPid, int maxNodes, int maxDepth, out CachedSnapshot snapOut) {
    snapOut = null;
    if (IsDesktopLocked()) {
      return new Dictionary<string, object> {
        { "ok", false },
        { "code", "DESKTOP_LOCKED" },
        { "desktopLocked", true },
        { "error", "Windows 桌面已锁屏，禁止读取控件树" }
      };
    }
    string title, procName;
    RECT wRect;
    if (!VerifyWindow(h, expectedPid, out title, out procName, out wRect)) {
      return new Dictionary<string, object> {
        { "ok", false },
        { "code", "WINDOW_CHANGED" },
        { "desktopLocked", false },
        { "error", "目标窗口不存在或进程 PID 不匹配" }
      };
    }

    if (IsIconic(h)) {
      // Level 3 background restore without stealing focus
      ShowWindow(h, SW_SHOWNOACTIVATE);
      Thread.Sleep(60);
      GetWindowRect(h, out wRect);
    }

    int winW = Math.Max(1, wRect.Right - wRect.Left);
    int winH = Math.Max(1, wRect.Bottom - wRect.Top);
    string snapId = "snap-" + (++s_snapCounter) + "-" + (Environment.TickCount & 0x7FFFFFFF);
    var cache = new CachedSnapshot {
      SnapshotId = snapId,
      Hwnd = h,
      Pid = expectedPid,
      WindowRect = wRect,
      ImageWidth = winW,
      ImageHeight = winH
    };

    var controls = new List<Dictionary<string, object>>();
    int visited = 0;
    int redactedPasswords = 0;
    int capNodes = Math.Max(20, Math.Min(2000, maxNodes));
    int capDepth = Math.Max(3, Math.Min(25, maxDepth));

    try {
      var root = AutomationElement.FromHandle(h);
      var walker = TreeWalker.ControlViewWalker;
      var queue = new Queue<Tuple<AutomationElement, int>>();
      queue.Enqueue(Tuple.Create(root, 0));

      while (queue.Count > 0 && controls.Count < capNodes && visited < capNodes * 5) {
        var pair = queue.Dequeue();
        var el = pair.Item1;
        int depth = pair.Item2;
        visited++;

        try {
          var cur = el.Current;
          string ct = ShortControlType(cur.ControlType);
          string name = (cur.Name ?? "").Trim();
          string aid = (cur.AutomationId ?? "").Trim();
          string cls = (cur.ClassName ?? "").Trim();
          bool isPwd = LooksLikePasswordControl(cur.IsPassword, ct, name, aid);
          bool enabled = cur.IsEnabled;
          bool focused = cur.HasKeyboardFocus;
          System.Windows.Rect b = cur.BoundingRectangle;

          if (isPwd && depth > 0) {
            redactedPasswords++;
            if (!double.IsInfinity(b.X) && !double.IsNaN(b.X) && b.Width > 1 && b.Height > 1) {
              cache.PasswordScreenRects.Add(new Rectangle((int)b.X, (int)b.Y, (int)Math.Ceiling(b.Width), (int)Math.Ceiling(b.Height)));
            }
          }

          var patterns = new List<string>();
          string valPreview = null;
          object pat;
          if (el.TryGetCurrentPattern(InvokePattern.Pattern, out pat)) patterns.Add("invoke");
          if (el.TryGetCurrentPattern(ValuePattern.Pattern, out pat)) {
            patterns.Add("value");
            if (!isPwd) {
              try {
                string v = ((ValuePattern)pat).Current.Value ?? "";
                if (v.Length > 100) v = v.Substring(0, 100) + "…";
                if (v.Length > 0) valPreview = v;
              } catch {}
            }
          }
          if (el.TryGetCurrentPattern(TogglePattern.Pattern, out pat)) patterns.Add("toggle");
          if (el.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pat)) patterns.Add("selection");
          if (el.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pat)) patterns.Add("expand");
          if (el.TryGetCurrentPattern(ScrollPattern.Pattern, out pat)) patterns.Add("scroll");

          bool interesting = depth > 0 && (
            patterns.Count > 0 ||
            !string.IsNullOrEmpty(name) ||
            !string.IsNullOrEmpty(aid) ||
            ct == "Button" || ct == "Edit" || ct == "Document" || ct == "ListItem" ||
            ct == "MenuItem" || ct == "TabItem" || ct == "Hyperlink" || ct == "CheckBox" || ct == "ComboBox"
          );

          if (interesting) {
            int bx = double.IsInfinity(b.X) || double.IsNaN(b.X) ? 0 : (int)b.X;
            int by = double.IsInfinity(b.Y) || double.IsNaN(b.Y) ? 0 : (int)b.Y;
            int bw = double.IsInfinity(b.Width) || double.IsNaN(b.Width) ? 0 : Math.Max(0, (int)b.Width);
            int bh = double.IsInfinity(b.Height) || double.IsNaN(b.Height) ? 0 : Math.Max(0, (int)b.Height);

            string refId = "c-" + (controls.Count + 1);
            string runtimeId = FormatRuntimeId(el);
            cache.ByRef[refId] = el;
            if (!string.IsNullOrEmpty(runtimeId)) cache.ByRuntimeId[runtimeId] = el;

            // Compute 0..999 window-relative normalized center for VLM grounding
            int cx = bx + bw / 2;
            int cy = by + bh / 2;
            int rx = Math.Max(0, Math.Min(999, (int)Math.Round(((cx - wRect.Left) * 999.0) / winW)));
            int ry = Math.Max(0, Math.Min(999, (int)Math.Round(((cy - wRect.Top) * 999.0) / winH)));

            var item = new Dictionary<string, object> {
              { "refId", refId },
              { "runtimeId", runtimeId },
              { "controlType", ct },
              { "name", isPwd ? "[PASSWORD_REDACTED]" : (name.Length > 120 ? name.Substring(0, 120) : name) },
              { "automationId", aid },
              { "className", cls },
              { "bounds", new Dictionary<string, object> { { "x", bx }, { "y", by }, { "width", bw }, { "height", bh } } },
              { "relativeCenter", new Dictionary<string, object> { { "rx", rx }, { "ry", ry } } },
              { "enabled", enabled },
              { "focused", focused },
              { "isPassword", isPwd },
              { "patterns", patterns },
              { "depth", depth }
            };
            if (valPreview != null) item["valuePreview"] = valPreview;
            controls.Add(item);
          }

          if (depth < capDepth) {
            var child = walker.GetFirstChild(el);
            int childCount = 0;
            while (child != null && childCount < 120) {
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

    s_lastSnap = cache;
    snapOut = cache;
    return new Dictionary<string, object> {
      { "ok", true },
      { "snapshotId", snapId },
      { "hwnd", FormatHwnd(h) },
      { "pid", expectedPid },
      { "processName", procName },
      { "title", title },
      { "windowBounds", new Dictionary<string, object> { { "x", wRect.Left }, { "y", wRect.Top }, { "width", winW }, { "height", winH } } },
      { "desktopLocked", false },
      { "capturedAt", DateTime.UtcNow.ToString("o") },
      { "totalNodes", visited },
      { "redactedPasswords", redactedPasswords },
      { "controls", controls }
    };
  }

  // Window-scoped PrintWindow screenshot with automatic password blackout & optional Set-of-Mark badges
  static Dictionary<string, object> CaptureWindow(Dictionary<string, object> req) {
    IntPtr h = ParseHwnd(req.ContainsKey("hwnd") ? Convert.ToString(req["hwnd"]) : "");
    int pid = req.ContainsKey("pid") ? Convert.ToInt32(req["pid"]) : 0;
    int maxNodes = req.ContainsKey("maxNodes") ? Convert.ToInt32(req["maxNodes"]) : 160;
    int maxDepth = req.ContainsKey("maxDepth") ? Convert.ToInt32(req["maxDepth"]) : 18;
    int maxWidth = req.ContainsKey("maxWidth") ? Convert.ToInt32(req["maxWidth"]) : 1280;
    bool annotateSom = !req.ContainsKey("annotateSom") || Convert.ToBoolean(req["annotateSom"]);
    string format = req.ContainsKey("format") ? Convert.ToString(req["format"]).ToLowerInvariant() : "png";

    CachedSnapshot snap;
    var treeRes = InspectTreeInternal(h, pid, maxNodes, maxDepth, out snap);
    if (!(bool)treeRes["ok"] || snap == null) return treeRes;

    RECT wr = snap.WindowRect;
    int w = Math.Max(1, wr.Right - wr.Left);
    int hh = Math.Max(1, wr.Bottom - wr.Top);

    try {
      using (var rawBmp = new Bitmap(w, hh, PixelFormat.Format32bppArgb)) {
        bool captured = false;
        using (var g = Graphics.FromImage(rawBmp)) {
          IntPtr hdc = g.GetHdc();
          try {
            captured = PrintWindow(h, hdc, PW_RENDERFULLCONTENT);
            if (!captured) captured = PrintWindow(h, hdc, 0);
          } finally {
            g.ReleaseHdc(hdc);
          }
          if (!captured && !IsScreenPointObscuredByForeignProcess(wr.Left + w / 2, wr.Top + hh / 2, pid)) {
            g.CopyFromScreen(wr.Left, wr.Top, 0, 0, new Size(w, hh), CopyPixelOperation.SourceCopy);
            captured = true;
          }

          g.SmoothingMode = SmoothingMode.AntiAlias;

          // 1. MANDATORY: Paint opaque blackout over every password control BEFORE image leaves CuaBridge!
          using (var redactBrush = new SolidBrush(Color.FromArgb(255, 15, 23, 42)))
          using (var redactPen = new Pen(Color.FromArgb(255, 245, 158, 11), 2f))
          using (var redactFont = new Font("Segoe UI", 9f, FontStyle.Bold))
          using (var redactTextBrush = new SolidBrush(Color.FromArgb(255, 251, 191, 36))) {
            foreach (var sr in snap.PasswordScreenRects) {
              var localRect = new Rectangle(
                Math.Max(0, sr.X - wr.Left - 2),
                Math.Max(0, sr.Y - wr.Top - 2),
                Math.Min(w, sr.Width + 4),
                Math.Min(hh, sr.Height + 4)
              );
              if (localRect.Width > 0 && localRect.Height > 0) {
                g.FillRectangle(redactBrush, localRect);
                g.DrawRectangle(redactPen, localRect);
                if (localRect.Width >= 60 && localRect.Height >= 16) {
                  g.DrawString("REDACTED", redactFont, redactTextBrush, localRect.X + 4, localRect.Y + 2);
                }
              }
            }
          }

          // 2. Optional Set-of-Mark (SoM) numbered tags on interactive non-password controls
          if (annotateSom && treeRes.ContainsKey("controls")) {
            var list = treeRes["controls"] as List<Dictionary<string, object>>;
            if (list != null) {
              using (var tagBrush = new SolidBrush(Color.FromArgb(228, 37, 99, 235)))
              using (var borderPen = new Pen(Color.FromArgb(170, 59, 130, 246), 1.5f))
              using (var tagFont = new Font("Consolas", 8.5f, FontStyle.Bold))
              using (var whiteBrush = new SolidBrush(Color.White)) {
                int drawn = 0;
                foreach (var item in list) {
                  if (drawn >= 48) break;
                  if ((bool)item["isPassword"]) continue;
                  var pats = item["patterns"] as List<string>;
                  string ct = (string)item["controlType"];
                  if ((pats == null || pats.Count == 0) && ct != "Button" && ct != "Edit" && ct != "ListItem" && ct != "TabItem" && ct != "Hyperlink") continue;
                  var b = item["bounds"] as Dictionary<string, object>;
                  int bx = (int)b["x"] - wr.Left;
                  int by = (int)b["y"] - wr.Top;
                  int bw = (int)b["width"];
                  int bh = (int)b["height"];
                  if (bw < 8 || bh < 8 || bx < 0 || by < 0 || bx >= w || by >= hh) continue;
                  int cw = Math.Min(bw, w - bx - 1);
                  int ch = Math.Min(bh, hh - by - 1);
                  g.DrawRectangle(borderPen, bx, by, cw, ch);
                  string label = ((string)item["refId"]).Replace("c-", "#");
                  SizeF sz = g.MeasureString(label, tagFont);
                  int tw = (int)Math.Ceiling(sz.Width) + 4;
                  int th = (int)Math.Ceiling(sz.Height) + 2;
                  int tx = Math.Max(0, Math.Min(w - tw, bx));
                  int ty = Math.Max(0, by >= th ? by - th : by);
                  g.FillRectangle(tagBrush, tx, ty, tw, th);
                  g.DrawString(label, tagFont, whiteBrush, tx + 2, ty + 1);
                  drawn++;
                }
              }
            }
          }
        }

        double scale = w > maxWidth && maxWidth > 200 ? (double)maxWidth / w : 1.0;
        int outW = Math.Max(1, (int)Math.Round(w * scale));
        int outH = Math.Max(1, (int)Math.Round(hh * scale));
        snap.ImageWidth = outW;
        snap.ImageHeight = outH;

        using (var finalBmp = scale < 0.999 ? new Bitmap(outW, outH, PixelFormat.Format24bppRgb) : null) {
          Bitmap target = finalBmp ?? rawBmp;
          if (finalBmp != null) {
            using (var sg = Graphics.FromImage(finalBmp)) {
              sg.InterpolationMode = InterpolationMode.HighQualityBicubic;
              sg.DrawImage(rawBmp, 0, 0, outW, outH);
            }
          }
          using (var ms = new MemoryStream()) {
            ImageFormat imgFmt = format == "jpeg" || format == "jpg" ? ImageFormat.Jpeg : ImageFormat.Png;
            target.Save(ms, imgFmt);
            treeRes["imageBase64"] = Convert.ToBase64String(ms.ToArray());
            treeRes["imageMime"] = imgFmt == ImageFormat.Jpeg ? "image/jpeg" : "image/png";
            treeRes["imageWidth"] = outW;
            treeRes["imageHeight"] = outH;
            treeRes["capturedViaPrintWindow"] = captured;
          }
        }
      }
      return treeRes;
    } catch (Exception ex) {
      return new Dictionary<string, object> {
        { "ok", false },
        { "code", "SCREENSHOT_FAILED" },
        { "desktopLocked", false },
        { "error", ex.Message }
      };
    }
  }

  static AutomationElement FindControl(AutomationElement root, string refId, string runtimeId, string targetAid, string targetName, string targetType) {
    if (s_lastSnap != null) {
      AutomationElement hit;
      if (!string.IsNullOrEmpty(refId) && s_lastSnap.ByRef.TryGetValue(refId, out hit)) return hit;
      if (!string.IsNullOrEmpty(runtimeId) && s_lastSnap.ByRuntimeId.TryGetValue(runtimeId, out hit)) return hit;
    }

    var walker = TreeWalker.ControlViewWalker;
    var queue = new Queue<Tuple<AutomationElement, int>>();
    queue.Enqueue(Tuple.Create(root, 0));
    AutomationElement partialMatch = null;
    int visited = 0;

    while (queue.Count > 0 && visited < 2500) {
      var pair = queue.Dequeue();
      var el = pair.Item1;
      int depth = pair.Item2;
      visited++;
      try {
        if (!string.IsNullOrEmpty(runtimeId) && FormatRuntimeId(el) == runtimeId) return el;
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

        if (depth < 20) {
          var child = walker.GetFirstChild(el);
          int cc = 0;
          while (child != null && cc < 100) {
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
    Thread.Sleep(60);
    return GetForegroundWindow() == h || IsWindowVisible(h);
  }

  static string MapKeyChord(string chord) {
    if (string.IsNullOrWhiteSpace(chord)) return "";
    string c = chord.Trim().ToLowerInvariant();
    if (c == "enter" || c == "return") return "{ENTER}";
    if (c == "ctrl+enter") return "^{ENTER}";
    if (c == "alt+s") return "%s";
    if (c == "tab") return "{TAB}";
    if (c == "shift+tab") return "+{TAB}";
    if (c == "escape" || c == "esc") return "{ESC}";
    if (c == "up") return "{UP}";
    if (c == "down") return "{DOWN}";
    if (c == "left") return "{LEFT}";
    if (c == "right") return "{RIGHT}";
    if (c == "pageup" || c == "pgup") return "{PGUP}";
    if (c == "pagedown" || c == "pgdn") return "{PGDN}";
    if (c == "home") return "{HOME}";
    if (c == "end") return "{END}";
    if (c == "backspace") return "{BACKSPACE}";
    if (c == "delete" || c == "del") return "{DELETE}";
    if (c == "ctrl+a") return "^a";
    if (c == "ctrl+c") return "^c";
    if (c == "ctrl+v") return "^v";
    if (c == "ctrl+s") return "^s";
    if (c == "ctrl+z") return "^z";
    return "";
  }

  // Background window click via PostMessage without stealing physical cursor!
  static bool DispatchBackgroundClick(IntPtr rootHwnd, int screenX, int screenY, bool rightButton, bool doubleClick) {
    IntPtr targetHwnd = ResolveDeepChildAtScreenPoint(rootHwnd, screenX, screenY);
    POINT clientPt = new POINT { X = screenX, Y = screenY };
    if (!ScreenToClient(targetHwnd, ref clientPt)) return false;
    IntPtr lParam = MakeLParam(clientPt.X, clientPt.Y);
    PostMessage(targetHwnd, WM_MOUSEMOVE, IntPtr.Zero, lParam);
    if (rightButton) {
      PostMessage(targetHwnd, WM_RBUTTONDOWN, new IntPtr(MK_RBUTTON), lParam);
      Thread.Sleep(15);
      PostMessage(targetHwnd, WM_RBUTTONUP, IntPtr.Zero, lParam);
    } else if (doubleClick) {
      PostMessage(targetHwnd, WM_LBUTTONDOWN, new IntPtr(MK_LBUTTON), lParam);
      PostMessage(targetHwnd, WM_LBUTTONUP, IntPtr.Zero, lParam);
      Thread.Sleep(20);
      PostMessage(targetHwnd, WM_LBUTTONDBLCLK, new IntPtr(MK_LBUTTON), lParam);
      PostMessage(targetHwnd, WM_LBUTTONUP, IntPtr.Zero, lParam);
    } else {
      PostMessage(targetHwnd, WM_LBUTTONDOWN, new IntPtr(MK_LBUTTON), lParam);
      Thread.Sleep(15);
      PostMessage(targetHwnd, WM_LBUTTONUP, IntPtr.Zero, lParam);
    }
    return true;
  }

  static bool IsPointInsidePasswordField(AutomationElement root, RECT wRect, int screenX, int screenY) {
    if (s_lastSnap != null && s_lastSnap.PasswordScreenRects.Count > 0) {
      foreach (var r in s_lastSnap.PasswordScreenRects) {
        if (r.Contains(screenX, screenY)) return true;
      }
    }
    try {
      var hit = AutomationElement.FromPoint(new System.Windows.Point(screenX, screenY));
      if (hit != null && LooksLikePasswordControl(hit.Current.IsPassword, ShortControlType(hit.Current.ControlType), hit.Current.Name, hit.Current.AutomationId)) {
        return true;
      }
    } catch {}
    return false;
  }

  static Dictionary<string, object> PerformAction(Dictionary<string, object> req) {
    if (IsDesktopLocked()) {
      return new Dictionary<string, object> {
        { "ok", false },
        { "code", "DESKTOP_LOCKED" },
        { "windowIdentityValid", false },
        { "error", "检测到系统锁屏，已立即中止操控" }
      };
    }

    IntPtr h = ParseHwnd(req.ContainsKey("hwnd") ? Convert.ToString(req["hwnd"]) : "");
    int expectedPid = req.ContainsKey("pid") ? Convert.ToInt32(req["pid"]) : 0;
    string kind = req.ContainsKey("kind") ? Convert.ToString(req["kind"]) : "";
    string refId = req.ContainsKey("targetRefId") ? Convert.ToString(req["targetRefId"]) : "";
    string runtimeId = req.ContainsKey("targetRuntimeId") ? Convert.ToString(req["targetRuntimeId"]) : "";
    string targetAid = req.ContainsKey("targetAutomationId") ? Convert.ToString(req["targetAutomationId"]) : "";
    string targetName = req.ContainsKey("targetName") ? Convert.ToString(req["targetName"]) : "";
    string targetType = req.ContainsKey("targetControlType") ? Convert.ToString(req["targetControlType"]) : "";
    string value = req.ContainsKey("value") ? Convert.ToString(req["value"]) : "";
    string snapshotId = req.ContainsKey("snapshotId") ? Convert.ToString(req["snapshotId"]) : "";
    bool useSystemInput = req.ContainsKey("useSystemInput") && Convert.ToBoolean(req["useSystemInput"]);

    string preTitle, preProc;
    RECT wRect;
    if (!VerifyWindow(h, expectedPid, out preTitle, out preProc, out wRect)) {
      return new Dictionary<string, object> {
        { "ok", false },
        { "code", "WINDOW_CHANGED" },
        { "windowIdentityValid", false },
        { "error", "目标窗口已关闭或 PID 身份变化" }
      };
    }

    // Stale snapshot protection when coordinate click binds to a snapshotId
    if (!string.IsNullOrEmpty(snapshotId) && s_lastSnap != null && s_lastSnap.SnapshotId == snapshotId) {
      int dw = Math.Abs((wRect.Right - wRect.Left) - (s_lastSnap.WindowRect.Right - s_lastSnap.WindowRect.Left));
      int dh = Math.Abs((wRect.Bottom - wRect.Top) - (s_lastSnap.WindowRect.Bottom - s_lastSnap.WindowRect.Top));
      if (dw > 24 || dh > 24) {
        return new Dictionary<string, object> {
          { "ok", false },
          { "code", "STALE_SNAPSHOT" },
          { "windowIdentityValid", true },
          { "error", "目标窗口尺寸已发生显著变化，请重新采集快照后再定位坐标" }
        };
      }
    }

    string summary = "";
    bool changed = false;
    bool systemPointerMoved = false;
    string routeUsed = "uia-background";

    try {
      var root = AutomationElement.FromHandle(h);

      if (kind == "focus") {
        if (!WaitQuietInput(400, 1500)) {
          return new Dictionary<string, object> { { "ok", false }, { "code", "USER_ACTIVE" }, { "windowIdentityValid", true }, { "error", "检测到用户正在移动鼠标或敲击键盘，已礼让暂停" } };
        }
        changed = FocusWindow(h);
        routeUsed = "foreground-focus";
        summary = "已聚焦窗口：" + preTitle;
      } else if (kind == "show_background") {
        if (IsIconic(h)) ShowWindow(h, SW_SHOWNOACTIVATE);
        changed = true;
        routeUsed = "background-restore";
        summary = "已在后台恢复窗口（未抢占当前焦点）：" + preTitle;
      } else if (kind == "read_text") {
        var el = FindControl(root, refId, runtimeId, targetAid, targetName, targetType);
        if (el == null) {
          summary = "窗口标题：" + preTitle;
          changed = true;
        } else if (LooksLikePasswordControl(el.Current.IsPassword, ShortControlType(el.Current.ControlType), el.Current.Name, el.Current.AutomationId)) {
          return new Dictionary<string, object> { { "ok", false }, { "code", "PASSWORD_FIELD_BLOCKED" }, { "windowIdentityValid", true }, { "error", "安全策略禁止读取密码框内容" } };
        } else {
          string txt = (el.Current.Name ?? "").Trim();
          object vp;
          if (el.TryGetCurrentPattern(ValuePattern.Pattern, out vp)) {
            string v = ((ValuePattern)vp).Current.Value ?? "";
            if (!string.IsNullOrEmpty(v)) txt = v;
          }
          if (txt.Length > 240) txt = txt.Substring(0, 240) + "…";
          summary = string.IsNullOrEmpty(txt) ? "已定位目标控件" : ("读取内容：" + txt);
          changed = true;
        }
      } else if (kind == "scroll" || kind == "scroll_point") {
        int delta = (value != null && value.IndexOf("up", StringComparison.OrdinalIgnoreCase) >= 0) ? 360 : -360;
        int winW = Math.Max(1, wRect.Right - wRect.Left);
        int winH = Math.Max(1, wRect.Bottom - wRect.Top);
        int rx = req.ContainsKey("rx") ? Convert.ToInt32(req["rx"]) : 500;
        int ry = req.ContainsKey("ry") ? Convert.ToInt32(req["ry"]) : 500;
        int sx = wRect.Left + (int)Math.Round((Math.Max(0, Math.Min(999, rx)) / 999.0) * winW);
        int sy = wRect.Top + (int)Math.Round((Math.Max(0, Math.Min(999, ry)) / 999.0) * winH);
        IntPtr child = ResolveDeepChildAtScreenPoint(h, sx, sy);
        PostMessage(child, WM_MOUSEWHEEL, MakeLParam(0, delta), MakeLParam(sx, sy));
        changed = true;
        routeUsed = "window-message";
        summary = "已在授权窗口内后台滚动";
      } else if (kind == "click_point" || kind == "double_click_point" || kind == "right_click_point") {
        if (IsIconic(h)) {
          ShowWindow(h, SW_SHOWNOACTIVATE);
          Thread.Sleep(60);
          GetWindowRect(h, out wRect);
        }
        int winW = Math.Max(1, wRect.Right - wRect.Left);
        int winH = Math.Max(1, wRect.Bottom - wRect.Top);
        bool isRelative = !req.ContainsKey("relative") || Convert.ToBoolean(req["relative"]);
        int sx, sy;
        if (isRelative) {
          int rx = req.ContainsKey("rx") ? Convert.ToInt32(req["rx"]) : (req.ContainsKey("x") ? Convert.ToInt32(req["x"]) : 500);
          int ry = req.ContainsKey("ry") ? Convert.ToInt32(req["ry"]) : (req.ContainsKey("y") ? Convert.ToInt32(req["y"]) : 500);
          if (rx < 0 || rx > 999 || ry < 0 || ry > 999) {
            return new Dictionary<string, object> { { "ok", false }, { "code", "OUT_OF_WINDOW_BOUNDS" }, { "windowIdentityValid", true }, { "error", "归一化坐标超出 0..999 窗口范围" } };
          }
          sx = wRect.Left + (int)Math.Round((rx / 999.0) * (winW - 1));
          sy = wRect.Top + (int)Math.Round((ry / 999.0) * (winH - 1));
        } else {
          int px = req.ContainsKey("x") ? Convert.ToInt32(req["x"]) : 0;
          int py = req.ContainsKey("y") ? Convert.ToInt32(req["y"]) : 0;
          int imgW = (s_lastSnap != null && s_lastSnap.Hwnd == h && s_lastSnap.ImageWidth > 0) ? s_lastSnap.ImageWidth : winW;
          int imgH = (s_lastSnap != null && s_lastSnap.Hwnd == h && s_lastSnap.ImageHeight > 0) ? s_lastSnap.ImageHeight : winH;
          sx = wRect.Left + (int)Math.Round((px * (double)winW) / imgW);
          sy = wRect.Top + (int)Math.Round((py * (double)winH) / imgH);
        }

        if (sx < wRect.Left || sx >= wRect.Right || sy < wRect.Top || sy >= wRect.Bottom) {
          return new Dictionary<string, object> { { "ok", false }, { "code", "OUT_OF_WINDOW_BOUNDS" }, { "windowIdentityValid", true }, { "error", "目标坐标超出授权窗口边界" } };
        }
        if (IsPointInsidePasswordField(root, wRect, sx, sy)) {
          return new Dictionary<string, object> { { "ok", false }, { "code", "PASSWORD_FIELD_BLOCKED" }, { "windowIdentityValid", true }, { "error", "安全策略禁止点击密码框区域" } };
        }

        bool rightBtn = kind == "right_click_point";
        bool dbl = kind == "double_click_point";
        if (!useSystemInput) {
          changed = DispatchBackgroundClick(h, sx, sy, rightBtn, dbl);
          routeUsed = "window-message";
          summary = "已通过后台窗口消息点击视觉坐标（未移动物理鼠标）";
        } else {
          if (!WaitQuietInput(500, 1200)) {
            return new Dictionary<string, object> { { "ok", false }, { "code", "USER_ACTIVE" }, { "windowIdentityValid", true }, { "error", "用户正在操作鼠标键盘，已礼让取消前台点击" } };
          }
          FocusWindow(h);
          if (IsScreenPointObscuredByForeignProcess(sx, sy, expectedPid)) {
            return new Dictionary<string, object> { { "ok", false }, { "code", "WINDOW_OBSCURED" }, { "windowIdentityValid", true }, { "error", "目标坐标被其他进程窗口遮挡，已拦截点击" } };
          }
          POINT savedPt;
          bool hadPt = GetCursorPos(out savedPt);
          SetCursorPos(sx, sy);
          systemPointerMoved = true;
          Thread.Sleep(25);
          if (rightBtn) {
            mouse_event(MOUSEEVENTF_RIGHTDOWN, 0, 0, 0, UIntPtr.Zero);
            Thread.Sleep(20);
            mouse_event(MOUSEEVENTF_RIGHTUP, 0, 0, 0, UIntPtr.Zero);
          } else {
            mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, UIntPtr.Zero);
            Thread.Sleep(20);
            mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, UIntPtr.Zero);
            if (dbl) {
              Thread.Sleep(35);
              mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, UIntPtr.Zero);
              Thread.Sleep(20);
              mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, UIntPtr.Zero);
            }
          }
          if (hadPt) SetCursorPos(savedPt.X, savedPt.Y);
          changed = true;
          routeUsed = "system-pointer-restored";
          summary = "已完成窗口坐标点击并恢复鼠标原位";
        }
      } else if (kind == "invoke" || kind == "click_control") {
        var el = FindControl(root, refId, runtimeId, targetAid, targetName, targetType);
        if (el == null) {
          return new Dictionary<string, object> { { "ok", false }, { "code", "CONTROL_NOT_FOUND" }, { "windowIdentityValid", true }, { "error", "未在授权窗口内找到目标控件：" + (refId ?? targetName ?? targetAid ?? targetType) } };
        }
        if (LooksLikePasswordControl(el.Current.IsPassword, ShortControlType(el.Current.ControlType), el.Current.Name, el.Current.AutomationId)) {
          return new Dictionary<string, object> { { "ok", false }, { "code", "PASSWORD_FIELD_BLOCKED" }, { "windowIdentityValid", true }, { "error", "禁止对密码输入框执行自动化操作" } };
        }
        object pat;
        if (el.TryGetCurrentPattern(InvokePattern.Pattern, out pat)) {
          ((InvokePattern)pat).Invoke();
          changed = true;
          routeUsed = "uia-invoke";
          summary = "已通过 UIA Invoke 后台触发控件：" + (el.Current.Name ?? targetName ?? refId);
        } else if (el.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pat)) {
          ((SelectionItemPattern)pat).Select();
          changed = true;
          routeUsed = "uia-select";
          summary = "已通过 UIA Select 后台选中项：" + (el.Current.Name ?? targetName ?? refId);
        } else if (el.TryGetCurrentPattern(TogglePattern.Pattern, out pat)) {
          ((TogglePattern)pat).Toggle();
          changed = true;
          routeUsed = "uia-toggle";
          summary = "已通过 UIA Toggle 后台切换控件：" + (el.Current.Name ?? targetName ?? refId);
        } else if (el.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pat)) {
          var ec = (ExpandCollapsePattern)pat;
          if (ec.Current.ExpandCollapseState == ExpandCollapseState.Collapsed) ec.Expand();
          else ec.Collapse();
          changed = true;
          routeUsed = "uia-expand";
          summary = "已通过 UIA 展开/折叠控件：" + (el.Current.Name ?? targetName ?? refId);
        } else {
          // Level 4 fallback: PostMessage click on the control's center without hijacking physical mouse!
          System.Windows.Rect cb = el.Current.BoundingRectangle;
          if (double.IsInfinity(cb.X) || cb.Width <= 0 || cb.Height <= 0) {
            return new Dictionary<string, object> { { "ok", false }, { "code", "CONTROL_NOT_VISIBLE" }, { "windowIdentityValid", true }, { "error", "目标控件无有效可见区域" } };
          }
          int cx = (int)(cb.X + cb.Width / 2);
          int cy = (int)(cb.Y + cb.Height / 2);
          if (cx < wRect.Left || cx > wRect.Right || cy < wRect.Top || cy > wRect.Bottom) {
            return new Dictionary<string, object> { { "ok", false }, { "code", "OUT_OF_WINDOW_BOUNDS" }, { "windowIdentityValid", true }, { "error", "目标控件超出已授权窗口边界，已拦截点击" } };
          }
          changed = DispatchBackgroundClick(h, cx, cy, false, false);
          routeUsed = "window-message";
          summary = "已通过后台消息点击控件：" + (el.Current.Name ?? targetName ?? refId);
        }
      } else if (kind == "set_value") {
        var el = FindControl(root, refId, runtimeId, targetAid, targetName, string.IsNullOrEmpty(targetType) ? "Edit" : targetType);
        if (el == null) {
          return new Dictionary<string, object> { { "ok", false }, { "code", "CONTROL_NOT_FOUND" }, { "windowIdentityValid", true }, { "error", "未在授权窗口内找到可编辑控件：" + (refId ?? targetName ?? targetAid ?? "Edit") } };
        }
        if (LooksLikePasswordControl(el.Current.IsPassword, ShortControlType(el.Current.ControlType), el.Current.Name, el.Current.AutomationId)) {
          return new Dictionary<string, object> { { "ok", false }, { "code", "PASSWORD_FIELD_BLOCKED" }, { "windowIdentityValid", true }, { "error", "安全策略禁止向密码框填入文本" } };
        }
        object pat;
        string textVal = value ?? "";
        if (el.TryGetCurrentPattern(ValuePattern.Pattern, out pat) && !((ValuePattern)pat).Current.IsReadOnly) {
          ((ValuePattern)pat).SetValue(textVal);
          changed = true;
          routeUsed = "uia-value";
          summary = "已通过 UIA ValuePattern 后台填入草稿（长度 " + textVal.Length + "，未抢焦点）";
        } else if (el.Current.NativeWindowHandle != 0 && !useSystemInput) {
          IntPtr editHwnd = new IntPtr(el.Current.NativeWindowHandle);
          SendMessage(editHwnd, WM_SETTEXT, IntPtr.Zero, textVal);
          changed = true;
          routeUsed = "wm-settext";
          summary = "已通过后台 WM_SETTEXT 填入草稿（长度 " + textVal.Length + "，未抢焦点）";
        } else {
          // Level 2 foreground paste with quiet-input check & clipboard backup/restore!
          if (!WaitQuietInput(500, 1200)) {
            return new Dictionary<string, object> { { "ok", false }, { "code", "USER_ACTIVE" }, { "windowIdentityValid", true }, { "error", "用户正在敲击键盘或移动鼠标，已暂停粘贴以防冲突" } };
          }
          string savedClipText = null;
          bool hadClipText = false;
          try {
            if (Clipboard.ContainsText(TextDataFormat.UnicodeText)) {
              savedClipText = Clipboard.GetText(TextDataFormat.UnicodeText);
              hadClipText = true;
            }
          } catch {}
          try {
            FocusWindow(h);
            try { el.SetFocus(); } catch {}
            Thread.Sleep(50);
            Clipboard.SetText(textVal, TextDataFormat.UnicodeText);
            SendKeys.SendWait("^v");
            Thread.Sleep(60);
            changed = true;
            routeUsed = "foreground-paste-restored";
            summary = "已粘贴草稿到目标编辑区并恢复原剪贴板（长度 " + textVal.Length + "）";
          } finally {
            try {
              if (hadClipText && savedClipText != null) Clipboard.SetText(savedClipText, TextDataFormat.UnicodeText);
            } catch {}
          }
        }
      } else if (kind == "type_text") {
        // Background UTF-16 WM_CHAR typing to focused or deep child HWND without stealing global mouse!
        IntPtr targetHwnd = h;
        var el = (!string.IsNullOrEmpty(refId) || !string.IsNullOrEmpty(targetName) || !string.IsNullOrEmpty(targetAid))
          ? FindControl(root, refId, runtimeId, targetAid, targetName, "Edit")
          : null;
        if (el != null) {
          if (LooksLikePasswordControl(el.Current.IsPassword, ShortControlType(el.Current.ControlType), el.Current.Name, el.Current.AutomationId)) {
            return new Dictionary<string, object> { { "ok", false }, { "code", "PASSWORD_FIELD_BLOCKED" }, { "windowIdentityValid", true }, { "error", "安全策略禁止向密码框键入文本" } };
          }
          if (el.Current.NativeWindowHandle != 0) targetHwnd = new IntPtr(el.Current.NativeWindowHandle);
        }
        string textVal = value ?? "";
        foreach (char ch in textVal) {
          PostMessage(targetHwnd, WM_CHAR, new IntPtr((int)ch), IntPtr.Zero);
        }
        changed = true;
        routeUsed = "wm-char";
        summary = "已通过后台 WM_CHAR 键入文本（长度 " + textVal.Length + "）";
      } else if (kind == "send_keys") {
        string mapped = MapKeyChord(value);
        if (string.IsNullOrEmpty(mapped)) {
          return new Dictionary<string, object> { { "ok", false }, { "code", "UNSUPPORTED_KEY" }, { "windowIdentityValid", true }, { "error", "不支持的快捷键：" + value } };
        }
        if (!WaitQuietInput(500, 1200)) {
          return new Dictionary<string, object> { { "ok", false }, { "code", "USER_ACTIVE" }, { "windowIdentityValid", true }, { "error", "检测到用户正在输入，已礼让取消按键" } };
        }
        if (!FocusWindow(h)) {
          return new Dictionary<string, object> { { "ok", false }, { "code", "FOCUS_LOST" }, { "windowIdentityValid", false }, { "error", "未能将授权窗口置于前台，取消按键" } };
        }
        SendKeys.SendWait(mapped);
        changed = true;
        routeUsed = "foreground-keys";
        summary = "已向授权窗口发送快捷键：" + value;
      } else if (kind == "attach_file") {
        if (string.IsNullOrWhiteSpace(value) || !File.Exists(value)) {
          return new Dictionary<string, object> { { "ok", false }, { "code", "FILE_NOT_FOUND" }, { "windowIdentityValid", true }, { "error", "附件文件不存在" } };
        }
        if (!WaitQuietInput(500, 1200)) {
          return new Dictionary<string, object> { { "ok", false }, { "code", "USER_ACTIVE" }, { "windowIdentityValid", true }, { "error", "检测到用户正在操作，已暂停附加文件" } };
        }
        string full = Path.GetFullPath(value);
        string savedClipText = null;
        bool hadClipText = false;
        try {
          if (Clipboard.ContainsText(TextDataFormat.UnicodeText)) {
            savedClipText = Clipboard.GetText(TextDataFormat.UnicodeText);
            hadClipText = true;
          }
        } catch {}
        try {
          FocusWindow(h);
          var el = FindControl(root, refId, runtimeId, targetAid, targetName, "Edit");
          if (el != null) { try { el.SetFocus(); } catch {} }
          Thread.Sleep(60);
          var list = new StringCollection();
          list.Add(full);
          Clipboard.SetFileDropList(list);
          SendKeys.SendWait("^v");
          Thread.Sleep(100);
          changed = true;
          routeUsed = "foreground-file-paste";
          summary = "已附加文件到目标窗口草稿：" + Path.GetFileName(full);
        } finally {
          try {
            if (hadClipText && savedClipText != null) Clipboard.SetText(savedClipText, TextDataFormat.UnicodeText);
          } catch {}
        }
      } else {
        return new Dictionary<string, object> { { "ok", false }, { "code", "UNKNOWN_ACTION" }, { "windowIdentityValid", true }, { "error", "未知动作类型：" + kind } };
      }

      string postTitle, postProc;
      RECT postRect;
      bool validAfter = !IsDesktopLocked() && VerifyWindow(h, expectedPid, out postTitle, out postProc, out postRect);
      return new Dictionary<string, object> {
        { "ok", true },
        { "changed", changed },
        { "routeUsed", routeUsed },
        { "systemPointerMoved", systemPointerMoved },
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

  static Dictionary<string, object> DispatchCommand(Dictionary<string, object> req) {
    string cmd = req.ContainsKey("command") ? Convert.ToString(req["command"]) : "list_windows";
    if (cmd == "ping") {
      return new Dictionary<string, object> { { "ok", true }, { "pong", true }, { "idleInputMs", GetIdleInputMs() } };
    }
    if (cmd == "list_windows") {
      return ListWindows();
    }
    if (cmd == "inspect_tree") {
      IntPtr h = ParseHwnd(req.ContainsKey("hwnd") ? Convert.ToString(req["hwnd"]) : "");
      int pid = req.ContainsKey("pid") ? Convert.ToInt32(req["pid"]) : 0;
      int maxNodes = req.ContainsKey("maxNodes") ? Convert.ToInt32(req["maxNodes"]) : 200;
      int maxDepth = req.ContainsKey("maxDepth") ? Convert.ToInt32(req["maxDepth"]) : 18;
      CachedSnapshot unused;
      return InspectTreeInternal(h, pid, maxNodes, maxDepth, out unused);
    }
    if (cmd == "capture_window") {
      return CaptureWindow(req);
    }
    if (cmd == "perform_action") {
      return PerformAction(req);
    }
    if (cmd == "reset_cache") {
      s_lastSnap = null;
      return new Dictionary<string, object> { { "ok", true } };
    }
    return new Dictionary<string, object> { { "ok", false }, { "error", "Unknown command: " + cmd } };
  }

  [STAThread]
  static int Main(string[] args) {
    try { SetProcessDPIAware(); } catch {}
    Console.InputEncoding = new UTF8Encoding(false);
    Console.OutputEncoding = new UTF8Encoding(false);
    var ser = new JavaScriptSerializer { MaxJsonLength = 32 * 1024 * 1024 };

    bool daemonMode = false;
    if (args != null) {
      foreach (string a in args) {
        if (a == "--daemon") daemonMode = true;
      }
    }

    if (daemonMode) {
      string line;
      while ((line = Console.In.ReadLine()) != null) {
        line = line.Trim().TrimStart('\uFEFF');
        if (string.IsNullOrWhiteSpace(line)) continue;
        string reqId = "";
        Dictionary<string, object> reply;
        try {
          var req = ser.Deserialize<Dictionary<string, object>>(line);
          if (req.ContainsKey("id")) reqId = Convert.ToString(req["id"]);
          var sw = Stopwatch.StartNew();
          reply = DispatchCommand(req);
          sw.Stop();
          reply["elapsedMs"] = sw.Elapsed.TotalMilliseconds;
        } catch (Exception ex) {
          reply = new Dictionary<string, object> { { "ok", false }, { "error", ex.Message } };
        }
        if (!string.IsNullOrEmpty(reqId)) reply["id"] = reqId;
        Console.Out.WriteLine(ser.Serialize(reply));
        Console.Out.Flush();
      }
      return 0;
    }

    try {
      string raw = Console.In.ReadToEnd().Trim().TrimStart('\uFEFF');
      var req = string.IsNullOrWhiteSpace(raw)
        ? new Dictionary<string, object>()
        : ser.Deserialize<Dictionary<string, object>>(raw);
      var res = DispatchCommand(req);
      Console.Out.Write(ser.Serialize(res));
      return 0;
    } catch (Exception ex) {
      Console.Out.Write(ser.Serialize(new Dictionary<string, object> { { "ok", false }, { "error", ex.Message } }));
      return 1;
    }
  }
}
