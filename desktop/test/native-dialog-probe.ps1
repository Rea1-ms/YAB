param([int]$PreviewProcessId, [string]$Executable, [string]$ReportPath, [string]$Kind = 'message', [int]$ExpectedTheme = -1)
$ErrorActionPreference = 'Stop'
# Inspect only the explicitly launched, isolated preview. Never search by the
# product name or send input to another installer or a running application.
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
public class YabPopupSample {
    public int Attempt { get; set; }
    public bool Ready { get; set; }
    public int ButtonWitness { get; set; }
    public string Prompt { get; set; }
    public uint Thread { get; set; }
    public bool Themed { get; set; }
    public bool InitiallyThemed { get; set; }
    public bool Redrawn { get; set; }
    public int Body { get; set; }
    public int Footer { get; set; }
    public int Button { get; set; }
    public int ButtonId { get; set; }
    public int ButtonStyle { get; set; }
    public int StatusBackground { get; set; }
    public int StatusCanvas { get; set; }
    public int[] HeaderBackgrounds { get; set; }
}
public static class YabDialogProbe {
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    delegate bool EnumCallback(IntPtr window, IntPtr state);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumCallback callback, IntPtr state);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr window, EnumCallback callback, IntPtr state);
    [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr window);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr window, int index);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder text, int count);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll")] static extern IntPtr GetDlgItem(IntPtr window, int id);
    [DllImport("user32.dll")] static extern IntPtr GetParent(IntPtr window);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int count);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr SendMessageTimeout(
        IntPtr window, uint message, IntPtr wparam, IntPtr lparam, uint flags, uint ms, out IntPtr result);
    static bool ReadTheme(IntPtr window, string kind, out bool themed) {
        themed = false;
        if (kind != "message") return true;
        IntPtr result;
        if (SendMessageTimeout(window, 0x8546, IntPtr.Zero, IntPtr.Zero, 0x22, 500, out result) == IntPtr.Zero)
            return false;
        themed = result == new IntPtr(1);
        return themed || result == IntPtr.Zero;
    }
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr window, out Rect rect);
    [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr window);
    [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr window, IntPtr dc);
    [DllImport("gdi32.dll")] static extern int GetPixel(IntPtr dc, int x, int y);
    [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr dc);
    [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleBitmap(IntPtr dc, int width, int height);
    [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr dc, IntPtr bitmap);
    [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr dc);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr bitmap);
    [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr window, IntPtr dc, uint flags);
    [DllImport("user32.dll")] static extern bool RedrawWindow(IntPtr window, IntPtr area, IntPtr region, uint flags);
    [DllImport("user32.dll", SetLastError=true)] static extern bool PostMessage(IntPtr window, uint message, IntPtr wparam, IntPtr lparam);
    struct Rect { public int Left, Top, Right, Bottom; }
    public static bool ValidFrame(params int[] colors) {
        bool painted = false;
        foreach (int color in colors) {
            if (color < 0 || color > 0xffffff) return false;
            painted |= color != 0;
        }
        return painted;
    }
    static int[] RenderedPixels(IntPtr window, params int[] points) {
        var pixels = new int[points.Length / 2];
        Array.Fill(pixels, -1);
        Rect rect;
        if (window == IntPtr.Zero || !GetClientRect(window, out rect) || rect.Right <= 0 || rect.Bottom <= 0) return pixels;
        IntPtr source = GetDC(window);
        if (source == IntPtr.Zero) return pixels;
        IntPtr dc = IntPtr.Zero, bitmap = IntPtr.Zero, original = IntPtr.Zero;
        try {
            dc = CreateCompatibleDC(source);
            if (dc == IntPtr.Zero) return pixels;
            bitmap = CreateCompatibleBitmap(source, rect.Right, rect.Bottom);
            if (bitmap == IntPtr.Zero) return pixels;
            original = SelectObject(dc, bitmap);
            if (original == IntPtr.Zero || !PrintWindow(window, dc, 3)) return pixels;
            for (int i = 0; i < pixels.Length; i++) pixels[i] = GetPixel(dc, points[2 * i], points[2 * i + 1]);
            // A successful PrintWindow can still yield a blank bitmap. A
            // black point is legal if other pixels show a rendered surface.
            if (Array.TrueForAll(pixels, color => color == 0)
                && !ValidFrame(GetPixel(dc, rect.Right / 2, rect.Bottom / 2),
                    GetPixel(dc, rect.Right / 4, rect.Bottom / 4),
                    GetPixel(dc, rect.Right - 1, rect.Bottom - 1))) Array.Fill(pixels, -1);
            return pixels;
        } finally {
            if (original != IntPtr.Zero) SelectObject(dc, original);
            if (bitmap != IntPtr.Zero) DeleteObject(bitmap);
            if (dc != IntPtr.Zero) DeleteDC(dc);
            ReleaseDC(window, source);
        }
    }
    public static bool Dispatch(HashSet<string> handled, string prompt, Func<bool> post) {
        if (handled.Contains(prompt)) return true;
        return post() && handled.Add(prompt);
    }
    public static bool CanPost(YabPopupSample sample, bool message, int id, int theme) {
        if (!sample.Ready || !sample.Redrawn || !ValidFrame(sample.Body, sample.Footer)) return false;
        if (!message) return true;
        if (sample.InitiallyThemed != (theme == 1) || sample.Themed != (theme == 1)
            || sample.ButtonId != id || sample.ButtonStyle < 0 || sample.ButtonStyle > 1
            || !ValidFrame(sample.Button, sample.ButtonWitness)) return false;
        return sample.Prompt.Contains(":init:") || ValidFrame(sample.HeaderBackgrounds[0],
            sample.HeaderBackgrounds[1], sample.HeaderBackgrounds[2], sample.StatusBackground, sample.StatusCanvas);
    }
    public static List<YabPopupSample> Run(Process preview, string kind, int theme, List<YabPopupSample> history) {
        int process = preview.Id;
        var samples = new List<YabPopupSample>();
        var handled = new HashSet<string>();
        var attempts = new Dictionary<string, int>();
        var watch = Stopwatch.StartNew();
        var visible = new List<string>();
        while (watch.ElapsedMilliseconds < 25000) {
            if (preview.HasExited) return samples;
            Exception failure = null;
            EnumWindows((window, state) => {
                uint owner; uint thread = GetWindowThreadProcessId(window, out owner);
                if (owner != process) return true;
                var text = new StringBuilder(1024);
                GetWindowText(kind == "message" ? GetDlgItem(window, 65535) : window, text, text.Capacity);
                string prompt = text.ToString();
                if (!visible.Contains(prompt)) visible.Add(prompt);
                if (!prompt.StartsWith("YAB-PREVIEW:") || handled.Contains(prompt)) return true;
                int step = int.Parse(prompt.Substring(prompt.LastIndexOf(':') + 1));
                int id = prompt.Contains(":init:") ? 2 : new int[] { 4, 2, 1, 2, 2 }[step - 1];
                if (kind == "folder") id = step == 1 ? 1 : 2;
                IntPtr button = GetDlgItem(window, id);
                if (kind != "message") EnumChildWindows(window, (child, ignored) => {
                    var type = new StringBuilder(100);
                    var caption = new StringBuilder(100);
                    GetClassName(child, type, type.Capacity);
                    GetWindowText(child, caption, caption.Capacity);
                    string description = type + ":" + GetDlgCtrlID(child) + ":" + caption;
                    if (!visible.Contains(description)) visible.Add(description);
                    if (type.ToString() == "Button") {
                        if (kind == "folder" && GetDlgCtrlID(child) == id) button = child;
                        if (kind == "shell" && caption.ToString().Contains(prompt.Contains(":file:") ? "取消" : "确定")) button = child;
                    }
                    return true;
                }, IntPtr.Zero);
                if (button == IntPtr.Zero) return true;
                int count;
                attempts.TryGetValue(prompt, out count);
                if (count >= 10) {
                    failure = new InvalidOperationException("Invalid or blank preview after 10 attempts: " + prompt);
                    return false;
                }
                attempts[prompt] = count + 1;
                bool ready = kind != "message" || IsWindowVisible(window);
                bool initiallyThemed, themed;
                if (!ReadTheme(window, kind, out initiallyThemed)) {
                    failure = new InvalidOperationException("Initial theme query failed: " + prompt);
                    return false;
                }
                bool redrawn = RedrawWindow(window, IntPtr.Zero, IntPtr.Zero, 0x185);
                Thread.Sleep(160);
                Rect rect; GetClientRect(window, out rect);
                // Render the explicitly owned HWND instead of reading its screen
                // surface, which can be clipped by another concurrent preview.
                int[] rendered = RenderedPixels(window, 5, 5, 5, rect.Bottom - 5);
                int body = rendered[0], footer = rendered[1];
                int[] colors = kind == "message" ? RenderedPixels(button, 8, 7, 5, 5) : new int[] { -1, -1 };
                int status = -1, canvas = -1;
                int[] headers = new int[] { -1, -1, -1 };
                EnumWindows((wizard, ignored) => {
                    uint wizardProcess; GetWindowThreadProcessId(wizard, out wizardProcess);
                    if (wizardProcess != process) return true;
                    for (int i = 0; i < headers.Length; i++) {
                        IntPtr header = GetDlgItem(wizard, new int[] { 1037, 1038, 1039 }[i]);
                        if (header == IntPtr.Zero) continue;
                        Rect bounds; GetClientRect(header, out bounds);
                        headers[i] = RenderedPixels(header, bounds.Right - 1, bounds.Bottom - 1)[0];
                    }
                    EnumChildWindows(wizard, (child, unused) => {
                        if (GetDlgCtrlID(child) == 0x7F10) {
                            Rect bounds; GetClientRect(child, out bounds);
                            status = RenderedPixels(child, bounds.Right - 3, bounds.Bottom / 2)[0];
                            IntPtr page = GetParent(child);
                            GetClientRect(page, out bounds);
                            canvas = RenderedPixels(page, bounds.Right - 3, bounds.Bottom - 3)[0];
                        }
                        return true;
                    }, IntPtr.Zero);
                    return true;
                }, IntPtr.Zero);
                int buttonId = GetDlgCtrlID(button), style = GetWindowLong(button, -16);
                if (!ReadTheme(window, kind, out themed)) {
                    failure = new InvalidOperationException("Theme query failed after redraw: " + prompt);
                    return false;
                }
                var sample = new YabPopupSample { Prompt = prompt, Thread = thread,
                    Attempt = count + 1, Ready = ready, ButtonWitness = colors[1],
                    InitiallyThemed = initiallyThemed, Redrawn = redrawn,
                    Themed = themed,
                    Body = body, Footer = footer, Button = colors[0], ButtonId = buttonId,
                    ButtonStyle = style == 0 ? -1 : style & 15,
                    StatusBackground = status, StatusCanvas = canvas, HeaderBackgrounds = headers };
                history.Add(sample);
                if (!ready) return true;
                if (!redrawn || (kind == "message" && (theme < 0 || initiallyThemed != (theme == 1)
                    || sample.Themed != (theme == 1)))) {
                    failure = new InvalidOperationException("Unexpected initial theme or redraw failure: " + prompt);
                    return false;
                }
                if (!CanPost(sample, kind == "message", id, theme)) return true;
                uint target;
                if (preview.HasExited || GetWindowThreadProcessId(window, out target) != thread || target != process
                    || GetWindowThreadProcessId(button, out target) != thread || target != process) {
                    failure = new InvalidOperationException("Lost preview ownership: " + prompt);
                    return false;
                }
                if (!Dispatch(handled, prompt, () => kind == "message"
                    ? PostMessage(window, 0x111, new IntPtr(sample.ButtonId), button)
                    : PostMessage(button, 0xF5, IntPtr.Zero, IntPtr.Zero))) {
                    failure = new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "PostMessage failed: " + prompt);
                    return false;
                }
                samples.Add(sample);
                return true;
            }, IntPtr.Zero);
            if (failure != null) throw failure;
            // The shell preview opens exactly one picker. Its caller checks
            // the actual cancellation and process exit separately.
            if (kind == "shell" && samples.Count == 1) return samples;
            Thread.Sleep(25);
        }
        throw new TimeoutException("The isolated preview did not complete its message boxes. Seen: " + string.Join(" | ", visible)
            + "; handled: " + string.Join(" | ", handled));
    }
}
'@
$preview = Get-Process -Id $PreviewProcessId
try {
    if ($preview.Path -ne $Executable) { throw 'The preview process does not match the requested executable.' }
    $history = [Collections.Generic.List[YabPopupSample]]::new()
    try {
        [YabDialogProbe]::Run($preview, $Kind, $ExpectedTheme, $history) | ConvertTo-Json -Depth 3 -AsArray | Set-Content -LiteralPath $ReportPath -Encoding utf8
    } finally {
        ConvertTo-Json -InputObject $history -Depth 4 | Set-Content -LiteralPath ($ReportPath + '.attempts.json') -Encoding utf8
    }
} finally {
    $preview.Dispose()
}
