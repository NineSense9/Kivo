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

  [StructLayout(LayoutKind.Sequential)]
  struct INPUT {
    public uint type;
    public INPUTUNION U;
  }

  [StructLayout(LayoutKind.Explicit)]
  struct INPUTUNION {
    [FieldOffset(0)] public MOUSEINPUT mi;
    [FieldOffset(0)] public KEYBDINPUT ki;
    [FieldOffset(0)] public HARDWAREINPUT hi;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct MOUSEINPUT {
    public int dx;
    public int dy;
    public uint mouseData;
    public uint dwFlags;
    public uint time;
    public UIntPtr dwExtraInfo;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct KEYBDINPUT {
    public ushort wVk;
    public ushort wScan;
    public uint dwFlags;
    public uint time;
    public UIntPtr dwExtraInfo;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct HARDWAREINPUT {
    public uint uMsg;
    public ushort wParamL;
    public ushort wParamH;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct DROPFILES {
    public int pFiles;
    public int x;
    public int y;
    public int fNC;
    public int fWide;
  }

  delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll")] static extern bool IsChild(IntPtr parent, IntPtr child);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder name, int cap);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int maxCount);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] static extern IntPtr OpenInputDesktop(uint dwFlags, bool fInherit, uint dwDesiredAccess);
  [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr hDesktop);
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr hwnd, IntPtr hdcBlt, uint nFlags);
  [DllImport("user32.dll")] static extern IntPtr ChildWindowFromPointEx(IntPtr hwndParent, POINT pt, uint uFlags);
  [DllImport("user32.dll")] static extern bool ScreenToClient(IntPtr hWnd, ref POINT lpPoint);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr hWnd, uint Msg, IntPtr wParam, string lParam);
  [DllImport("user32.dll", EntryPoint = "SendMessage", CharSet = CharSet.Unicode)] static extern IntPtr SendMessageBuf(IntPtr hWnd, uint Msg, IntPtr wParam, StringBuilder lParam);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowLong(IntPtr hWnd, int nIndex);
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT lpPoint);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int nIndex);
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
  [DllImport("user32.dll", SetLastError = true)] static extern bool OpenClipboard(IntPtr hWndNewOwner);
  [DllImport("user32.dll", SetLastError = true)] static extern bool CloseClipboard();
  [DllImport("user32.dll", SetLastError = true)] static extern bool EmptyClipboard();
  [DllImport("user32.dll", SetLastError = true)] static extern IntPtr GetClipboardData(uint uFormat);
  [DllImport("user32.dll", SetLastError = true)] static extern IntPtr SetClipboardData(uint uFormat, IntPtr hMem);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr GlobalAlloc(uint uFlags, UIntPtr dwBytes);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr GlobalLock(IntPtr hMem);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool GlobalUnlock(IntPtr hMem);
  [DllImport("kernel32.dll", SetLastError = true)] static extern UIntPtr GlobalSize(IntPtr hMem);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr GlobalFree(IntPtr hMem);

  const uint INPUT_MOUSE = 0;
  const uint INPUT_KEYBOARD = 1;
  const uint MOUSEEVENTF_MOVE = 0x0001;
  const uint MOUSEEVENTF_ABSOLUTE = 0x8000;
  const uint MOUSEEVENTF_VIRTUALDESK = 0x4000;
  const uint KEYEVENTF_KEYUP = 0x0002;
  const uint KEYEVENTF_UNICODE = 0x0004;
  const ushort VK_BACK = 0x08;
  const ushort VK_RETURN = 0x0D;
  const ushort VK_SHIFT = 0x10;
  const ushort VK_CONTROL = 0x11;
  const ushort VK_A = 0x41;
  const ushort VK_V = 0x56;
  const int SM_XVIRTUALSCREEN = 76;
  const int SM_YVIRTUALSCREEN = 77;
  const int SM_CXVIRTUALSCREEN = 78;
  const int SM_CYVIRTUALSCREEN = 79;
  const uint CF_UNICODETEXT = 13;
  const uint CF_HDROP = 15;
  const uint GMEM_MOVEABLE = 0x0002;
  const uint GMEM_ZEROINIT = 0x0040;

  const int SW_RESTORE = 9;
  const int SW_SHOWNOACTIVATE = 4;
  const int GWL_STYLE = -16;
  const int ES_PASSWORD = 0x0020;
  const int ES_READONLY = 0x0800;
  const uint PW_RENDERFULLCONTENT = 0x00000002;
  const uint CWP_SKIPINVISIBLE = 0x0001;
  const uint CWP_SKIPDISABLED = 0x0002;

  const uint WM_SETTEXT = 0x000C;
  const uint WM_GETTEXT = 0x000D;
  const uint WM_GETTEXTLENGTH = 0x000E;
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
    public int CapturedAt = Environment.TickCount;
    public bool SampleTruncated;
    public bool MasksValid = true;
    public int ImageWidth;
    public int ImageHeight;
    public Dictionary<string, AutomationElement> ByRef = new Dictionary<string, AutomationElement>(StringComparer.OrdinalIgnoreCase);
    public Dictionary<string, AutomationElement> ByRuntimeId = new Dictionary<string, AutomationElement>(StringComparer.OrdinalIgnoreCase);
    public List<Rectangle> PasswordScreenRects = new List<Rectangle>();
  }

  static CachedSnapshot s_lastSnap = null;
  static int s_snapCounter = 0;

  // Retained 16x16 luminance grid & redacted pre-SoM BGRA frame for < 5ms visual delta ROI & dHash anchor relocation
  static IntPtr s_lastGridHwnd = IntPtr.Zero;
  static int s_lastGridW = 0;
  static int s_lastGridH = 0;
  static byte[] s_lastGrid16 = null;
  static byte[] s_lastRedactedBgra = null;
  static int s_lastRedactedStride = 0;

  static byte[] ExtractBgraPixels(Bitmap bmp, out int stride) {
    var rect = new Rectangle(0, 0, bmp.Width, bmp.Height);
    var data = bmp.LockBits(rect, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
    try {
      stride = Math.Abs(data.Stride);
      byte[] buf = new byte[stride * bmp.Height];
      Marshal.Copy(data.Scan0, buf, 0, buf.Length);
      return buf;
    } finally {
      bmp.UnlockBits(data);
    }
  }

  static byte[] ComputeGrid16x16(byte[] bgra, int stride, int w, int h) {
    byte[] grid = new byte[256];
    for (int gy = 0; gy < 16; gy++) {
      int y0 = (gy * h) / 16;
      int y1 = Math.Max(y0 + 1, ((gy + 1) * h) / 16);
      int yStep = Math.Max(1, (y1 - y0) / 4);
      for (int gx = 0; gx < 16; gx++) {
        int x0 = (gx * w) / 16;
        int x1 = Math.Max(x0 + 1, ((gx + 1) * w) / 16);
        int xStep = Math.Max(1, (x1 - x0) / 4);
        long sum = 0;
        int cnt = 0;
        for (int y = y0; y < y1; y += yStep) {
          int row = y * stride;
          for (int x = x0; x < x1; x += xStep) {
            int off = row + (x << 2);
            sum += (bgra[off] * 29 + bgra[off + 1] * 150 + bgra[off + 2] * 77) >> 8;
            cnt++;
          }
        }
        grid[gy * 16 + gx] = (byte)(cnt > 0 ? (sum / cnt) : 0);
      }
    }
    return grid;
  }

  static ulong ComputePatchDHash64(byte[] bgra, int stride, int w, int h, int cx, int cy, int halfSize) {
    int x0 = Math.Max(0, Math.Min(w - 1, cx - halfSize));
    int y0 = Math.Max(0, Math.Min(h - 1, cy - halfSize));
    int pw = Math.Max(9, Math.Min(w - x0, halfSize * 2));
    int ph = Math.Max(8, Math.Min(h - y0, halfSize * 2));
    int[] lum = new int[9 * 8];
    for (int gy = 0; gy < 8; gy++) {
      int py = Math.Min(h - 1, y0 + (gy * ph) / 8 + ph / 16);
      int row = py * stride;
      for (int gx = 0; gx < 9; gx++) {
        int px = Math.Min(w - 1, x0 + (gx * pw) / 9 + pw / 18);
        int off = row + (px << 2);
        lum[gy * 9 + gx] = (bgra[off] * 29 + bgra[off + 1] * 150 + bgra[off + 2] * 77) >> 8;
      }
    }
    ulong hash = 0;
    int bit = 0;
    for (int gy = 0; gy < 8; gy++) {
      for (int gx = 0; gx < 8; gx++) {
        if (lum[gy * 9 + gx] < lum[gy * 9 + gx + 1]) hash |= (1UL << bit);
        bit++;
      }
    }
    return hash;
  }

  static int PopCount64(ulong x) {
    int c = 0;
    while (x != 0) { x &= (x - 1); c++; }
    return c;
  }

  // Compact 252-byte multi-feature visual patch descriptor (exact area box-averaged for zero Nyquist aliasing):
  //   [0..143]   = 12x12 grayscale luminance box means (for ZNCC shape matching)
  //   [144..251] = 6x6x3 RGB color box means (for color discrimination: e.g. blue Send vs red Delete)
  static byte[] ComputeVisualPatchDescriptor(byte[] bgra, int stride, int w, int h, int cx, int cy, int halfSize) {
    byte[] desc = new byte[144 + 108];
    int x0 = Math.Max(0, Math.Min(w - 1, cx - halfSize));
    int y0 = Math.Max(0, Math.Min(h - 1, cy - halfSize));
    int pw = Math.Max(12, Math.Min(w - x0, halfSize * 2));
    int ph = Math.Max(12, Math.Min(h - y0, halfSize * 2));

    // Exact area-averaged 12x12 luminance cells
    for (int gy = 0; gy < 12; gy++) {
      int ry0 = y0 + (gy * ph) / 12;
      int ry1 = Math.Min(h, Math.Max(ry0 + 1, y0 + ((gy + 1) * ph) / 12));
      for (int gx = 0; gx < 12; gx++) {
        int rx0 = x0 + (gx * pw) / 12;
        int rx1 = Math.Min(w, Math.Max(rx0 + 1, x0 + ((gx + 1) * pw) / 12));
        int sum = 0;
        int cnt = 0;
        for (int y = ry0; y < ry1; y++) {
          int row = y * stride;
          for (int x = rx0; x < rx1; x++) {
            int o = row + (x << 2);
            sum += (bgra[o] * 29 + bgra[o + 1] * 150 + bgra[o + 2] * 77) >> 8;
            cnt++;
          }
        }
        desc[gy * 12 + gx] = (byte)(cnt > 0 ? (sum / cnt) : 0);
      }
    }

    // Exact area-averaged 6x6 RGB color grid
    int cOff = 144;
    for (int gy = 0; gy < 6; gy++) {
      int ry0 = y0 + (gy * ph) / 6;
      int ry1 = Math.Min(h, Math.Max(ry0 + 1, y0 + ((gy + 1) * ph) / 6));
      for (int gx = 0; gx < 6; gx++) {
        int rx0 = x0 + (gx * pw) / 6;
        int rx1 = Math.Min(w, Math.Max(rx0 + 1, x0 + ((gx + 1) * pw) / 6));
        int sr = 0, sg = 0, sb = 0, cnt = 0;
        for (int y = ry0; y < ry1; y++) {
          int row = y * stride;
          for (int x = rx0; x < rx1; x++) {
            int o = row + (x << 2);
            sb += bgra[o];
            sg += bgra[o + 1];
            sr += bgra[o + 2];
            cnt++;
          }
        }
        desc[cOff++] = (byte)(cnt > 0 ? (sr / cnt) : 0);
        desc[cOff++] = (byte)(cnt > 0 ? (sg / cnt) : 0);
        desc[cOff++] = (byte)(cnt > 0 ? (sb / cnt) : 0);
      }
    }
    return desc;
  }

  static double PatchLumStdDev(byte[] desc) {
    double mean = 0;
    for (int i = 0; i < 144; i++) mean += desc[i];
    mean /= 144.0;
    double v = 0;
    for (int i = 0; i < 144; i++) {
      double d = desc[i] - mean;
      v += d * d;
    }
    return Math.Sqrt(v / 144.0);
  }

  // Shi-Tomasi 2D structure-tensor minimum eigenvalue sqrt(lambda_min) on the 12x12 patch:
  // distinguishes true 2D icons/buttons/text from degenerate 1D borders/scrollbars (Aperture Problem).
  static double PatchCornerStrength(byte[] desc) {
    double sxx = 0, syy = 0, sxy = 0;
    for (int y = 1; y < 11; y++) {
      for (int x = 1; x < 11; x++) {
        double gx = 0.5 * ((int)desc[y * 12 + (x + 1)] - (int)desc[y * 12 + (x - 1)]);
        double gy = 0.5 * ((int)desc[(y + 1) * 12 + x] - (int)desc[(y - 1) * 12 + x]);
        sxx += gx * gx;
        syy += gy * gy;
        sxy += gx * gy;
      }
    }
    sxx /= 100.0; syy /= 100.0; sxy /= 100.0;
    double trace = sxx + syy;
    double diff = sxx - syy;
    double disc = Math.Sqrt(Math.Max(0.0, diff * diff + 4.0 * sxy * sxy));
    double lambdaMin = 0.5 * (trace - disc);
    return Math.Sqrt(Math.Max(0.0, lambdaMin));
  }

  // Multiplicative Zero-Mean Normalized Cross-Correlation (shape) x RGB Color Gate:
  // requires BOTH matching 2D glyph/icon shape AND matching RGB color (prevents confusing Green "Confirm" vs Red "Delete").
  static double ScorePatchZnccColor(byte[] tmpl, double tmplMean, double tmplNorm, bool lowContrast, byte[] cand) {
    double colorDiff = 0;
    for (int i = 144; i < 252; i++) {
      colorDiff += Math.Abs((int)tmpl[i] - (int)cand[i]);
    }
    double colorSim = 1.0 - (colorDiff / (108.0 * 255.0));
    if (lowContrast || tmplNorm < 1e-6) {
      return colorSim * 0.5; // penalize flat featureless patches so ambiguous white space cannot score high
    }

    double cMean = 0;
    for (int i = 0; i < 144; i++) cMean += cand[i];
    cMean /= 144.0;

    double dot = 0;
    double cSq = 0;
    for (int i = 0; i < 144; i++) {
      double dt = tmpl[i] - tmplMean;
      double dc = cand[i] - cMean;
      dot += dt * dc;
      cSq += dc * dc;
    }
    if (cSq < 1e-6) return 0.0;
    double zncc = dot / (tmplNorm * Math.Sqrt(cSq));
    if (zncc < 0) zncc = 0;
    return zncc * (0.50 + 0.50 * colorSim);
  }

  static Dictionary<string, object> ComputePatchHashCommand(Dictionary<string, object> req) {
    IntPtr h = ParseHwnd(req.ContainsKey("hwnd") ? Convert.ToString(req["hwnd"]) : "");
    int rx = req.ContainsKey("rx") ? Convert.ToInt32(req["rx"]) : 500;
    int ry = req.ContainsKey("ry") ? Convert.ToInt32(req["ry"]) : 500;
    int halfSize = req.ContainsKey("halfSize") ? Math.Max(16, Math.Min(64, Convert.ToInt32(req["halfSize"]))) : 32;
    if (s_lastRedactedBgra == null || s_lastGridHwnd != h || s_lastGridW <= 0 || s_lastGridH <= 0) {
      return Block("STALE_SNAPSHOT", "请先采集一次目标窗口画面再提取视觉锚点");
    }
    int cx = (int)Math.Round((Math.Max(0, Math.Min(999, rx)) / 999.0) * (s_lastGridW - 1));
    int cy = (int)Math.Round((Math.Max(0, Math.Min(999, ry)) / 999.0) * (s_lastGridH - 1));
    ulong hash = ComputePatchDHash64(s_lastRedactedBgra, s_lastRedactedStride, s_lastGridW, s_lastGridH, cx, cy, halfSize);
    byte[] desc = ComputeVisualPatchDescriptor(s_lastRedactedBgra, s_lastRedactedStride, s_lastGridW, s_lastGridH, cx, cy, halfSize);
    double stdDev = PatchLumStdDev(desc);
    double corner = PatchCornerStrength(desc);
    return new Dictionary<string, object> {
      { "ok", true },
      { "patchHash64", hash.ToString("x16") },
      { "patchDescriptor", Convert.ToBase64String(desc) },
      { "patchStdDev", Math.Round(stdDev, 2) },
      { "cornerStrength", Math.Round(corner, 2) },
      { "is2DFeature", stdDev >= 6.0 && corner >= 5.0 },
      { "lowContrast", stdDev < 6.0 },
      { "rx", rx },
      { "ry", ry }
    };
  }

  // O(1) Summed-Area Table (Integral Image) exact 6x6 coarse luminance + 6x6 RGB scorer
  static double ScoreCoarse6FromSat(
    int[] satY, int[] satR, int[] satG, int[] satB, int satW,
    int ax, int ay, int[] off6, int[] area6,
    byte[] tmpl6, double t6Mean, double t6Norm, byte[] tmplRgb, byte[] bufY6
  ) {
    double colorDiff = 0;
    double cMean = 0;
    int cOff = 144;
    for (int gy = 0; gy < 6; gy++) {
      int r0 = (ay + off6[gy]) * satW;
      int r1 = (ay + off6[gy + 1]) * satW;
      int dy = off6[gy + 1] - off6[gy];
      for (int gx = 0; gx < 6; gx++) {
        int c0 = ax + off6[gx];
        int c1 = ax + off6[gx + 1];
        int area = area6[gy * 6 + gx];
        int sy = satY[r1 + c1] - satY[r0 + c1] - satY[r1 + c0] + satY[r0 + c0];
        int sr = satR[r1 + c1] - satR[r0 + c1] - satR[r1 + c0] + satR[r0 + c0];
        int sg = satG[r1 + c1] - satG[r0 + c1] - satG[r1 + c0] + satG[r0 + c0];
        int sb = satB[r1 + c1] - satB[r0 + c1] - satB[r1 + c0] + satB[r0 + c0];
        int yv = sy / area;
        bufY6[gy * 6 + gx] = (byte)yv;
        cMean += yv;
        colorDiff += Math.Abs((int)tmplRgb[cOff++] - (sr / area));
        colorDiff += Math.Abs((int)tmplRgb[cOff++] - (sg / area));
        colorDiff += Math.Abs((int)tmplRgb[cOff++] - (sb / area));
      }
    }
    double colorSim = 1.0 - (colorDiff / (108.0 * 255.0));
    if (t6Norm < 1e-6) return colorSim * 0.5;
    cMean /= 36.0;
    double dot = 0, cSq = 0;
    for (int i = 0; i < 36; i++) {
      double dt = tmpl6[i] - t6Mean;
      double dc = bufY6[i] - cMean;
      dot += dt * dc;
      cSq += dc * dc;
    }
    if (cSq < 1e-6) return 0.0;
    double zncc = dot / (t6Norm * Math.Sqrt(cSq));
    if (zncc < 0) zncc = 0;
    return zncc * (0.50 + 0.50 * colorSim);
  }

  // O(1) Summed-Area Table exact 12x12 luminance + 6x6 RGB descriptor fill (zero GC allocation in hot loop)
  static void FillFineDescFromSat(
    int[] satY, int[] satR, int[] satG, int[] satB, int satW,
    int ax, int ay, int[] off12, int[] area12, int[] off6, int[] area6,
    byte[] outDesc
  ) {
    for (int gy = 0; gy < 12; gy++) {
      int r0 = (ay + off12[gy]) * satW;
      int r1 = (ay + off12[gy + 1]) * satW;
      for (int gx = 0; gx < 12; gx++) {
        int c0 = ax + off12[gx];
        int c1 = ax + off12[gx + 1];
        int sy = satY[r1 + c1] - satY[r0 + c1] - satY[r1 + c0] + satY[r0 + c0];
        outDesc[gy * 12 + gx] = (byte)(sy / area12[gy * 12 + gx]);
      }
    }
    int cOff = 144;
    for (int gy = 0; gy < 6; gy++) {
      int r0 = (ay + off6[gy]) * satW;
      int r1 = (ay + off6[gy + 1]) * satW;
      for (int gx = 0; gx < 6; gx++) {
        int c0 = ax + off6[gx];
        int c1 = ax + off6[gx + 1];
        int area = area6[gy * 6 + gx];
        outDesc[cOff++] = (byte)((satR[r1 + c1] - satR[r0 + c1] - satR[r1 + c0] + satR[r0 + c0]) / area);
        outDesc[cOff++] = (byte)((satG[r1 + c1] - satG[r0 + c1] - satG[r1 + c0] + satG[r0 + c0]) / area);
        outDesc[cOff++] = (byte)((satB[r1 + c1] - satB[r0 + c1] - satB[r1 + c0] + satB[r0 + c0]) / area);
      }
    }
  }

  static Dictionary<string, object> RelocateVisualAnchorCommand(Dictionary<string, object> req) {
    IntPtr h = ParseHwnd(req.ContainsKey("hwnd") ? Convert.ToString(req["hwnd"]) : "");
    int rx = req.ContainsKey("rx") ? Convert.ToInt32(req["rx"]) : 500;
    int ry = req.ContainsKey("ry") ? Convert.ToInt32(req["ry"]) : 500;
    int maxHamming = req.ContainsKey("maxHamming") ? Convert.ToInt32(req["maxHamming"]) : 12;
    int radiusPx = req.ContainsKey("radiusPx") ? Math.Min(320, Math.Max(16, Convert.ToInt32(req["radiusPx"]))) : 140;
    int halfSize = req.ContainsKey("halfSize") ? Math.Max(16, Math.Min(64, Convert.ToInt32(req["halfSize"]))) : 32;
    double minScore = req.ContainsKey("minScore") ? Convert.ToDouble(req["minScore"]) : 0.85;
    double minMargin = req.ContainsKey("minMargin") ? Convert.ToDouble(req["minMargin"]) : 0.05;
    string mode = req.ContainsKey("mode") ? Convert.ToString(req["mode"]).ToLowerInvariant() : "auto";
    string descB64 = req.ContainsKey("patchDescriptor") ? Convert.ToString(req["patchDescriptor"]) : "";
    string hex = req.ContainsKey("patchHash64") ? Convert.ToString(req["patchHash64"]) : "";

    if (s_lastRedactedBgra == null || s_lastGridHwnd != h || s_lastGridW <= 0 || s_lastGridH <= 0) {
      return Block("STALE_SNAPSHOT", "请先采集一次目标窗口画面再重定位视觉锚点");
    }
    int baseX = (int)Math.Round((Math.Max(0, Math.Min(999, rx)) / 999.0) * (s_lastGridW - 1));
    int baseY = (int)Math.Round((Math.Max(0, Math.Min(999, ry)) / 999.0) * (s_lastGridH - 1));

    // Preferred mode: Exact 2D Integral Image (SAT) Multi-Channel Pyramid:
    //   Stage 1: Exact 6x6 SAT ZNCC + 6x6 SAT RGB at stride 4 (zero Nyquist aliasing on 1px UI text)
    //   Stage 2: Top-12 NMS peaks + center seed refined via exact 12x12 SAT ZNCC + 6x6 RGB (stride 2 -> stride 1)
    //   Stage 3: Refined Lowe's Peak-to-Second-Peak Margin Rejection (>= 20px separation)
    if (!string.IsNullOrEmpty(descB64) && mode != "dhash_legacy") {
      byte[] tmpl;
      try { tmpl = Convert.FromBase64String(descB64); } catch { return Block("INVALID_DESCRIPTOR", "视觉特征向量格式无效"); }
      if (tmpl.Length != 252) return Block("INVALID_DESCRIPTOR", "视觉特征向量长度无效");

      double tmplMean = 0;
      for (int i = 0; i < 144; i++) tmplMean += tmpl[i];
      tmplMean /= 144.0;
      double tmplSq = 0;
      for (int i = 0; i < 144; i++) { double d = tmpl[i] - tmplMean; tmplSq += d * d; }
      double tmplNorm = Math.Sqrt(tmplSq);
      bool lowContrast = Math.Sqrt(tmplSq / 144.0) < 6.0;

      if (lowContrast) {
        return new Dictionary<string, object> {
          { "ok", true }, { "mode", "zncc_color" }, { "found", false }, { "ambiguous", false }, { "lowContrast", true },
          { "score", 0.0 }, { "secondBestScore", 0.0 }, { "margin", 0.0 }, { "rx", rx }, { "ry", ry }, { "px", baseX }, { "py", baseY }, { "hamming", 64 }
        };
      }

      int minX = Math.Max(halfSize, baseX - radiusPx);
      int maxX = Math.Min(s_lastGridW - halfSize - 1, baseX + radiusPx);
      int minY = Math.Max(halfSize, baseY - radiusPx);
      int maxY = Math.Min(s_lastGridH - halfSize - 1, baseY + radiusPx);
      if (minX > maxX || minY > maxY) {
        return new Dictionary<string, object> {
          { "ok", true }, { "mode", "zncc_color" }, { "found", false }, { "ambiguous", false }, { "lowContrast", false },
          { "score", 0.0 }, { "secondBestScore", 0.0 }, { "margin", 0.0 }, { "rx", rx }, { "ry", ry }, { "px", baseX }, { "py", baseY }, { "hamming", 64 }
        };
      }

      // Build 4-channel 2D Summed-Area Tables (Y, R, G, B) over the search ROI in a single pass (<0.8 ms)
      int roiX0 = minX - halfSize;
      int roiY0 = minY - halfSize;
      int roiX1 = Math.Min(s_lastGridW, maxX + halfSize);
      int roiY1 = Math.Min(s_lastGridH, maxY + halfSize);
      int roiW = roiX1 - roiX0;
      int roiH = roiY1 - roiY0;
      int satW = roiW + 1;
      int[] satY = new int[satW * (roiH + 1)];
      int[] satR = new int[satW * (roiH + 1)];
      int[] satG = new int[satW * (roiH + 1)];
      int[] satB = new int[satW * (roiH + 1)];
      for (int y = 0; y < roiH; y++) {
        int srcRow = (roiY0 + y) * s_lastRedactedStride;
        int prevRow = y * satW;
        int curRow = (y + 1) * satW;
        int accY = 0, accR = 0, accG = 0, accB = 0;
        for (int x = 0; x < roiW; x++) {
          int o = srcRow + ((roiX0 + x) << 2);
          int b = s_lastRedactedBgra[o];
          int g = s_lastRedactedBgra[o + 1];
          int r = s_lastRedactedBgra[o + 2];
          accY += (b * 29 + g * 150 + r * 77) >> 8;
          accR += r;
          accG += g;
          accB += b;
          int idx = curRow + x + 1;
          int pIdx = prevRow + x + 1;
          satY[idx] = satY[pIdx] + accY;
          satR[idx] = satR[pIdx] + accR;
          satG[idx] = satG[pIdx] + accG;
          satB[idx] = satB[pIdx] + accB;
        }
      }

      // Precompute exact cell offsets & areas for pw = ph = halfSize * 2 (strict 2:1 dyadic 12x12 -> 6x6 pyramid)
      int patchSide = halfSize * 2;
      int[] off6 = new int[7];
      for (int k = 0; k <= 6; k++) off6[k] = (k * patchSide) / 6;
      int[] area6 = new int[36];
      for (int gy = 0; gy < 6; gy++) {
        int dy = Math.Max(1, off6[gy + 1] - off6[gy]);
        for (int gx = 0; gx < 6; gx++) area6[gy * 6 + gx] = dy * Math.Max(1, off6[gx + 1] - off6[gx]);
      }
      int[] off12 = new int[13];
      for (int k = 0; k <= 12; k++) off12[k] = (k * patchSide) / 12;
      int[] area12 = new int[144];
      for (int gy = 0; gy < 12; gy++) {
        int dy = Math.Max(1, off12[gy + 1] - off12[gy]);
        for (int gx = 0; gx < 12; gx++) area12[gy * 12 + gx] = dy * Math.Max(1, off12[gx + 1] - off12[gx]);
      }

      // Exact 2x2 dyadic downsample of tmpl 12x12 -> 6x6 (matches SAT 6x6 partition identically!)
      byte[] tmpl6 = new byte[36];
      double t6Mean = 0;
      for (int gy = 0; gy < 6; gy++) {
        for (int gx = 0; gx < 6; gx++) {
          int v = ((int)tmpl[(gy * 2) * 12 + (gx * 2)]
            + (int)tmpl[(gy * 2) * 12 + (gx * 2 + 1)]
            + (int)tmpl[(gy * 2 + 1) * 12 + (gx * 2)]
            + (int)tmpl[(gy * 2 + 1) * 12 + (gx * 2 + 1)]) >> 2;
          tmpl6[gy * 6 + gx] = (byte)v;
          t6Mean += v;
        }
      }
      t6Mean /= 36.0;
      double t6Sq = 0;
      for (int i = 0; i < 36; i++) { double d = tmpl6[i] - t6Mean; t6Sq += d * d; }
      double t6Norm = Math.Sqrt(t6Sq);

      // Stage 1: Exact 6x6 SAT ZNCC + Color scan at stride 4 (Nyquist-safe across crisp 1px dark-mode text)
      byte[] bufY6 = new byte[36];
      var allCoarse = new List<Tuple<double, int, int>>(2048);
      for (int y = minY; y <= maxY; y += 4) {
        int ay = (y - halfSize) - roiY0;
        for (int x = minX; x <= maxX; x += 4) {
          int ax = (x - halfSize) - roiX0;
          double sc = ScoreCoarse6FromSat(satY, satR, satG, satB, satW, ax, ay, off6, area6, tmpl6, t6Mean, t6Norm, tmpl, bufY6);
          if (sc >= 0.45) allCoarse.Add(Tuple.Create(sc, x, y));
        }
      }
      allCoarse.Sort((a, b) => b.Item1.CompareTo(a.Item1));

      // Non-maximum suppression: pick Top-12 spatially distinct coarse peaks (min separation 20 px)
      var topSeeds = new List<Tuple<int, int>>(13);
      for (int i = 0; i < allCoarse.Count && topSeeds.Count < 12; i++) {
        int cx = allCoarse[i].Item2;
        int cy = allCoarse[i].Item3;
        bool tooClose = false;
        for (int j = 0; j < topSeeds.Count; j++) {
          int dx = cx - topSeeds[j].Item1;
          int dy = cy - topSeeds[j].Item2;
          if (dx * dx + dy * dy < 20 * 20) { tooClose = true; break; }
        }
        if (!tooClose) topSeeds.Add(Tuple.Create(cx, cy));
      }
      // Add clamped center seed AFTER NMS so it never steals a slot or suppresses true nearby peaks
      int cBaseX = Math.Max(minX, Math.Min(maxX, baseX));
      int cBaseY = Math.Max(minY, Math.Min(maxY, baseY));
      topSeeds.Add(Tuple.Create(cBaseX, cBaseY));

      // Stage 2: Exact 12x12 SAT ZNCC + 6x6 RGB fine refinement (stride 2 -> stride 1) on every seed
      byte[] fineBuf = new byte[252];
      var refinedPeaks = new List<Tuple<double, int, int>>(topSeeds.Count);
      for (int si = 0; si < topSeeds.Count; si++) {
        int sx = topSeeds[si].Item1;
        int sy = topSeeds[si].Item2;
        double localBest = -1.0;
        int lx = sx, ly = sy;
        int rMinX = Math.Max(minX, sx - 6);
        int rMaxX = Math.Min(maxX, sx + 6);
        int rMinY = Math.Max(minY, sy - 6);
        int rMaxY = Math.Min(maxY, sy + 6);
        for (int y = rMinY; y <= rMaxY; y += 2) {
          int ay = (y - halfSize) - roiY0;
          for (int x = rMinX; x <= rMaxX; x += 2) {
            int ax = (x - halfSize) - roiX0;
            FillFineDescFromSat(satY, satR, satG, satB, satW, ax, ay, off12, area12, off6, area6, fineBuf);
            double sc = ScorePatchZnccColor(tmpl, tmplMean, tmplNorm, false, fineBuf);
            if (sc > localBest) { localBest = sc; lx = x; ly = y; }
          }
        }
        int sMinX = Math.Max(minX, lx - 2);
        int sMaxX = Math.Min(maxX, lx + 2);
        int sMinY = Math.Max(minY, ly - 2);
        int sMaxY = Math.Min(maxY, ly + 2);
        for (int y = sMinY; y <= sMaxY; y++) {
          int ay = (y - halfSize) - roiY0;
          for (int x = sMinX; x <= sMaxX; x++) {
            int ax = (x - halfSize) - roiX0;
            FillFineDescFromSat(satY, satR, satG, satB, satW, ax, ay, off12, area12, off6, area6, fineBuf);
            double sc = ScorePatchZnccColor(tmpl, tmplMean, tmplNorm, false, fineBuf);
            if (sc > localBest) { localBest = sc; lx = x; ly = y; }
          }
        }
        refinedPeaks.Add(Tuple.Create(localBest, lx, ly));
      }

      refinedPeaks.Sort((a, b) => b.Item1.CompareTo(a.Item1));
      double bestScore = refinedPeaks.Count > 0 ? refinedPeaks[0].Item1 : 0.0;
      int bestX = refinedPeaks.Count > 0 ? refinedPeaks[0].Item2 : baseX;
      int bestY = refinedPeaks.Count > 0 ? refinedPeaks[0].Item3 : baseY;

      // Stage 3: True Refined Lowe's Margin Test with non-self-overlapping exclusion radius (>= 1.4 * halfSize, min 36px)
      // Prevents a 69%-overlapping self-lobe on the SAME button from causing false ambiguity, while still catching adjacent duplicates!
      int loweSep = Math.Max(36, (int)(halfSize * 1.4));
      int loweSepSq = loweSep * loweSep;
      double secondBest = 0.0;
      for (int i = 1; i < refinedPeaks.Count; i++) {
        int dx = refinedPeaks[i].Item2 - bestX;
        int dy = refinedPeaks[i].Item3 - bestY;
        if (dx * dx + dy * dy >= loweSepSq) {
          secondBest = refinedPeaks[i].Item1;
          break;
        }
      }
      double margin = Math.Max(0.0, bestScore - secondBest);
      bool ambiguous = bestScore >= minScore && margin < minMargin;
      bool found = bestScore >= minScore && !ambiguous;

      int outRx = Math.Max(0, Math.Min(999, (int)Math.Round((bestX * 999.0) / Math.Max(1, s_lastGridW - 1))));
      int outRy = Math.Max(0, Math.Min(999, (int)Math.Round((bestY * 999.0) / Math.Max(1, s_lastGridH - 1))));
      return new Dictionary<string, object> {
        { "ok", true },
        { "mode", "zncc_color" },
        { "found", found },
        { "ambiguous", ambiguous },
        { "lowContrast", false },
        { "score", Math.Round(bestScore, 4) },
        { "secondBestScore", Math.Round(secondBest, 4) },
        { "margin", Math.Round(margin, 4) },
        { "rx", outRx },
        { "ry", outRy },
        { "px", bestX },
        { "py", bestY },
        { "hamming", (int)Math.Round((1.0 - Math.Max(0.0, Math.Min(1.0, bestScore))) * 64.0) }
      };
    }

    // Legacy 64-bit dHash fallback (retained for backwards compatibility & A/B ablation)
    ulong targetHash;
    if (string.IsNullOrEmpty(hex) || !ulong.TryParse(hex, System.Globalization.NumberStyles.HexNumber, null, out targetHash)) {
      return Block("INVALID_HASH", "视觉锚点指纹格式无效");
    }

    int bestDist = PopCount64(ComputePatchDHash64(s_lastRedactedBgra, s_lastRedactedStride, s_lastGridW, s_lastGridH, baseX, baseY, halfSize) ^ targetHash);
    int dBestX = baseX;
    int dBestY = baseY;

    if (bestDist > Math.Min(6, maxHamming)) {
      int minX = Math.Max(halfSize, baseX - radiusPx);
      int maxX = Math.Min(s_lastGridW - halfSize - 1, baseX + radiusPx);
      int minY = Math.Max(halfSize, baseY - radiusPx);
      int maxY = Math.Min(s_lastGridH - halfSize - 1, baseY + radiusPx);
      for (int y = minY; y <= maxY; y += 8) {
        for (int x = minX; x <= maxX; x += 8) {
          int d = PopCount64(ComputePatchDHash64(s_lastRedactedBgra, s_lastRedactedStride, s_lastGridW, s_lastGridH, x, y, halfSize) ^ targetHash);
          if (d < bestDist) { bestDist = d; dBestX = x; dBestY = y; }
        }
      }
      int rMinX = Math.Max(halfSize, dBestX - 8);
      int rMaxX = Math.Min(s_lastGridW - halfSize - 1, dBestX + 8);
      int rMinY = Math.Max(halfSize, dBestY - 8);
      int rMaxY = Math.Min(s_lastGridH - halfSize - 1, dBestY + 8);
      for (int y = rMinY; y <= rMaxY; y += 2) {
        for (int x = rMinX; x <= rMaxX; x += 2) {
          int d = PopCount64(ComputePatchDHash64(s_lastRedactedBgra, s_lastRedactedStride, s_lastGridW, s_lastGridH, x, y, halfSize) ^ targetHash);
          if (d < bestDist) { bestDist = d; dBestX = x; dBestY = y; }
        }
      }
    }

    int lOutRx = Math.Max(0, Math.Min(999, (int)Math.Round((dBestX * 999.0) / Math.Max(1, s_lastGridW - 1))));
    int lOutRy = Math.Max(0, Math.Min(999, (int)Math.Round((dBestY * 999.0) / Math.Max(1, s_lastGridH - 1))));
    return new Dictionary<string, object> {
      { "ok", true },
      { "mode", "dhash_legacy" },
      { "found", bestDist <= maxHamming },
      { "rx", lOutRx },
      { "ry", lOutRy },
      { "px", dBestX },
      { "py", dBestY },
      { "hamming", bestDist }
    };
  }

  // Fast single-window PrintWindow BGRA snapshot helper for post-action L2 pixel-effect verification
  static byte[] CaptureWindowBgraQuick(IntPtr h, int w, int hh, out int stride) {
    stride = 0;
    try {
      using (var bmp = new Bitmap(w, hh, PixelFormat.Format32bppArgb)) {
        bool ok = false;
        using (var g = Graphics.FromImage(bmp)) {
          IntPtr hdc = g.GetHdc();
          try {
            ok = PrintWindow(h, hdc, PW_RENDERFULLCONTENT);
            if (!ok) ok = PrintWindow(h, hdc, 0);
          } finally {
            g.ReleaseHdc(hdc);
          }
        }
        if (!ok) return null;
        return ExtractBgraPixels(bmp, out stride);
      }
    } catch {
      return null;
    }
  }

  static int CountChangedPixelsInBand(byte[] before, byte[] after, int stride, int w, int hh, int cx, int cy, int halfW, int halfH) {
    if (before == null || after == null || before.Length != after.Length) return -1;
    int x0 = Math.Max(0, cx - halfW);
    int x1 = Math.Min(w - 1, cx + halfW);
    int y0 = Math.Max(0, cy - halfH);
    int y1 = Math.Min(hh - 1, cy + halfH);
    int changed = 0;
    for (int y = y0; y <= y1; y += 2) {
      int row = y * stride;
      for (int x = x0; x <= x1; x += 2) {
        int o = row + (x << 2);
        int diff = Math.Abs((int)before[o] - (int)after[o])
          + Math.Abs((int)before[o + 1] - (int)after[o + 1])
          + Math.Abs((int)before[o + 2] - (int)after[o + 2]);
        if (diff > 24) changed++;
      }
    }
    return changed;
  }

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
    if (expectedPid <= 0 || (int)actualPid != expectedPid) return false;
    title = GetTitle(h);
    procName = GetProcessName(actualPid);
    return GetWindowRect(h, out rect) && rect.Right > rect.Left && rect.Bottom > rect.Top;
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

  static bool SameRect(RECT a, RECT b) {
    return a.Left == b.Left && a.Top == b.Top && a.Right == b.Right && a.Bottom == b.Bottom;
  }

  static Dictionary<string, object> Block(string code, string reason) {
    return new Dictionary<string,object> {
      { "ok", false }, { "code", code }, { "error", reason }, { "changed", false }, { "verified", false },
      { "systemPointerMoved", false },
      { "windowIdentityValid", code != "WINDOW_CHANGED" && code != "FOCUS_LOST" }
    };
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
          { "title", title },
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

  static bool AddMask(CachedSnapshot snap, System.Windows.Rect b, bool offscreen) {
    if (b.IsEmpty || b.Width <= 0 || b.Height <= 0) return offscreen;
    if (!(b.Left >= Int32.MinValue && b.Right <= Int32.MaxValue &&
          b.Top >= Int32.MinValue && b.Bottom <= Int32.MaxValue)) return false;
    var rect = Rectangle.FromLTRB((int)Math.Floor(b.Left), (int)Math.Floor(b.Top),
      (int)Math.Ceiling(b.Right), (int)Math.Ceiling(b.Bottom));
    if (rect.Width <= 0 || rect.Height <= 0) return false;
    if (!snap.PasswordScreenRects.Contains(rect)) snap.PasswordScreenRects.Add(rect);
    return true;
  }

  static bool IsAllowlistedEditorProcess(string proc) {
    string p = (proc ?? "").ToLowerInvariant();
    return p == "notepad.exe" || p == "code.exe" || p == "wps.exe" || p == "winword.exe";
  }

  static bool IsDirtyEditorTitle(string proc, string baseTitle, string liveTitle) {
    if (string.IsNullOrEmpty(baseTitle) || string.IsNullOrEmpty(liveTitle) || !IsAllowlistedEditorProcess(proc)) return false;
    if (liveTitle == baseTitle) return true;
    if (liveTitle[0] != '*' && liveTitle[0] != '\u25CF') return false;
    return liveTitle.Substring(1).TrimStart() == baseTitle;
  }

  static bool IsChatAppProcess(string proc) {
    string p = (proc ?? "").ToLowerInvariant();
    return p == "weixin.exe" || p == "wechat.exe" || p == "qq.exe" || p == "telegram.exe" ||
      p == "dingtalk.exe" || p == "feishu.exe" || p == "lark.exe" || p == "discord.exe";
  }

  static bool IsSelfDrawnProcess(string proc) {
    if (IsChatAppProcess(proc)) return true;
    string p = (proc ?? "").ToLowerInvariant();
    return p == "unity.exe" || p == "unreal.exe" || p == "photoshop.exe" || p == "blender.exe" || p == "figma.exe" || p == "gameviewer.exe";
  }

  static bool IsLeafControlType(string ct) {
    return ct == "Text" || ct == "Image" || ct == "Separator" || ct == "ScrollBar" || ct == "Thumb";
  }

  static string FormatRuntimeIdArray(int[] rid) {
    if (rid == null || rid.Length == 0) return "";
    var sb = new StringBuilder();
    for (int i = 0; i < rid.Length; i++) {
      if (i > 0) sb.Append('/');
      sb.Append(rid[i]);
    }
    return sb.ToString();
  }

  // Coverage must not inherit the model's depth, sibling or node budget.
  // Retrieve only identifying properties and bounds, never values.
  // IsPasswordProperty catches password fields of ANY ControlType (including Custom),
  // avoiding slow full-subtree Custom layout sweeps in Qt/Chromium trees.
  static bool RefreshMasks(CachedSnapshot snap, AutomationElement root) {
    if (root == null || !snap.MasksValid) return false;
    try {
      var filter = new OrCondition(
        new PropertyCondition(AutomationElement.IsPasswordProperty, true),
        new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Edit),
        new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Document));
      var props = new CacheRequest();
      props.TreeScope = TreeScope.Element;
      props.TreeFilter = Automation.ControlViewCondition;
      props.Add(AutomationElement.IsPasswordProperty);
      props.Add(AutomationElement.ControlTypeProperty);
      props.Add(AutomationElement.NameProperty);
      props.Add(AutomationElement.AutomationIdProperty);
      props.Add(AutomationElement.IsOffscreenProperty);
      props.Add(AutomationElement.BoundingRectangleProperty);
      using (props.Activate()) {
        foreach (AutomationElement e in root.FindAll(TreeScope.Subtree, filter)) {
          var c = e.Cached;
          if (LooksLikePasswordControl(c.IsPassword, ShortControlType(c.ControlType), c.Name, c.AutomationId)
              && !AddMask(snap, c.BoundingRectangle, c.IsOffscreen)) return false;
        }
      }
      return true;
    } catch { return false; }
  }

  static CacheRequest BuildTreeCacheRequest() {
    var cr = new CacheRequest();
    cr.TreeScope = TreeScope.Element | TreeScope.Children;
    cr.TreeFilter = Automation.ControlViewCondition;
    cr.Add(AutomationElement.ControlTypeProperty);
    cr.Add(AutomationElement.NameProperty);
    cr.Add(AutomationElement.AutomationIdProperty);
    cr.Add(AutomationElement.ClassNameProperty);
    cr.Add(AutomationElement.IsPasswordProperty);
    cr.Add(AutomationElement.IsEnabledProperty);
    cr.Add(AutomationElement.HasKeyboardFocusProperty);
    cr.Add(AutomationElement.IsOffscreenProperty);
    cr.Add(AutomationElement.BoundingRectangleProperty);
    cr.Add(AutomationElement.RuntimeIdProperty);
    cr.Add(AutomationElement.NativeWindowHandleProperty);
    cr.Add(AutomationElement.IsInvokePatternAvailableProperty);
    cr.Add(AutomationElement.IsValuePatternAvailableProperty);
    cr.Add(AutomationElement.IsTextPatternAvailableProperty);
    cr.Add(AutomationElement.IsTogglePatternAvailableProperty);
    cr.Add(AutomationElement.IsSelectionItemPatternAvailableProperty);
    cr.Add(AutomationElement.IsExpandCollapsePatternAvailableProperty);
    cr.Add(AutomationElement.IsScrollPatternAvailableProperty);
    return cr;
  }

  static bool CachedBool(AutomationElement el, AutomationProperty prop) {
    try {
      object v = el.GetCachedPropertyValue(prop, true);
      return v is bool && (bool)v;
    } catch { return false; }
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
    int writableControls = 0;
    int capNodes = Math.Max(20, Math.Min(2000, maxNodes));
    int capDepth = Math.Max(3, Math.Min(25, maxDepth));

    try {
      var cr = BuildTreeCacheRequest();
      var rootRaw = AutomationElement.FromHandle(h);
      var root = rootRaw.GetUpdatedCache(cr);
      var queue = new Queue<Tuple<AutomationElement, int, bool>>();
      queue.Enqueue(Tuple.Create(root, 0, true));

      while (queue.Count > 0 && controls.Count < capNodes && visited < capNodes * 5) {
        var pair = queue.Dequeue();
        var el = pair.Item1;
        int depth = pair.Item2;
        bool hasChildrenCached = pair.Item3;
        visited++;

        try {
          var cur = el.Cached;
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
            if (!AddMask(cache, b, cur.IsOffscreen)) cache.MasksValid = false;
          }

          var patterns = new List<string>();
          string valPreview = null;
          bool hasInvoke = CachedBool(el, AutomationElement.IsInvokePatternAvailableProperty);
          bool hasValue = CachedBool(el, AutomationElement.IsValuePatternAvailableProperty);
          bool hasText = CachedBool(el, AutomationElement.IsTextPatternAvailableProperty);
          bool hasToggle = CachedBool(el, AutomationElement.IsTogglePatternAvailableProperty);
          bool hasSelect = CachedBool(el, AutomationElement.IsSelectionItemPatternAvailableProperty);
          bool hasExpand = CachedBool(el, AutomationElement.IsExpandCollapsePatternAvailableProperty);
          bool hasScroll = CachedBool(el, AutomationElement.IsScrollPatternAvailableProperty);

          if (hasInvoke) patterns.Add("invoke");
          if (hasValue) patterns.Add("value");
          if (hasText) patterns.Add("text");
          if (hasToggle) patterns.Add("toggle");
          if (hasSelect) patterns.Add("selection");
          if (hasExpand) patterns.Add("expand");
          if (hasScroll) patterns.Add("scroll");

          if (!isPwd && depth > 0 && (ct == "Edit" || ct == "Document")) {
            if (hasValue || hasText) writableControls++;
            object pat;
            if (hasValue && el.TryGetCurrentPattern(ValuePattern.Pattern, out pat)) {
              try {
                string v = ((ValuePattern)pat).Current.Value ?? "";
                if (v.Length > 100) v = v.Substring(0, 100) + "…";
                if (v.Length > 0) valPreview = v;
              } catch {}
            } else if (hasText && el.TryGetCurrentPattern(TextPattern.Pattern, out pat)) {
              try {
                string v = ((TextPattern)pat).DocumentRange.GetText(104) ?? "";
                if (v.EndsWith("\r") && !v.EndsWith("\r\n")) v = v.Substring(0, v.Length - 1);
                if (v.Length > 100) v = v.Substring(0, 100) + "…";
                if (v.Length > 0) valPreview = v;
              } catch {}
            }
          }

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
            int[] ridArr = null;
            try { ridArr = el.GetCachedPropertyValue(AutomationElement.RuntimeIdProperty, true) as int[]; } catch {}
            string runtimeId = ridArr != null ? FormatRuntimeIdArray(ridArr) : FormatRuntimeId(el);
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

          if (isPwd) continue;
          if (depth < capDepth && (depth == 0 || !IsLeafControlType(ct))) {
            AutomationElement parent = hasChildrenCached ? el : el.GetUpdatedCache(cr);
            var children = parent.CachedChildren;
            int childCount = 0;
            for (int ci = 0; ci < children.Count; ci++) {
              if (childCount >= 120) { cache.SampleTruncated = true; break; }
              queue.Enqueue(Tuple.Create(children[ci], depth + 1, false));
              childCount++;
            }
          } else if (depth >= capDepth && !IsLeafControlType(ct)) {
            AutomationElement checkNode = hasChildrenCached ? el : el.GetUpdatedCache(cr);
            if (checkNode.CachedChildren.Count > 0) cache.SampleTruncated = true;
          }
        } catch { cache.SampleTruncated = true; }
      }
      if (queue.Count != 0) cache.SampleTruncated = true;
    } catch (Exception ex) {
      return new Dictionary<string, object> {
        { "ok", false },
        { "code", "UIA_FAILED" },
        { "desktopLocked", false },
        { "error", ex.Message }
      };
    }

    string recommendedTier = (IsSelfDrawnProcess(procName) || writableControls == 0 || controls.Count <= 3)
      ? "l2_foreground"
      : "l1_background";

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
      { "sampleTruncated", cache.SampleTruncated },
      { "writableControls", writableControls },
      { "recommendedTier", recommendedTier },
      { "controls", controls }
    };
  }

  static void SaveImageEncoded(Bitmap target, Stream ms, bool useJpeg) {
    if (!useJpeg) {
      target.Save(ms, ImageFormat.Png);
      return;
    }
    ImageCodecInfo jpgCodec = null;
    foreach (var codec in ImageCodecInfo.GetImageEncoders()) {
      if (codec.MimeType == "image/jpeg") { jpgCodec = codec; break; }
    }
    if (jpgCodec == null) {
      target.Save(ms, ImageFormat.Jpeg);
      return;
    }
    using (var ep = new EncoderParameters(1)) {
      ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 82L);
      target.Save(ms, jpgCodec, ep);
    }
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

    if (req.ContainsKey("expectedTitle") && Convert.ToString(req["expectedTitle"]) != Convert.ToString(treeRes["title"]))
      return Block("WINDOW_CHANGED","授权窗口标题已变更");
    RECT wr = snap.WindowRect;
    int w = Math.Max(1, wr.Right - wr.Left);
    int hh = Math.Max(1, wr.Bottom - wr.Top);

    try {
      var uiaRoot = AutomationElement.FromHandle(h);
      if (snap.SampleTruncated && !RefreshMasks(snap, uiaRoot)) return Block("SCREENSHOT_FAILED","无法完整核对敏感控件，未导出画面");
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
          string checkedTitle, checkedProc;
          RECT checkedRect;
          if (!captured || !RefreshMasks(snap, uiaRoot) || IsDesktopLocked() || !VerifyWindow(h,pid,out checkedTitle,out checkedProc,out checkedRect)
              || !SameRect(wr,checkedRect) || checkedTitle != Convert.ToString(treeRes["title"])) {
            return Block("SCREENSHOT_FAILED", "无法可靠获取单窗口画面，已停止");
          }

          g.SmoothingMode = SmoothingMode.AntiAlias;

          treeRes["redactedPasswords"] = snap.PasswordScreenRects.Count;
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
        }

        // 1.5. Visual Delta ROI Diff (strictly AFTER closing Graphics & password blackout, BEFORE SoM badges!)
        int bgraStride;
        byte[] redactedBgra = ExtractBgraPixels(rawBmp, out bgraStride);
        byte[] curGrid = ComputeGrid16x16(redactedBgra, bgraStride, w, hh);
        double changedRatio = 1.0;
        bool frameStatic = false;
        Rectangle dirtyPxRect = Rectangle.Empty;
        if (s_lastGrid16 != null && s_lastGridHwnd == h && s_lastGridW == w && s_lastGridH == hh) {
          int changedCells = 0;
          int minGx = 16, minGy = 16, maxGx = -1, maxGy = -1;
          for (int gy = 0; gy < 16; gy++) {
            for (int gx = 0; gx < 16; gx++) {
              int idx = gy * 16 + gx;
              if (Math.Abs((int)curGrid[idx] - (int)s_lastGrid16[idx]) > 8) {
                changedCells++;
                if (gx < minGx) minGx = gx;
                if (gy < minGy) minGy = gy;
                if (gx > maxGx) maxGx = gx;
                if (gy > maxGy) maxGy = gy;
              }
            }
          }
          changedRatio = changedCells / 256.0;
          frameStatic = changedRatio < 0.008;
          if (changedCells > 0 && maxGx >= minGx && maxGy >= minGy) {
            int pad = 24;
            int dx0 = Math.Max(0, (minGx * w) / 16 - pad);
            int dy0 = Math.Max(0, (minGy * hh) / 16 - pad);
            int dx1 = Math.Min(w, ((maxGx + 1) * w) / 16 + pad);
            int dy1 = Math.Min(hh, ((maxGy + 1) * hh) / 16 + pad);
            dirtyPxRect = new Rectangle(dx0, dy0, Math.Max(1, dx1 - dx0), Math.Max(1, dy1 - dy0));
            treeRes["dirtyRegion"] = new Dictionary<string, object> {
              { "rx", (int)Math.Round((dx0 * 999.0) / Math.Max(1, w)) },
              { "ry", (int)Math.Round((dy0 * 999.0) / Math.Max(1, hh)) },
              { "rw", (int)Math.Round((dirtyPxRect.Width * 999.0) / Math.Max(1, w)) },
              { "rh", (int)Math.Round((dirtyPxRect.Height * 999.0) / Math.Max(1, hh)) }
            };
          }
        }
        treeRes["frameChangedRatio"] = Math.Round(changedRatio, 4);
        treeRes["frameStatic"] = frameStatic;
        s_lastGridHwnd = h;
        s_lastGridW = w;
        s_lastGridH = hh;
        s_lastGrid16 = curGrid;
        s_lastRedactedBgra = redactedBgra;
        s_lastRedactedStride = bgraStride;

        bool wantDirtyRoi = req.ContainsKey("includeDirtyRoi") && Convert.ToBoolean(req["includeDirtyRoi"]);
        if (wantDirtyRoi && !frameStatic && !dirtyPxRect.IsEmpty && changedRatio <= 0.45 && dirtyPxRect.Width >= 24 && dirtyPxRect.Height >= 24) {
          using (var roiBmp = rawBmp.Clone(dirtyPxRect, PixelFormat.Format24bppRgb))
          using (var roiMs = new MemoryStream()) {
            SaveImageEncoded(roiBmp, roiMs, true);
            treeRes["roiImageBase64"] = Convert.ToBase64String(roiMs.ToArray());
            treeRes["roiImageMime"] = "image/jpeg";
          }
        }

        // 2. Content-Prioritized Set-of-Mark (SoM) + Adaptive L2 Coordinate Calibration Ruler
        bool isLowUiaTier = treeRes.ContainsKey("recommendedTier") && Convert.ToString(treeRes["recommendedTier"]) == "l2_foreground";
        bool wantGrid = (req.ContainsKey("drawGrid") && Convert.ToBoolean(req["drawGrid"])) || (annotateSom && isLowUiaTier);
        if (wantGrid) {
          using (var gg = Graphics.FromImage(rawBmp))
          using (var gridPen = new Pen(Color.FromArgb(48, 59, 130, 246), 1f))
          using (var rulerBg = new SolidBrush(Color.FromArgb(190, 15, 23, 42)))
          using (var rulerFg = new SolidBrush(Color.FromArgb(245, 191, 219, 254)))
          using (var rulerFont = new Font("Consolas", 7.5f, FontStyle.Bold)) {
            gridPen.DashStyle = DashStyle.Dot;
            for (int tick = 100; tick <= 900; tick += 100) {
              int gx = (int)Math.Round((tick / 999.0) * (w - 1));
              int gy = (int)Math.Round((tick / 999.0) * (hh - 1));
              gg.DrawLine(gridPen, gx, 0, gx, hh);
              gg.DrawLine(gridPen, 0, gy, w, gy);
              string lbl = tick.ToString();
              if (gx > 28 && gx < w - 28) {
                gg.FillRectangle(rulerBg, gx - 12, 2, 24, 12);
                gg.DrawString(lbl, rulerFont, rulerFg, gx - 11, 2);
              }
              if (gy > 20 && gy < hh - 16) {
                gg.FillRectangle(rulerBg, 2, gy - 6, 24, 12);
                gg.DrawString(lbl, rulerFont, rulerFg, 3, gy - 6);
              }
            }
          }
          treeRes["gridOverlayDrawn"] = true;
        }

        if (annotateSom && treeRes.ContainsKey("controls")) {
          var list = treeRes["controls"] as List<Dictionary<string, object>>;
          if (list != null) {
            // Stratify controls: prioritize main client-area content (by >= 12% height) so browser chrome doesn't starve webpage elements!
            var contentItems = new List<Dictionary<string, object>>();
            var chromeItems = new List<Dictionary<string, object>>();
            int chromeSplitY = (int)(hh * 0.12);
            foreach (var item in list) {
              if ((bool)item["isPassword"]) continue;
              var pats = item["patterns"] as List<string>;
              string ct = (string)item["controlType"];
              if ((pats == null || pats.Count == 0) && ct != "Button" && ct != "Edit" && ct != "Document" && ct != "ListItem" && ct != "TabItem" && ct != "Hyperlink") continue;
              var b = item["bounds"] as Dictionary<string, object>;
              int bx = (int)b["x"] - wr.Left;
              int by = (int)b["y"] - wr.Top;
              int bw = (int)b["width"];
              int bh = (int)b["height"];
              if (bw < 8 || bh < 8 || bx < 0 || by < 0 || bx >= w || by >= hh) continue;
              if (by >= chromeSplitY) contentItems.Add(item);
              else chromeItems.Add(item);
            }
            var prioritized = new List<Dictionary<string, object>>(52);
            for (int i = 0; i < contentItems.Count && prioritized.Count < 36; i++) prioritized.Add(contentItems[i]);
            for (int i = 0; i < chromeItems.Count && prioritized.Count < 52; i++) prioritized.Add(chromeItems[i]);
            for (int i = 36; i < contentItems.Count && prioritized.Count < 52; i++) prioritized.Add(contentItems[i]);

            var placedTags = new List<Rectangle>(52);
            using (var g2 = Graphics.FromImage(rawBmp))
            using (var tagBrush = new SolidBrush(Color.FromArgb(228, 37, 99, 235)))
            using (var borderPen = new Pen(Color.FromArgb(170, 59, 130, 246), 1.5f))
            using (var tagFont = new Font("Consolas", 8.5f, FontStyle.Bold))
            using (var whiteBrush = new SolidBrush(Color.White)) {
              g2.SmoothingMode = SmoothingMode.AntiAlias;
              foreach (var item in prioritized) {
                var b = item["bounds"] as Dictionary<string, object>;
                int bx = (int)b["x"] - wr.Left;
                int by = (int)b["y"] - wr.Top;
                int bw = (int)b["width"];
                int bh = (int)b["height"];
                int cw = Math.Min(bw, w - bx - 1);
                int ch = Math.Min(bh, hh - by - 1);
                g2.DrawRectangle(borderPen, bx, by, cw, ch);
                string label = ((string)item["refId"]).Replace("c-", "#");
                SizeF sz = g2.MeasureString(label, tagFont);
                int tw = (int)Math.Ceiling(sz.Width) + 4;
                int th = (int)Math.Ceiling(sz.Height) + 2;
                int tx = Math.Max(0, Math.Min(w - tw, bx));
                int ty = Math.Max(0, by >= th ? by - th : by);
                var tagRect = new Rectangle(tx, ty, tw, th);
                bool overlaps = false;
                for (int pi = 0; pi < placedTags.Count; pi++) {
                  if (placedTags[pi].IntersectsWith(tagRect)) { overlaps = true; break; }
                }
                if (overlaps && by + th < hh) {
                  tagRect = new Rectangle(tx, Math.Min(hh - th, by + 2), tw, th);
                }
                placedTags.Add(tagRect);
                g2.FillRectangle(tagBrush, tagRect);
                g2.DrawString(label, tagFont, whiteBrush, tagRect.X + 2, tagRect.Y + 1);
              }
            }
          }
        }

        // Optional 2x zoomed sub-region capture (zoomRect: { rx, ry, rw, rh }) for tiny icon precision grounding
        if (req.ContainsKey("zoomRect") && req["zoomRect"] is Dictionary<string, object>) {
          var zr = (Dictionary<string, object>)req["zoomRect"];
          int zrx = Math.Max(0, Math.Min(980, zr.ContainsKey("rx") ? Convert.ToInt32(zr["rx"]) : 0));
          int zry = Math.Max(0, Math.Min(980, zr.ContainsKey("ry") ? Convert.ToInt32(zr["ry"]) : 0));
          int zrw = Math.Max(20, Math.Min(999 - zrx, zr.ContainsKey("rw") ? Convert.ToInt32(zr["rw"]) : 300));
          int zrh = Math.Max(20, Math.Min(999 - zry, zr.ContainsKey("rh") ? Convert.ToInt32(zr["rh"]) : 300));
          int zx0 = (int)Math.Round((zrx / 999.0) * (w - 1));
          int zy0 = (int)Math.Round((zry / 999.0) * (hh - 1));
          zx0 = Math.Max(0, Math.Min(Math.Max(0, w - 24), zx0));
          zy0 = Math.Max(0, Math.Min(Math.Max(0, hh - 24), zy0));
          int zpw = Math.Max(1, Math.Min(w - zx0, Math.Max(24, (int)Math.Round((zrw / 999.0) * w))));
          int zph = Math.Max(1, Math.Min(hh - zy0, Math.Max(24, (int)Math.Round((zrh / 999.0) * hh))));
          using (var zCrop = rawBmp.Clone(new Rectangle(zx0, zy0, zpw, zph), PixelFormat.Format24bppRgb))
          using (var zMs = new MemoryStream()) {
            SaveImageEncoded(zCrop, zMs, true);
            treeRes["zoomImageBase64"] = Convert.ToBase64String(zMs.ToArray());
            treeRes["zoomImageMime"] = "image/jpeg";
            treeRes["zoomBounds"] = new Dictionary<string, object> { { "rx", zrx }, { "ry", zry }, { "rw", zrw }, { "rh", zrh } };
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
            bool useJpeg = format == "jpeg" || format == "jpg";
            SaveImageEncoded(target, ms, useJpeg);
            treeRes["imageBase64"] = Convert.ToBase64String(ms.ToArray());
            treeRes["imageMime"] = useJpeg ? "image/jpeg" : "image/png";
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

  static bool IsAttachedToRoot(AutomationElement el, AutomationElement root, IntPtr rootHwnd, int expectedPid) {
    if (el == null || root == null) return false;
    try {
      if (el.Current.ProcessId != expectedPid) return false;
      var walker = TreeWalker.RawViewWalker;
      var cur = el;
      int rootNative = rootHwnd.ToInt32();
      for (int hops = 0; hops < 40 && cur != null; hops++) {
        if (Automation.Compare(cur, root)) return true;
        int nh = 0;
        try { nh = cur.Current.NativeWindowHandle; } catch {}
        if (nh != 0 && nh == rootNative) return true;
        cur = walker.GetParent(cur);
      }
    } catch {}
    return false;
  }

  static AutomationElement FindControl(AutomationElement root, IntPtr rootHwnd, int expectedPid, string refId, string runtimeId, string targetAid, string targetName, string targetType) {
    if (string.IsNullOrEmpty(refId) && string.IsNullOrEmpty(runtimeId) &&
        string.IsNullOrEmpty(targetAid) && string.IsNullOrEmpty(targetName) && string.IsNullOrEmpty(targetType)) return null;
    if (!string.IsNullOrEmpty(refId)) {
      AutomationElement hit;
      if (s_lastSnap == null || !s_lastSnap.ByRef.TryGetValue(refId, out hit)) return null;
      string id = FormatRuntimeId(hit);
      if (string.IsNullOrEmpty(id) || (runtimeId != "" && id != runtimeId)) return null;
      // Fast verified ancestor path: confirm cached element is still live & attached to this exact root window
      if (IsAttachedToRoot(hit, root, rootHwnd, expectedPid)) {
        try {
          string hct = ShortControlType(hit.Current.ControlType);
          bool typeOk = targetType == "" || hct.Equals(targetType, StringComparison.OrdinalIgnoreCase) || (targetType == "Edit" && hct == "Document");
          bool aidOk = targetAid == "" || (hit.Current.AutomationId ?? "").Trim() == targetAid;
          bool nameOk = targetName == "" || (hit.Current.Name ?? "").Trim() == targetName;
          if (typeOk && aidOk && nameOk && hit.Current.IsEnabled) return hit;
        } catch {}
      }
      runtimeId = id;
    }
    // Resolve against the live scoped tree. Never use a cached element detached from this root.
    var walker = TreeWalker.ControlViewWalker;
    var queue = new Queue<AutomationElement>();
    queue.Enqueue(root);
    AutomationElement found = null;
    int count = 0;
    while (queue.Count > 0) {
      var current = queue.Dequeue();
      for (var el = walker.GetFirstChild(current); el != null; el = walker.GetNextSibling(el)) {
        if (++count > 2500) throw new InvalidOperationException("CONTROL_AMBIGUOUS");
        queue.Enqueue(el);
        string ct = ShortControlType(el.Current.ControlType);
        if (targetType != "" && !ct.Equals(targetType, StringComparison.OrdinalIgnoreCase) &&
            !(targetType=="Edit" && ct=="Document")) continue;
        if (runtimeId != "" && FormatRuntimeId(el) != runtimeId) continue;
        if (targetAid != "" && (el.Current.AutomationId ?? "").Trim() != targetAid) continue;
        if (targetName != "" && (el.Current.Name ?? "").Trim() != targetName) continue;
        if (found != null) throw new InvalidOperationException("CONTROL_AMBIGUOUS");
        found = el;
      }
    }
    return found != null && found.Current.IsEnabled ? found : null;
  }

  static bool FocusWindow(IntPtr h) {
    if (IsIconic(h)) ShowWindow(h, SW_RESTORE);
    if (GetForegroundWindow() == h && !IsDesktopLocked()) return true;
    IntPtr curFg = GetForegroundWindow();
    uint curTid = GetCurrentThreadId();
    uint fgPid = 0;
    uint fgTid = curFg != IntPtr.Zero ? GetWindowThreadProcessId(curFg, out fgPid) : 0;
    bool attached = false;
    try {
      if (fgTid != 0 && fgTid != curTid) {
        attached = AttachThreadInput(curTid, fgTid, true);
      }
      BringWindowToTop(h);
      SetForegroundWindow(h);
    } finally {
      if (attached) AttachThreadInput(curTid, fgTid, false);
    }
    var sw = Stopwatch.StartNew();
    while (sw.ElapsedMilliseconds < 260) {
      if (IsDesktopLocked()) return false;
      if (GetForegroundWindow() == h) return true;
      Thread.Sleep(20);
    }
    return GetForegroundWindow() == h && !IsDesktopLocked();
  }

  static void NormalizeVirtualScreen(int sx, int sy, out int nx, out int ny) {
    int vx = GetSystemMetrics(SM_XVIRTUALSCREEN);
    int vy = GetSystemMetrics(SM_YVIRTUALSCREEN);
    int vw = Math.Max(1, GetSystemMetrics(SM_CXVIRTUALSCREEN));
    int vh = Math.Max(1, GetSystemMetrics(SM_CYVIRTUALSCREEN));
    nx = (int)Math.Round(((sx - vx) * 65535.0) / Math.Max(1, vw - 1));
    ny = (int)Math.Round(((sy - vy) * 65535.0) / Math.Max(1, vh - 1));
    if (nx < 0) nx = 0;
    if (nx > 65535) nx = 65535;
    if (ny < 0) ny = 0;
    if (ny > 65535) ny = 65535;
  }

  static INPUT MakeMouseInput(int nx, int ny, uint flags) {
    var inp = new INPUT();
    inp.type = INPUT_MOUSE;
    inp.U.mi.dx = nx;
    inp.U.mi.dy = ny;
    inp.U.mi.dwFlags = flags;
    return inp;
  }

  static INPUT MakeKeyInput(ushort vk, ushort scan, uint flags) {
    var inp = new INPUT();
    inp.type = INPUT_KEYBOARD;
    inp.U.ki.wVk = vk;
    inp.U.ki.wScan = scan;
    inp.U.ki.dwFlags = flags;
    return inp;
  }

  static bool SendMouseClickVirtual(int sx, int sy, bool rightButton, bool doubleClick, bool restoreCursor) {
    POINT saved;
    bool hasSaved = GetCursorPos(out saved);
    int nx, ny;
    NormalizeVirtualScreen(sx, sy, out nx, out ny);
    uint moveFlags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
    uint downFlag = rightButton ? MOUSEEVENTF_RIGHTDOWN : MOUSEEVENTF_LEFTDOWN;
    uint upFlag = rightButton ? MOUSEEVENTF_RIGHTUP : MOUSEEVENTF_LEFTUP;
    int sz = Marshal.SizeOf(typeof(INPUT));

    var moveArr = new INPUT[] { MakeMouseInput(nx, ny, moveFlags) };
    if (SendInput(1, moveArr, sz) == 0) return false;
    Thread.Sleep(15);

    var clickArr = new INPUT[] {
      MakeMouseInput(nx, ny, downFlag),
      MakeMouseInput(nx, ny, upFlag)
    };
    if (SendInput(2, clickArr, sz) != 2) return false;

    if (doubleClick) {
      Thread.Sleep(25);
      if (SendInput(2, clickArr, sz) != 2) return false;
    }

    if (restoreCursor && hasSaved) {
      Thread.Sleep(15);
      int rx, ry;
      NormalizeVirtualScreen(saved.X, saved.Y, out rx, out ry);
      var backArr = new INPUT[] { MakeMouseInput(rx, ry, moveFlags) };
      SendInput(1, backArr, sz);
    }
    return true;
  }

  static bool SendKeyCombo(ushort modVk, ushort keyVk) {
    int sz = Marshal.SizeOf(typeof(INPUT));
    INPUT[] seq;
    if (modVk != 0) {
      seq = new INPUT[] {
        MakeKeyInput(modVk, 0, 0),
        MakeKeyInput(keyVk, 0, 0),
        MakeKeyInput(keyVk, 0, KEYEVENTF_KEYUP),
        MakeKeyInput(modVk, 0, KEYEVENTF_KEYUP)
      };
    } else {
      seq = new INPUT[] {
        MakeKeyInput(keyVk, 0, 0),
        MakeKeyInput(keyVk, 0, KEYEVENTF_KEYUP)
      };
    }
    return SendInput((uint)seq.Length, seq, sz) == (uint)seq.Length;
  }

  // Zero-clipboard UTF-16 Unicode typing via SendInput(KEYEVENTF_UNICODE).
  // Re-verifies foreground window & lock screen every 32 chars so focus loss halts mid-stream.
  // In chat apps (WeChat/QQ/Telegram/etc.), newlines use Shift+Enter so typing NEVER triggers accidental Send!
  static bool SendUnicodeTextVerified(IntPtr h, int expectedPid, string procName, string text, out string failCode) {
    failCode = "";
    string norm = NormalizeLineEndings(text ?? "");
    bool chatApp = IsChatAppProcess(procName);
    int sz = Marshal.SizeOf(typeof(INPUT));
    var batch = new List<INPUT>(64);

    for (int i = 0; i < norm.Length; i++) {
      if ((i % 32) == 0) {
        string t, p;
        RECT r;
        if (IsDesktopLocked() || GetForegroundWindow() != h || !VerifyWindow(h, expectedPid, out t, out p, out r)) {
          failCode = "FOCUS_LOST";
          return false;
        }
      }
      char ch = norm[i];
      if (ch == '\n') {
        if (batch.Count > 0) {
          if (SendInput((uint)batch.Count, batch.ToArray(), sz) != (uint)batch.Count) { failCode = "INPUT_FAILED"; return false; }
          batch.Clear();
        }
        if (chatApp) {
          if (!SendKeyCombo(VK_SHIFT, VK_RETURN)) { failCode = "INPUT_FAILED"; return false; }
        } else {
          if (!SendKeyCombo(0, VK_RETURN)) { failCode = "INPUT_FAILED"; return false; }
        }
        Thread.Sleep(10);
        continue;
      }
      if (char.IsHighSurrogate(ch) && i + 1 < norm.Length && char.IsLowSurrogate(norm[i + 1])) {
        if (batch.Count >= 62) {
          if (SendInput((uint)batch.Count, batch.ToArray(), sz) != (uint)batch.Count) { failCode = "INPUT_FAILED"; return false; }
          batch.Clear();
          Thread.Sleep(8);
        }
        char lo = norm[++i];
        batch.Add(MakeKeyInput(0, (ushort)ch, KEYEVENTF_UNICODE));
        batch.Add(MakeKeyInput(0, (ushort)ch, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP));
        batch.Add(MakeKeyInput(0, (ushort)lo, KEYEVENTF_UNICODE));
        batch.Add(MakeKeyInput(0, (ushort)lo, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP));
      } else {
        batch.Add(MakeKeyInput(0, (ushort)ch, KEYEVENTF_UNICODE));
        batch.Add(MakeKeyInput(0, (ushort)ch, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP));
      }
      if (batch.Count >= 64) {
        if (SendInput((uint)batch.Count, batch.ToArray(), sz) != (uint)batch.Count) { failCode = "INPUT_FAILED"; return false; }
        batch.Clear();
        Thread.Sleep(8);
      }
    }
    if (batch.Count > 0) {
      if (SendInput((uint)batch.Count, batch.ToArray(), sz) != (uint)batch.Count) { failCode = "INPUT_FAILED"; return false; }
    }
    return true;
  }

  static bool OpenClipboardRetry() {
    for (int i = 0; i < 6; i++) {
      if (OpenClipboard(IntPtr.Zero)) return true;
      Thread.Sleep(20);
    }
    return false;
  }

  static byte[] CopyGlobalBytes(IntPtr hGlobal) {
    if (hGlobal == IntPtr.Zero) return null;
    ulong len = GlobalSize(hGlobal).ToUInt64();
    if (len == 0 || len > 8 * 1024 * 1024) return null;
    IntPtr ptr = GlobalLock(hGlobal);
    if (ptr == IntPtr.Zero) return null;
    try {
      byte[] data = new byte[(int)len];
      Marshal.Copy(ptr, data, 0, data.Length);
      return data;
    } finally {
      GlobalUnlock(hGlobal);
    }
  }

  static bool PutGlobalClipboard(uint format, byte[] data) {
    if (data == null || data.Length == 0) return false;
    IntPtr hMem = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, (UIntPtr)data.Length);
    if (hMem == IntPtr.Zero) return false;
    IntPtr ptr = GlobalLock(hMem);
    if (ptr == IntPtr.Zero) { GlobalFree(hMem); return false; }
    try {
      Marshal.Copy(data, 0, ptr, data.Length);
    } finally {
      GlobalUnlock(hMem);
    }
    if (SetClipboardData(format, hMem) == IntPtr.Zero) {
      GlobalFree(hMem);
      return false;
    }
    return true;
  }

  static byte[] BuildDropFilesBytes(string fullPath) {
    byte[] pathBytes = Encoding.Unicode.GetBytes(fullPath + "\0\0");
    int headerSize = Marshal.SizeOf(typeof(DROPFILES));
    byte[] buf = new byte[headerSize + pathBytes.Length];
    var df = new DROPFILES { pFiles = headerSize, x = 0, y = 0, fNC = 0, fWide = 1 };
    IntPtr tmp = Marshal.AllocHGlobal(headerSize);
    try {
      Marshal.StructureToPtr(df, tmp, false);
      Marshal.Copy(tmp, buf, 0, headerSize);
    } finally {
      Marshal.FreeHGlobal(tmp);
    }
    Buffer.BlockCopy(pathBytes, 0, buf, headerSize, pathBytes.Length);
    return buf;
  }

  // Atomic clipboard-guarded single-file drop (CF_HDROP + Ctrl+V) with unconditional restore.
  static bool AttachFileViaClipboardDrop(IntPtr h, int expectedPid, string fullPath, out string failCode, out string failMsg) {
    failCode = "";
    failMsg = "";
    if (!OpenClipboardRetry()) {
      failCode = "CLIPBOARD_BUSY";
      failMsg = "系统剪贴板正被占用，请重试";
      return false;
    }
    uint savedFormat = 0;
    byte[] savedBytes = null;
    try {
      IntPtr hText = GetClipboardData(CF_UNICODETEXT);
      if (hText != IntPtr.Zero) {
        savedBytes = CopyGlobalBytes(hText);
        if (savedBytes != null) savedFormat = CF_UNICODETEXT;
      } else {
        IntPtr hDropOld = GetClipboardData(CF_HDROP);
        if (hDropOld != IntPtr.Zero) {
          savedBytes = CopyGlobalBytes(hDropOld);
          if (savedBytes != null) savedFormat = CF_HDROP;
        }
      }
      EmptyClipboard();
      byte[] dropBytes = BuildDropFilesBytes(fullPath);
      if (!PutGlobalClipboard(CF_HDROP, dropBytes)) {
        failCode = "CLIPBOARD_WRITE_FAILED";
        failMsg = "写入单文件剪贴板句柄失败";
        return false;
      }
    } finally {
      CloseClipboard();
    }

    try {
      string t, p;
      RECT r;
      if (IsDesktopLocked() || GetForegroundWindow() != h || !VerifyWindow(h, expectedPid, out t, out p, out r)) {
        failCode = "FOCUS_LOST";
        failMsg = "粘贴文件前目标窗口失去焦点，已停止";
        return false;
      }
      if (!SendKeyCombo(VK_CONTROL, VK_V)) {
        failCode = "INPUT_FAILED";
        failMsg = "未能投递 Ctrl+V 粘贴文件";
        return false;
      }
      Thread.Sleep(200);
      return true;
    } finally {
      if (OpenClipboardRetry()) {
        try {
          EmptyClipboard();
          if (savedFormat != 0 && savedBytes != null) {
            PutGlobalClipboard(savedFormat, savedBytes);
          }
        } finally {
          CloseClipboard();
        }
      }
    }
  }

  static bool ResolveTargetScreenPoint(Dictionary<string, object> req, IntPtr h, RECT wRect, out int sx, out int sy, out string errCode, out string errMsg) {
    sx = 0;
    sy = 0;
    errCode = "";
    errMsg = "";
    int winW = Math.Max(1, wRect.Right - wRect.Left);
    int winH = Math.Max(1, wRect.Bottom - wRect.Top);
    bool isRelative = !req.ContainsKey("relative") || Convert.ToBoolean(req["relative"]);
    if (isRelative) {
      int rx = req.ContainsKey("rx") ? Convert.ToInt32(req["rx"]) : (req.ContainsKey("x") ? Convert.ToInt32(req["x"]) : 500);
      int ry = req.ContainsKey("ry") ? Convert.ToInt32(req["ry"]) : (req.ContainsKey("y") ? Convert.ToInt32(req["y"]) : 500);
      if (rx < 0 || rx > 999 || ry < 0 || ry > 999) {
        errCode = "OUT_OF_WINDOW_BOUNDS";
        errMsg = "归一化坐标超出 0..999 窗口范围";
        return false;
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
      errCode = "OUT_OF_WINDOW_BOUNDS";
      errMsg = "目标坐标超出授权窗口边界";
      return false;
    }
    return true;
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
      if (!PostMessage(targetHwnd, WM_MOUSEMOVE, IntPtr.Zero, lParam)) return false;
    if (rightButton) {
      if (!PostMessage(targetHwnd, WM_RBUTTONDOWN, new IntPtr(MK_RBUTTON), lParam)) return false;
      Thread.Sleep(15);
      if (!PostMessage(targetHwnd, WM_RBUTTONUP, IntPtr.Zero, lParam)) return false;
    } else if (doubleClick) {
      if (!PostMessage(targetHwnd, WM_LBUTTONDOWN, new IntPtr(MK_LBUTTON), lParam)) return false;
      if (!PostMessage(targetHwnd, WM_LBUTTONUP, IntPtr.Zero, lParam)) return false;
      Thread.Sleep(20);
      if (!PostMessage(targetHwnd, WM_LBUTTONDBLCLK, new IntPtr(MK_LBUTTON), lParam)) return false;
      if (!PostMessage(targetHwnd, WM_LBUTTONUP, IntPtr.Zero, lParam)) return false;
    } else {
      if (!PostMessage(targetHwnd, WM_LBUTTONDOWN, new IntPtr(MK_LBUTTON), lParam)) return false;
      Thread.Sleep(15);
      if (!PostMessage(targetHwnd, WM_LBUTTONUP, IntPtr.Zero, lParam)) return false;
    }
    return true;
  }

  static bool IsPointInsidePasswordField(IntPtr h, AutomationElement root, RECT wRect, int screenX, int screenY) {
    CachedSnapshot targetSnap = (s_lastSnap != null && s_lastSnap.Hwnd == h)
      ? s_lastSnap
      : new CachedSnapshot { Hwnd = h, WindowRect = wRect };
    if (!RefreshMasks(targetSnap, root)) return true;
    if (targetSnap.PasswordScreenRects.Count > 0) {
      foreach (var r in targetSnap.PasswordScreenRects) {
        if (r.Contains(screenX, screenY)) return true;
      }
    }
    return false;
  }

  // Win32 UIA providers may move foreground focus on SetValue or Invoke.
  // Only address a verified same-process child, never an application-defined message on the root.
  static IntPtr NativeChild(IntPtr root, int pid, AutomationElement el, string name) {
    IntPtr child = new IntPtr(el.Current.NativeWindowHandle);
    uint actual;
    if (child == IntPtr.Zero || !IsChild(root,child) ||
        GetWindowThreadProcessId(child,out actual)==0 || actual != (uint)pid) return IntPtr.Zero;
    var cls = new StringBuilder(256);
    GetClassName(child,cls,cls.Capacity);
    string n = cls.ToString().ToUpperInvariant();
    return n == name || n.StartsWith("WINDOWSFORMS10."+name+".") ? child : IntPtr.Zero;
  }

  static IntPtr NativeEditChild(IntPtr root, int pid, AutomationElement el, out bool isReadOnly, out bool isWin32Password) {
    isReadOnly = false;
    isWin32Password = false;
    IntPtr child = new IntPtr(el.Current.NativeWindowHandle);
    uint actual;
    if (child == IntPtr.Zero || !IsChild(root, child) ||
        GetWindowThreadProcessId(child, out actual) == 0 || actual != (uint)pid) return IntPtr.Zero;
    var cls = new StringBuilder(256);
    GetClassName(child, cls, cls.Capacity);
    string n = cls.ToString().ToUpperInvariant();
    bool isEdit = n == "EDIT" || n.StartsWith("WINDOWSFORMS10.EDIT.") ||
      n.StartsWith("RICHEDIT") || n.StartsWith("WINDOWSFORMS10.RICHEDIT");
    if (!isEdit) return IntPtr.Zero;
    int style = GetWindowLong(child, GWL_STYLE);
    isWin32Password = (style & ES_PASSWORD) != 0;
    isReadOnly = (style & ES_READONLY) != 0;
    return child;
  }

  static string NormalizeLineEndings(string s) {
    return (s ?? "").Replace("\r\n", "\n").Replace("\r", "\n");
  }

  static bool TryReadControlText(IntPtr rootHwnd, int pid, AutomationElement el, out string text, out bool fromTextPattern) {
    text = "";
    fromTextPattern = false;
    if (el == null) return false;
    if (LooksLikePasswordControl(el.Current.IsPassword, ShortControlType(el.Current.ControlType), el.Current.Name, el.Current.AutomationId)) return false;
    bool ro, winPwd;
    IntPtr edit = NativeEditChild(rootHwnd, pid, el, out ro, out winPwd);
    if (winPwd) return false;
    object pattern;
    if (el.TryGetCurrentPattern(ValuePattern.Pattern, out pattern)) {
      text = ((ValuePattern)pattern).Current.Value ?? "";
      return true;
    }
    if (el.TryGetCurrentPattern(TextPattern.Pattern, out pattern)) {
      string raw = ((TextPattern)pattern).DocumentRange.GetText(-1) ?? "";
      if (raw.EndsWith("\r") && !raw.EndsWith("\r\n")) raw = raw.Substring(0, raw.Length - 1);
      text = raw;
      fromTextPattern = true;
      return true;
    }
    if (edit != IntPtr.Zero) {
      int len = SendMessageBuf(edit, WM_GETTEXTLENGTH, IntPtr.Zero, null).ToInt32();
      if (len < 0 || len > 2 * 1024 * 1024) return false;
      var sb = new StringBuilder(len + 2);
      SendMessageBuf(edit, WM_GETTEXT, new IntPtr(len + 1), sb);
      text = sb.ToString();
      return true;
    }
    return false;
  }

  static bool ReadMatches(IntPtr rootHwnd, int pid, AutomationElement el, string expected) {
    string actual;
    bool fromTextPattern;
    if (!TryReadControlText(rootHwnd, pid, el, out actual, out fromTextPattern)) return false;
    if (String.Equals(actual, expected, StringComparison.Ordinal)) return true;
    string normActual = NormalizeLineEndings(actual);
    string normExpected = NormalizeLineEndings(expected);
    if (fromTextPattern) normActual = normActual.Replace("\r", "\n");
    return String.Equals(normActual, normExpected, StringComparison.Ordinal);
  }

  static Dictionary<string, object> PerformAction(Dictionary<string, object> req) {
    return PerformActionInternal(req, false);
  }

  static Dictionary<string, object> PerformBatch(Dictionary<string, object> req) {
    var results = new List<Dictionary<string, object>>();
    if (!req.ContainsKey("steps") || !(req["steps"] is System.Collections.IEnumerable)) {
      return Block("UNKNOWN_ACTION", "批处理缺少 steps 列表");
    }
    var rawSteps = new List<Dictionary<string, object>>();
    foreach (object item in (System.Collections.IEnumerable)req["steps"]) {
      var d = item as Dictionary<string, object>;
      if (d != null) rawSteps.Add(d);
    }
    if (rawSteps.Count == 0 || rawSteps.Count > 4) {
      return Block("STEP_LIMIT_EXCEEDED", "单次批处理仅支持 1 到 4 个连续可逆动作");
    }
    bool allOk = true;
    int completedCount = 0;
    string firstErrCode = null;
    string firstErr = null;
    IntPtr batchHwnd = ParseHwnd(req.ContainsKey("hwnd") ? Convert.ToString(req["hwnd"]) : "");
    int batchPid = req.ContainsKey("pid") ? Convert.ToInt32(req["pid"]) : 0;
    string activeExpectedTitle = req.ContainsKey("expectedTitle") && req["expectedTitle"] != null
      ? Convert.ToString(req["expectedTitle"])
      : null;
    bool batchEdited = false;
    try {
      for (int i = 0; i < rawSteps.Count; i++) {
        var stepReq = new Dictionary<string, object>(rawSteps[i]);
        if (!stepReq.ContainsKey("hwnd") && req.ContainsKey("hwnd")) stepReq["hwnd"] = req["hwnd"];
        if (!stepReq.ContainsKey("pid") && req.ContainsKey("pid")) stepReq["pid"] = req["pid"];
        if (!stepReq.ContainsKey("snapshotId") && req.ContainsKey("snapshotId")) stepReq["snapshotId"] = req["snapshotId"];
        if (!stepReq.ContainsKey("expectedTitle") && activeExpectedTitle != null) stepReq["expectedTitle"] = activeExpectedTitle;
        if (!stepReq.ContainsKey("allowForegroundInput") && req.ContainsKey("allowForegroundInput")) stepReq["allowForegroundInput"] = req["allowForegroundInput"];

        bool keepAlive = (i < rawSteps.Count - 1);
        var res = PerformActionInternal(stepReq, keepAlive);
        results.Add(res);
        if (!res.ContainsKey("ok") || !(bool)res["ok"]) {
          allOk = false;
          firstErrCode = res.ContainsKey("code") ? Convert.ToString(res["code"]) : "ACTION_FAILED";
          firstErr = res.ContainsKey("error") ? Convert.ToString(res["error"]) : "批处理动作失败";
          break;
        }
        completedCount++;
        string stepKind = stepReq.ContainsKey("kind") ? Convert.ToString(stepReq["kind"]) : "";
        if (stepKind == "set_value" || stepKind == "type_text" || stepKind == "click_and_type") {
          batchEdited = true;
        }
        int defaultSettle = (stepKind == "set_value" || stepKind == "read_text" || stepKind == "focus" || stepKind == "show_background") ? 0 : 30;
        int settleMs = stepReq.ContainsKey("settleMs") ? Convert.ToInt32(stepReq["settleMs"]) : defaultSettle;
        if (i < rawSteps.Count - 1 && settleMs > 0) {
          Thread.Sleep(Math.Min(400, settleMs));
        }
        if (batchEdited && activeExpectedTitle != null && batchHwnd != IntPtr.Zero) {
          string liveTitle, liveProc;
          RECT liveRect;
          if (VerifyWindow(batchHwnd, batchPid, out liveTitle, out liveProc, out liveRect) &&
              IsDirtyEditorTitle(liveProc, activeExpectedTitle, liveTitle)) {
            activeExpectedTitle = liveTitle;
          }
        }
      }
    } finally {
      if (s_lastSnap != null) s_lastSnap.SnapshotId = "";
    }
    return new Dictionary<string, object> {
      { "ok", allOk },
      { "completedCount", completedCount },
      { "results", results },
      { "code", firstErrCode },
      { "error", firstErr }
    };
  }

  static Dictionary<string, object> PerformActionInternal(Dictionary<string, object> req, bool keepSnapshotAlive) {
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
    // Password names are intentionally redacted in snapshots. Do not compare the
    // redaction marker with the live UIA name, otherwise a safe password action
    // is misclassified as CONTROL_NOT_FOUND instead of PASSWORD_FIELD_BLOCKED.
    if (targetName == "[PASSWORD_REDACTED]") targetName = "";
    string targetType = req.ContainsKey("targetControlType") ? Convert.ToString(req["targetControlType"]) : "";
    string value = req.ContainsKey("value") ? Convert.ToString(req["value"]) : "";
    string snapshotId = req.ContainsKey("snapshotId") ? Convert.ToString(req["snapshotId"]) : "";
    bool useSystemInput = req.ContainsKey("useSystemInput") && Convert.ToBoolean(req["useSystemInput"]);
    bool allowForeground = req.ContainsKey("allowForegroundInput") && Convert.ToBoolean(req["allowForegroundInput"]);
    bool clearFirst = req.ContainsKey("clearFirst") && Convert.ToBoolean(req["clearFirst"]);
    string inputTier = req.ContainsKey("inputTier") ? Convert.ToString(req["inputTier"]).ToLowerInvariant() : "auto";
    if (inputTier == "l1_background") allowForeground = false;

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

    if (req.ContainsKey("expectedTitle") && preTitle != Convert.ToString(req["expectedTitle"]))
      return Block("WINDOW_CHANGED", "授权窗口标题已变更");
    if (useSystemInput) return Block("USER_INPUT_DISABLED","不使用物理鼠标或系统剪贴板，请改用窗口控件");
    if (snapshotId != "" || refId != "" || kind.EndsWith("_point") || kind == "click_and_type") {
      if (snapshotId == "" || s_lastSnap == null || s_lastSnap.Hwnd != h || s_lastSnap.Pid != expectedPid ||
          s_lastSnap.SnapshotId != snapshotId || !SameRect(s_lastSnap.WindowRect,wRect) ||
          unchecked((uint)(Environment.TickCount - s_lastSnap.CapturedAt)) > 60000 || IsIconic(h)) {
        return Block("STALE_SNAPSHOT", "窗口快照已过期、移动或不匹配，请重新核对");
      }
      if (!keepSnapshotAlive) s_lastSnap.SnapshotId = ""; // authorizes only one action unless batched
    }

    string summary = "";
    bool changed = false;
    bool systemPointerMoved = false;
    string routeUsed = "uia-background";

    try {
      var root = AutomationElement.FromHandle(h);
      if (req.ContainsKey("preconditions")) {
        foreach (object row in (System.Collections.IEnumerable)req["preconditions"]) {
          var check = (Dictionary<string, object>)row;
          var field = FindControl(root, h, expectedPid, "", Convert.ToString(check["runtimeId"]), Convert.ToString(check["aid"]),
            Convert.ToString(check["name"]), "Edit");
          if (!ReadMatches(h, expectedPid, field, Convert.ToString(check["value"])))
            return Block("COMMIT_CHANGED", "提交前无法核实草稿或接收方，已停止");
        }
      }

      if (kind == "focus") {
        if (!WaitQuietInput(400, 1500)) {
          return new Dictionary<string, object> { { "ok", false }, { "code", "USER_ACTIVE" }, { "windowIdentityValid", true }, { "error", "检测到用户正在移动鼠标或敲击键盘，已礼让暂停" } };
        }
        changed = FocusWindow(h);
        if (!changed) return Block("FOCUS_LOST","未能确认窗口焦点，已停止");
        routeUsed = "foreground-focus";
        summary = "已聚焦窗口：" + preTitle;
      } else if (kind == "show_background") {
        if (IsIconic(h)) ShowWindow(h, SW_SHOWNOACTIVATE);
        changed = true;
        routeUsed = "background-restore";
        summary = "已在后台恢复窗口（未抢占当前焦点）：" + preTitle;
      } else if (kind == "read_text") {
        var el = FindControl(root, h, expectedPid, refId, runtimeId, targetAid, targetName, targetType);
        if (req.ContainsKey("expectedValue")) {
          if (!ReadMatches(h, expectedPid, el, Convert.ToString(req["expectedValue"])))
            return Block("READBACK_MISMATCH","草稿回读不一致，已停止");
          changed = true;
          summary = "草稿全文回读一致";
        } else if (el == null) {
          if (refId != "" || runtimeId != "" || targetName != "" || targetAid != "" || targetType != "")
            return Block("CONTROL_NOT_FOUND","目标控件未找到");
          summary = "窗口标题：" + preTitle;
          changed = true;
        } else if (LooksLikePasswordControl(el.Current.IsPassword, ShortControlType(el.Current.ControlType), el.Current.Name, el.Current.AutomationId)) {
          return new Dictionary<string, object> { { "ok", false }, { "code", "PASSWORD_FIELD_BLOCKED" }, { "windowIdentityValid", true }, { "error", "安全策略禁止读取密码框内容" } };
        } else {
          string txt;
          bool fromTp;
          if (!TryReadControlText(h, expectedPid, el, out txt, out fromTp) || string.IsNullOrEmpty(txt)) {
            txt = (el.Current.Name ?? "").Trim();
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
        int sx = wRect.Left + (int)Math.Round((Math.Max(0, Math.Min(999, rx)) / 999.0) * (winW - 1));
        int sy = wRect.Top + (int)Math.Round((Math.Max(0, Math.Min(999, ry)) / 999.0) * (winH - 1));
        IntPtr child = ResolveDeepChildAtScreenPoint(h, sx, sy);
        changed = PostMessage(child, WM_MOUSEWHEEL, MakeLParam(0, delta), MakeLParam(sx, sy));
        routeUsed = "window-message";
        summary = "已在授权窗口内后台滚动";
      } else if (kind == "click_point" || kind == "double_click_point" || kind == "right_click_point") {
        if (IsIconic(h)) {
          ShowWindow(h, SW_SHOWNOACTIVATE);
          Thread.Sleep(60);
          GetWindowRect(h, out wRect);
        }
        int sx, sy;
        string pErrCode, pErrMsg;
        if (!ResolveTargetScreenPoint(req, h, wRect, out sx, out sy, out pErrCode, out pErrMsg)) {
          return new Dictionary<string, object> { { "ok", false }, { "code", pErrCode }, { "windowIdentityValid", true }, { "error", pErrMsg } };
        }
        if (IsPointInsidePasswordField(h, root, wRect, sx, sy)) {
          return Block("PASSWORD_FIELD_BLOCKED", "安全策略禁止点击密码框区域");
        }

        string liveTitle, liveProc;
        RECT liveRect;
        if (IsDesktopLocked() || !VerifyWindow(h,expectedPid,out liveTitle,out liveProc,out liveRect) ||
            !SameRect(wRect,liveRect) || liveTitle != preTitle) return Block("WINDOW_CHANGED","点击前窗口已变更");
        bool rightBtn = kind == "right_click_point";
        bool dbl = kind == "double_click_point";
        bool useL2Click = allowForeground && (inputTier == "l2_foreground" || IsSelfDrawnProcess(preProc));
        if (useL2Click) {
          if (!WaitQuietInput(350, 900)) return Block("USER_ACTIVE", "检测到用户正在操作键鼠，已礼让暂停");
          if (!FocusWindow(h)) return Block("FOCUS_LOST", "未能安全聚焦授权窗口，已停止点击");
          changed = SendMouseClickVirtual(sx, sy, rightBtn, dbl, true);
          systemPointerMoved = true;
          routeUsed = "l2-foreground-sendinput";
          summary = "已通过 L2 前台受控点击授权窗口坐标（已还原光标）";
        } else {
          changed = DispatchBackgroundClick(h, sx, sy, rightBtn, dbl);
          routeUsed = "window-message";
          summary = "已投递窗口点击消息，目标状态需再次核实";
        }
      } else if (kind == "click_and_type") {
        if (!allowForeground) {
          return Block("L2_REQUIRED", "视觉点击输入需要开启 L2 前台受控通道");
        }
        if (string.IsNullOrEmpty(value)) {
          return Block("EMPTY_INPUT", "缺少要输入的文本内容");
        }
        int sx, sy;
        string pErrCode, pErrMsg;
        if (!ResolveTargetScreenPoint(req, h, wRect, out sx, out sy, out pErrCode, out pErrMsg)) {
          return new Dictionary<string, object> { { "ok", false }, { "code", pErrCode }, { "windowIdentityValid", true }, { "error", pErrMsg } };
        }
        if (IsPointInsidePasswordField(h, root, wRect, sx, sy)) {
          return Block("PASSWORD_FIELD_BLOCKED", "安全策略禁止点击或输入密码框区域");
        }
        if (!WaitQuietInput(350, 900)) return Block("USER_ACTIVE", "检测到用户正在操作键鼠，已礼让暂停");
        if (!FocusWindow(h)) return Block("FOCUS_LOST", "未能安全聚焦授权窗口，已停止输入");
        string liveTitle, liveProc;
        RECT liveRect;
        if (IsDesktopLocked() || !VerifyWindow(h, expectedPid, out liveTitle, out liveProc, out liveRect) ||
            !SameRect(wRect, liveRect) || liveTitle != preTitle) return Block("WINDOW_CHANGED", "输入前窗口已变更");

        // Click & optional clearFirst first, THEN capture lightweight pre-typing PrintWindow snapshot
        // so re-typing identical text after clearFirst still produces clean positive pixel delta!
        bool verifyVisualEffect = !req.ContainsKey("verifyVisualEffect") || Convert.ToBoolean(req["verifyVisualEffect"]);
        int winW = Math.Max(1, wRect.Right - wRect.Left);
        int winH = Math.Max(1, wRect.Bottom - wRect.Top);

        if (!SendMouseClickVirtual(sx, sy, false, false, true)) return Block("INPUT_FAILED", "未能点击目标输入区域");
        systemPointerMoved = true;
        Thread.Sleep(55);
        if (clearFirst) {
          SendKeyCombo(VK_CONTROL, VK_A);
          Thread.Sleep(20);
          SendKeyCombo(0, VK_BACK);
          Thread.Sleep(30);
        }
        int preStride = 0;
        byte[] preBgra = verifyVisualEffect ? CaptureWindowBgraQuick(h, winW, winH, out preStride) : null;

        string typeFail;
        if (!SendUnicodeTextVerified(h, expectedPid, preProc, value, out typeFail)) {
          return Block(typeFail == "" ? "INPUT_FAILED" : typeFail, "前台受控键入中断（窗口焦点或锁屏变化）");
        }

        // Verify local pixel delta around target input region so missed clicks NEVER silently report ok=true!
        if (verifyVisualEffect && preBgra != null) {
          Thread.Sleep(45);
          int postStride = 0;
          byte[] postBgra = CaptureWindowBgraQuick(h, winW, winH, out postStride);
          if (postBgra != null && postStride == preStride) {
            int localCx = sx - wRect.Left;
            int localCy = sy - wRect.Top;
            int changedPx = CountChangedPixelsInBand(preBgra, postBgra, preStride, winW, winH, localCx, localCy, 260, 110);
            if (changedPx >= 0 && changedPx < 4) {
              var failRes = Block("INPUT_NO_VISUAL_EFFECT", "L2 点击键入后目标区域未检测到任何画面变化（可能未命中输入框或焦点被拒），已中止防误操作");
              failRes["systemPointerMoved"] = true;
              failRes["localChangedPixels"] = changedPx;
              return failRes;
            }
          }
        }

        changed = true;
        routeUsed = verifyVisualEffect ? "l2-pixel-verified" : "l2-foreground-unicode";
        summary = "已通过 L2 零剪贴板 Unicode 键入并经像素差分核验 " + value.Length + " 个字符";
      } else if (kind == "invoke" || kind == "click_control") {
        var el = FindControl(root, h, expectedPid, refId, runtimeId, targetAid, targetName, targetType);
        if (el == null) {
          return new Dictionary<string, object> { { "ok", false }, { "code", "CONTROL_NOT_FOUND" }, { "windowIdentityValid", true }, { "error", "未在授权窗口内找到目标控件：" + (refId ?? targetName ?? targetAid ?? targetType) } };
        }
        if (LooksLikePasswordControl(el.Current.IsPassword, ShortControlType(el.Current.ControlType), el.Current.Name, el.Current.AutomationId)) {
          return new Dictionary<string, object> { { "ok", false }, { "code", "PASSWORD_FIELD_BLOCKED" }, { "windowIdentityValid", true }, { "error", "禁止对密码输入框执行自动化操作" } };
        }
        object pat;
        IntPtr button = NativeChild(h,expectedPid,el,"BUTTON");
        if (button != IntPtr.Zero && el.Current.ControlType == ControlType.Button) {
          SendMessage(button, 0x00F5, IntPtr.Zero, null);
          changed = true;
          routeUsed = "win32-button";
          summary = "已向指定按钮投递点击，请核实应用结果";
        } else if (el.TryGetCurrentPattern(InvokePattern.Pattern, out pat)) {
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
      } else if (kind == "set_value" || kind == "type_text") {
        var el = FindControl(root, h, expectedPid, refId, runtimeId, targetAid, targetName, string.IsNullOrEmpty(targetType) ? "Edit" : targetType);
        if (el == null) {
          return new Dictionary<string, object> { { "ok", false }, { "code", "CONTROL_NOT_FOUND" }, { "windowIdentityValid", true }, { "error", "未在授权窗口内找到可编辑控件：" + (refId ?? targetName ?? targetAid ?? "Edit") } };
        }
        bool editReadOnly, editWinPwd;
        IntPtr edit = NativeEditChild(h, expectedPid, el, out editReadOnly, out editWinPwd);
        if (editWinPwd || LooksLikePasswordControl(el.Current.IsPassword, ShortControlType(el.Current.ControlType), el.Current.Name, el.Current.AutomationId)) {
          return new Dictionary<string, object> { { "ok", false }, { "code", "PASSWORD_FIELD_BLOCKED" }, { "windowIdentityValid", true }, { "error", "安全策略禁止向密码框填入文本" } };
        }
        object pat;
        bool hasWritableValue = el.TryGetCurrentPattern(ValuePattern.Pattern, out pat) && !((ValuePattern)pat).Current.IsReadOnly;
        if (!hasWritableValue && (edit == IntPtr.Zero || editReadOnly)) {
          // Automatic L1 -> L2 escalation for rich-text / Qt / Electron controls without writable ValuePattern
          if (allowForeground) {
            System.Windows.Rect cb = el.Current.BoundingRectangle;
            if (!double.IsInfinity(cb.X) && cb.Width > 0 && cb.Height > 0) {
              int cx = (int)(cb.X + cb.Width / 2);
              int cy = (int)(cb.Y + cb.Height / 2);
              if (cx >= wRect.Left && cx < wRect.Right && cy >= wRect.Top && cy < wRect.Bottom && !IsPointInsidePasswordField(h, root, wRect, cx, cy)) {
                if (!WaitQuietInput(350, 900)) return Block("USER_ACTIVE", "检测到用户正在操作键鼠，已礼让暂停");
                if (!FocusWindow(h)) return Block("FOCUS_LOST", "L2 升级聚焦失败，已停止写入");
                if (!SendMouseClickVirtual(cx, cy, false, false, true)) return Block("INPUT_FAILED", "L2 点击控件失败");
                systemPointerMoved = true;
                Thread.Sleep(50);
                if (kind == "set_value") {
                  SendKeyCombo(VK_CONTROL, VK_A);
                  Thread.Sleep(20);
                  SendKeyCombo(0, VK_BACK);
                  Thread.Sleep(20);
                }
                string typeFail;
                if (!SendUnicodeTextVerified(h, expectedPid, preProc, value ?? "", out typeFail)) {
                  return Block(typeFail == "" ? "INPUT_FAILED" : typeFail, "L2 前台键入中断");
                }
                bool readOk = ReadMatches(h, expectedPid, el, value ?? "");
                changed = true;
                routeUsed = readOk ? "l2-uia-verified" : "l2-foreground-unicode";
                summary = readOk ? ("L2 已键入并回读核对 " + (value ?? "").Length + " 个字符") : ("L2 已零剪贴板键入 " + (value ?? "").Length + " 个字符（富文本控件将由视觉帧复核）");
              } else {
                return Block("OUT_OF_WINDOW_BOUNDS", "目标控件超出授权窗口或命中密码区域");
              }
            } else {
              return Block("NOT_VERIFIED","该控件无可见区域且不支持安全写入，请手动填写");
            }
          } else {
            return Block("NOT_VERIFIED","该控件不支持安全写入及回读，请手动填写");
          }
        } else {
          string existingText = "";
          if (kind == "type_text") {
            bool fromTp;
            if (hasWritableValue) existingText = ((ValuePattern)pat).Current.Value ?? "";
            else if (!TryReadControlText(h, expectedPid, el, out existingText, out fromTp))
              return Block("NOT_VERIFIED","无法读取现有文本以安全追加，请手动填写");
          }
          string textVal = existingText + (value ?? "");
          if (edit != IntPtr.Zero) {
            string winText = NormalizeLineEndings(textVal).Replace("\n", "\r\n");
            SendMessage(edit, WM_SETTEXT, IntPtr.Zero, winText);
          } else {
            ((ValuePattern)pat).SetValue(textVal);
          }
          if (!ReadMatches(h, expectedPid, el, textVal)) return Block("READBACK_MISMATCH","写入后回读不一致，已停止");
          changed = true;
          routeUsed = edit != IntPtr.Zero ? (hasWritableValue ? "win32-readback" : "win32-document-readback") : "uia-value";
          summary = "已回读核对 " + textVal.Length + " 个字符";
        }
      } else if (kind == "send_keys") {
        string mapped = MapKeyChord(value);
        if (string.IsNullOrEmpty(mapped)) {
          return new Dictionary<string, object> { { "ok", false }, { "code", "UNSUPPORTED_KEY" }, { "windowIdentityValid", true }, { "error", "不支持的快捷键：" + value } };
        }
        if (!WaitQuietInput(350, 900)) {
          return new Dictionary<string, object> { { "ok", false }, { "code", "USER_ACTIVE" }, { "windowIdentityValid", true }, { "error", "检测到用户正在输入，已礼让取消按键" } };
        }
        if (allowForeground && GetForegroundWindow() != h) {
          if (!FocusWindow(h)) return Block("FOCUS_LOST", "未能聚焦授权窗口，取消按键");
        }
        var focused = AutomationElement.FocusedElement;
        if (GetForegroundWindow()!=h || IsDesktopLocked() || focused==null ||
            focused.Current.ProcessId!=expectedPid || !focused.Current.HasKeyboardFocus ||
            LooksLikePasswordControl(focused.Current.IsPassword,ShortControlType(focused.Current.ControlType),focused.Current.Name,focused.Current.AutomationId))
          return Block("FOCUS_LOST", "焦点发生变化或不可安全操作，取消按键");
        bool hasMatcher = refId != "" || runtimeId != "" || targetAid != "" || targetName != "" || targetType != "";
        if (hasMatcher || !allowForeground) {
          var matching = FindControl(root, h, expectedPid, refId, runtimeId, targetAid, targetName, targetType);
          if (matching == null || !Automation.Compare(focused, matching) || GetForegroundWindow()!=h || !matching.Current.HasKeyboardFocus)
            return Block("FOCUS_LOST","未核实快捷键接收控件");
        }
        SendKeys.SendWait(mapped);
        changed = true;
        routeUsed = allowForeground ? "l2-foreground-keys" : "foreground-keys";
        summary = "已向授权窗口发送快捷键：" + value;
      } else if (kind == "attach_file") {
        if (!allowForeground) {
          // No generic UIA contract proves that a pasted file was attached to the right recipient.
          return Block("ATTACHMENT_UNVERIFIED","此应用没有可核验的附件回执，请手动核对文件与收件人，未自动提交");
        }
        string rawPath = (value ?? "").Trim();
        if (string.IsNullOrEmpty(rawPath) || !Path.IsPathRooted(rawPath) || !File.Exists(rawPath)) {
          return Block("FILE_NOT_FOUND", "附件路径不存在或不是绝对路径：" + rawPath);
        }
        var fi = new FileInfo(rawPath);
        if ((fi.Attributes & FileAttributes.ReparsePoint) != 0 || (fi.Attributes & FileAttributes.Directory) != 0 || fi.Length > 2L * 1024 * 1024 * 1024) {
          return Block("INVALID_ATTACHMENT", "仅允许附加普通本地文件（禁止符号链接、目录或超过 2 GiB 文件）");
        }
        if (!WaitQuietInput(350, 900)) return Block("USER_ACTIVE", "检测到用户正在操作键鼠，已礼让暂停");
        if (!FocusWindow(h)) return Block("FOCUS_LOST", "未能聚焦授权窗口，取消附件粘贴");
        if (req.ContainsKey("rx") && req.ContainsKey("ry")) {
          int sx, sy;
          string pErrCode, pErrMsg;
          if (!ResolveTargetScreenPoint(req, h, wRect, out sx, out sy, out pErrCode, out pErrMsg)) {
            return Block(pErrCode, pErrMsg);
          }
          if (IsPointInsidePasswordField(h, root, wRect, sx, sy)) {
            return Block("PASSWORD_FIELD_BLOCKED", "禁止在密码框区域粘贴文件");
          }
          SendMouseClickVirtual(sx, sy, false, false, true);
          systemPointerMoved = true;
          Thread.Sleep(55);
        }
        string dropCode, dropMsg;
        if (!AttachFileViaClipboardDrop(h, expectedPid, fi.FullName, out dropCode, out dropMsg)) {
          return Block(dropCode == "" ? "ATTACHMENT_UNVERIFIED" : dropCode, dropMsg == "" ? "文件附件投递失败" : dropMsg);
        }
        changed = true;
        routeUsed = "l2-clipboard-file-drop";
        summary = "已通过 L2 剪贴板保护通道预填文件「" + fi.Name + "」（原剪贴板已还原，发送前须人工确认）";
      } else {
        return new Dictionary<string, object> { { "ok", false }, { "code", "UNKNOWN_ACTION" }, { "windowIdentityValid", true }, { "error", "未知动作类型：" + kind } };
      }

      string postTitle, postProc;
      RECT postRect;
      bool validAfter = !IsDesktopLocked() && VerifyWindow(h, expectedPid, out postTitle, out postProc, out postRect);
      return new Dictionary<string, object> {
        { "ok", validAfter && changed },
        { "verified", validAfter && changed },
        { "changed", changed },
        { "routeUsed", routeUsed },
        { "systemPointerMoved", systemPointerMoved },
        { "windowIdentityValid", validAfter },
        { "summary", summary }
      };
    } catch (Exception ex) {
      if (ex.Message == "CONTROL_AMBIGUOUS") return Block("CONTROL_AMBIGUOUS","目标控件不唯一或无法完整遍历，操作已停止");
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
    if (cmd == "perform_batch") {
      return PerformBatch(req);
    }
    if (cmd == "compute_patch_hash") {
      return ComputePatchHashCommand(req);
    }
    if (cmd == "relocate_visual_anchor") {
      return RelocateVisualAnchorCommand(req);
    }
    if (cmd == "reset_cache") {
      s_lastSnap = null;
      s_lastGrid16 = null;
      s_lastRedactedBgra = null;
      s_lastGridHwnd = IntPtr.Zero;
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
