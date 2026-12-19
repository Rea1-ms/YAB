// Native NSIS control and message-box painting. Windows retains all input,
// focus, radio-group, default-button and accessibility behavior.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <commctrl.h>
#include <shellapi.h>
#include <shobjidl.h>
#include <uxtheme.h>
#include <dwmapi.h>
#include <richedit.h>
#include <gdiplus.h>
#include <shlwapi.h>
#include <atomic>
#include <mutex>
#include <string>
#include <new>
#include <cwchar>
#include <utility>
#include "checkbox-assets.h"

using namespace Gdiplus;

struct StackEntry { StackEntry* next; wchar_t text[1]; };
static std::atomic<bool> dark{false}, highContrast{false};
static std::atomic<ULONG_PTR> graphicsToken{0};
static std::atomic<HBRUSH> statusBrush{nullptr};
static std::atomic<HWND> wizardWindow{nullptr};
static std::mutex themeMutex;

// Section callbacks run on a worker. Keep all actual control access on
// the creating thread and copy only the model under the lock. Never hold
// the lock across a synchronous window message or a paint callback.
static thread_local HWND statusLabel = nullptr, progressBar = nullptr, totalProgressBar = nullptr;
static constexpr UINT refreshProgressMessage = WM_APP + 0x542;
struct ProgressState {
    std::wstring text;
    int start = 0, end = 99, percent = 0;
    HWND target = nullptr;
    UINT_PTR generation = 0;
};
static ProgressState progress;
static std::mutex progressMutex;

static void BindProgress(HWND target, std::wstring text) {
    std::lock_guard<std::mutex> lock(progressMutex);
    progress = {std::move(text), 0, 99, 0, target, progress.generation + 1};
}

static void SetProgress(std::wstring text, int start = -1, int end = -1, bool complete = false) {
    HWND target;
    UINT_PTR generation;
    {
        std::lock_guard<std::mutex> lock(progressMutex);
        target = progress.target;
        if (!target) return;
        generation = progress.generation;
        progress.text = std::move(text);
        // A copy retry must not roll progress backwards.
        if (start >= progress.start && start <= end && end < 100) {
            progress.start = start;
            progress.end = end;
            if (start > progress.percent) progress.percent = start;
        }
        if (complete) progress.percent = 100;
    }
    DWORD process = 0;
    if (GetWindowThreadProcessId(target, &process) && process == GetCurrentProcessId())
        SendMessage(target, refreshProgressMessage, generation, 0);
}

static bool ProgressSnapshot(HWND target, UINT_PTR generation, int local, ProgressState& snapshot) {
    std::lock_guard<std::mutex> lock(progressMutex);
    if (!target || progress.target != target || (generation && generation != progress.generation)) return false;
    if (local >= 0) {
        const int mapped = progress.start + local * (progress.end - progress.start) / 100;
        if (mapped > progress.percent) progress.percent = mapped;
    }
    snapshot = progress;
    return true;
}
// NSIS executes installation and removal sections on a separate thread.
// Windows removes that thread's hook when it exits; the GUI hook is removed
// with the wizard. /NOUNLOAD keeps the callback code alive in both cases.
static thread_local HHOOK messageBoxHook = nullptr;
static constexpr UINT_PTR subclassId = 0x594142;
static constexpr UINT refreshDpiMessage = WM_APP + 0x541;
static Bitmap* checkboxImages[3][checkboxSizeCount] = {};

static void ApplyWizardIcons(HWND parent);

struct SidebarImage {
    HBITMAP source = nullptr;
    HBITMAP replacement = nullptr;
    int width = 0, height = 0;
    bool resizing = false;
};

static void ResizeSidebar(HWND window, SidebarImage* image) {
    if (image->resizing) return;
    RECT rect;
    GetClientRect(window, &rect);
    const int width = rect.right, height = rect.bottom;
    if (width <= 0 || height <= 0 || (width == image->width && height == image->height)) return;
    BITMAP source = {};
    if (!GetObject(image->source, sizeof(source), &source)) return;
    const HDC dc = GetDC(window);
    const HDC input = CreateCompatibleDC(dc), output = CreateCompatibleDC(dc);
    HBITMAP bitmap = CreateCompatibleBitmap(dc, width, height);
    if (input && output && bitmap) {
        const HGDIOBJ previousInput = SelectObject(input, image->source);
        const HGDIOBJ previousOutput = SelectObject(output, bitmap);
        SetStretchBltMode(output, HALFTONE);
        SetBrushOrgEx(output, 0, 0, nullptr);
        const BOOL rendered = StretchBlt(output, 0, 0, width, height, input, 0, 0,
            source.bmWidth, source.bmHeight, SRCCOPY);
        SelectObject(input, previousInput);
        SelectObject(output, previousOutput);
        if (rendered) {
            image->resizing = true;
            SendMessage(window, STM_SETIMAGE, IMAGE_BITMAP, reinterpret_cast<LPARAM>(bitmap));
            image->resizing = false;
            if (image->replacement) DeleteObject(image->replacement);
            image->replacement = bitmap;
            image->width = width;
            image->height = height;
            bitmap = nullptr;
        }
    }
    if (bitmap) DeleteObject(bitmap);
    if (input) DeleteDC(input);
    if (output) DeleteDC(output);
    ReleaseDC(window, dc);
}

static LRESULT CALLBACK SidebarProc(HWND window, UINT message, WPARAM wparam, LPARAM lparam,
    UINT_PTR, DWORD_PTR data) {
    auto* image = reinterpret_cast<SidebarImage*>(data);
    const LRESULT result = DefSubclassProc(window, message, wparam, lparam);
    if (message == WM_SIZE || message == WM_DPICHANGED_AFTERPARENT) ResizeSidebar(window, image);
    if (message == WM_NCDESTROY) {
        RemoveWindowSubclass(window, SidebarProc, subclassId);
        if (image->replacement) DeleteObject(image->replacement);
        DeleteObject(image->source);
        delete image;
    }
    return result;
}

static Bitmap* CheckboxImage(int state, int size) {
    int index = 0;
    while (index + 1 < checkboxSizeCount && checkboxSizes[index] < size) ++index;
    auto*& cached = checkboxImages[state][index];
    if (cached) return cached;
    HMODULE module = nullptr;
    if (!GetModuleHandleEx(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
        reinterpret_cast<LPCWSTR>(&CheckboxImage), &module)) return nullptr;
    const HRSRC resource = FindResource(module, MAKEINTRESOURCE(checkboxResourceIds[state][index]), RT_RCDATA);
    if (!resource) return nullptr;
    const DWORD length = SizeofResource(module, resource);
    const auto* bytes = static_cast<const BYTE*>(LockResource(LoadResource(module, resource)));
    if (!bytes || !length) return nullptr;
    IStream* stream = SHCreateMemStream(bytes, length);
    if (!stream) return nullptr;
    {
        Bitmap image(stream);
        if (image.GetLastStatus() == Ok) {
            cached = image.Clone(0, 0, image.GetWidth(), image.GetHeight(), PixelFormat32bppARGB);
        }
    }
    stream->Release();
    return cached;
}

struct RichStream { const char* text; size_t length; size_t position; };
static DWORD CALLBACK ReadRichText(DWORD_PTR cookie, LPBYTE buffer, LONG count, LONG* read) {
    auto* stream = reinterpret_cast<RichStream*>(cookie);
    const size_t remaining = stream->length - stream->position;
    const size_t size = remaining < static_cast<size_t>(count) ? remaining : static_cast<size_t>(count);
    memcpy(buffer, stream->text + stream->position, size);
    stream->position += size;
    *read = static_cast<LONG>(size);
    return 0;
}

static COLORREF LicenseTextColor() {
    return highContrast ? GetSysColor(COLOR_WINDOWTEXT) : dark ? RGB(240, 240, 240) : RGB(32, 32, 32);
}

static void ColorLicense(HWND window) {
    CHARFORMAT2W format = {};
    format.cbSize = sizeof(format);
    format.dwMask = CFM_COLOR;
    format.crTextColor = LicenseTextColor();
    // WM_SETFONT resets RichEdit's text to CFE_AUTOCOLOR. Restore an explicit
    // foreground after native font/DPI handling, including the default style.
    // SCF_ALL changes color without selecting text or reloading the document.
    SendMessage(window, EM_SETCHARFORMAT, SCF_DEFAULT, reinterpret_cast<LPARAM>(&format));
    SendMessage(window, EM_SETCHARFORMAT, SCF_ALL, reinterpret_cast<LPARAM>(&format));
    SendMessage(window, EM_SETBKGNDCOLOR, 0,
        highContrast ? GetSysColor(COLOR_WINDOW) : dark ? RGB(32, 32, 32) : GetSysColor(COLOR_WINDOW));
}

static LRESULT CALLBACK LicenseProc(HWND window, UINT message, WPARAM wparam, LPARAM lparam,
    UINT_PTR, DWORD_PTR) {
    if (message == WM_NCDESTROY) RemoveWindowSubclass(window, LicenseProc, subclassId);
    const LRESULT result = DefSubclassProc(window, message, wparam, lparam);
    if (message == WM_SETFONT || message == WM_THEMECHANGED || message == WM_SYSCOLORCHANGE
        || message == WM_DPICHANGED || message == WM_DPICHANGED_AFTERPARENT) ColorLicense(window);
    return result;
}

static void FormatLicense(HWND window) {
    // The subclass belongs to this RichEdit instance. Attach before sending
    // messages so reentrant theme changes cannot reflow the formatted text.
    DWORD_PTR data = 0;
    if (GetWindowSubclass(window, LicenseProc, subclassId, &data)
        || !SetWindowSubclass(window, LicenseProc, subclassId, 0)) return;
    // A previous attachment may have failed. Leave a reader's position alone.
    CHARRANGE selection = {};
    SendMessage(window, EM_EXGETSEL, 0, reinterpret_cast<LPARAM>(&selection));
    if (selection.cpMin || selection.cpMax || SendMessage(window, EM_GETFIRSTVISIBLELINE, 0, 0)) return;
    std::wstring original(static_cast<size_t>(GetWindowTextLength(window)) + 1, L'\0');
    original.resize(static_cast<size_t>(GetWindowText(window, &original[0], static_cast<int>(original.size()))));
    const COLORREF text = LicenseTextColor();
    std::string rtf = "{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0 Microsoft YaHei UI;}}"
        "{\\colortbl;\\red" + std::to_string(GetRValue(text)) + "\\green" + std::to_string(GetGValue(text))
        + "\\blue" + std::to_string(GetBValue(text)) + ";}\\cf1\\f0\\fs18 ";
    std::wstring paragraph;
    auto flush = [&]() {
        if (paragraph.empty()) return;
        rtf += "\\pard\\ql\\li120\\ri120\\sa140 ";
        for (wchar_t character : paragraph) {
            if (character == L'\\' || character == L'{' || character == L'}') rtf += '\\';
            if (character < 128) rtf += static_cast<char>(character);
            else rtf += "\\u" + std::to_string(static_cast<short>(character)) + "?";
        }
        rtf += "\\par\n";
        paragraph.clear();
    };
    size_t offset = 0;
    while (offset < original.size()) {
        const size_t end = original.find(L'\n', offset);
        std::wstring line = original.substr(offset, end == std::wstring::npos ? end : end - offset);
        offset = end == std::wstring::npos ? original.size() : end + 1;
        const size_t first = line.find_first_not_of(L" \t\r");
        if (first == std::wstring::npos) { flush(); continue; }
        line = line.substr(first, line.find_last_not_of(L" \t\r") - first + 1);
        if (first > 6) {
            flush();
            rtf += "\\pard\\qc\\b\\sa140 ";
            for (wchar_t character : line) rtf += static_cast<char>(character);
            rtf += "\\b0\\par\n";
        } else {
            if (!paragraph.empty()) paragraph += L' ';
            paragraph += line;
        }
    }
    flush();
    rtf += '}';
    RichStream source = {rtf.data(), rtf.size(), 0};
    EDITSTREAM stream = {reinterpret_cast<DWORD_PTR>(&source), 0, ReadRichText};
    SendMessage(window, EM_STREAMIN, SF_RTF, reinterpret_cast<LPARAM>(&stream));
    SendMessage(window, EM_SETTARGETDEVICE, 0, 0);
    SendMessage(window, EM_SETSEL, 0, 0);
    SendMessage(window, WM_VSCROLL, SB_TOP, 0);
}

static std::wstring Pop(StackEntry** stack) {
    if (!*stack) return {};
    auto* entry = *stack;
    std::wstring value(entry->text);
    *stack = entry->next;
    GlobalFree(entry);
    return value;
}

static int Scale(HWND window, int value) {
    return MulDiv(value, static_cast<int>(GetDpiForWindow(window)), 96);
}

struct ControlFont {
    LOGFONT original = {};
    UINT dpi = 96;
    HFONT replacement = nullptr;
    bool changingDpi = false, assigning = false;
};

static void RememberFont(HWND window, HFONT handle, ControlFont* font) {
    LOGFONT original = {};
    if (!handle || !GetObject(handle, sizeof(original), &original)) return;
    font->original = original;
    font->dpi = GetDpiForWindow(window);
}

static void ScaleControlFont(HWND window, ControlFont* font) {
    // NSIS and nsDialogs set fonts after creating a template-based dialog.
    // PMv2 restores the template font on each DPI change, discarding those
    // overrides (including MUI's larger, bold welcome and finish titles).
    LOGFONT scaled = font->original;
    const UINT dpi = GetDpiForWindow(window);
    scaled.lfHeight = MulDiv(scaled.lfHeight, static_cast<int>(dpi), static_cast<int>(font->dpi));
    scaled.lfWidth = MulDiv(scaled.lfWidth, static_cast<int>(dpi), static_cast<int>(font->dpi));
    const HFONT replacement = CreateFontIndirect(&scaled);
    if (!replacement) return;
    font->assigning = true;
    SendMessage(window, WM_SETFONT, reinterpret_cast<WPARAM>(replacement), TRUE);
    font->assigning = false;
    if (font->replacement) DeleteObject(font->replacement);
    font->replacement = replacement;
}

static LRESULT CALLBACK FontProc(HWND window, UINT message, WPARAM wparam, LPARAM lparam,
    UINT_PTR, DWORD_PTR data) {
    auto* font = reinterpret_cast<ControlFont*>(data);
    if (message == WM_DPICHANGED || message == WM_DPICHANGED_BEFOREPARENT) font->changingDpi = true;
    if (message == WM_SETFONT && !font->assigning && !font->changingDpi
        && reinterpret_cast<HFONT>(wparam) != font->replacement) {
        // Page changes can assign a new font outside the system's DPI pass.
        // Keep that intentional update as the new, unrounded baseline.
        RememberFont(window, reinterpret_cast<HFONT>(wparam), font);
    }
    const LRESULT result = DefSubclassProc(window, message, wparam, lparam);
    if (message == WM_DPICHANGED || message == WM_DPICHANGED_AFTERPARENT) {
        ScaleControlFont(window, font);
        font->changingDpi = false;
    }
    if (message == WM_NCDESTROY) {
        RemoveWindowSubclass(window, FontProc, subclassId);
        if (font->replacement) DeleteObject(font->replacement);
        delete font;
    }
    return result;
}

static void PreserveControlFont(HWND window) {
    DWORD_PTR existing = 0;
    if (GetWindowSubclass(window, FontProc, subclassId, &existing)) return;
    const auto handle = reinterpret_cast<HFONT>(SendMessage(window, WM_GETFONT, 0, 0));
    LOGFONT original = {};
    if (!handle || !GetObject(handle, sizeof(original), &original)) return;
    auto* font = new (std::nothrow) ControlFont;
    if (!font) return;
    RememberFont(window, handle, font);
    if (!SetWindowSubclass(window, FontProc, subclassId, reinterpret_cast<DWORD_PTR>(font))) delete font;
}

// Subclass data belongs to this button until WM_NCDESTROY. No string
// property or shared atom is needed for painting or restoring the row.
struct ButtonState {
    bool shield = false;
    bool moving = false;
    int width = 0;
    int backOffset = 0;
    // Preserve the unexpanded row if a failed rollback cannot be measured.
    bool pending = false;
    int baseWidth = 0, backLeft = 0;
};

static LRESULT CALLBACK ControlProc(HWND, UINT, WPARAM, LPARAM, UINT_PTR, DWORD_PTR);

static ButtonState* ButtonData(HWND window) {
    DWORD_PTR data = 0;
    return GetWindowSubclass(window, ControlProc, subclassId, &data)
        ? reinterpret_cast<ButtonState*>(data) : nullptr;
}

static bool CustomButton(HWND window) {
    const auto state = ButtonData(window);
    return state != nullptr;
}

static bool Shield(HWND window) {
    const auto state = ButtonData(window);
    return state && state->shield;
}

static bool AttachButton(HWND window) {
    if (ButtonData(window)) return true;
    auto state = new (std::nothrow) ButtonState;
    if (!state) return false;
    if (SetWindowSubclass(window, ControlProc, subclassId, reinterpret_cast<DWORD_PTR>(state))) return true;
    delete state;
    return false;
}

static void LayoutShieldButton(HWND window, bool includeShield = true) {
    if (GetDlgCtrlID(window) != IDOK) return;
    auto state = ButtonData(window);
    if (!state || state->moving) return;
    const HWND parent = GetParent(window);
    const HWND back = GetDlgItem(parent, 3);
    RECT rect = {}, other = {};
    if (!GetWindowRect(window, &rect) || (back && !GetWindowRect(back, &other))) return;
    MapWindowPoints(nullptr, parent, reinterpret_cast<POINT*>(&rect), 2);
    if (back) MapWindowPoints(nullptr, parent, reinterpret_cast<POINT*>(&other), 2);
    if (state->pending) {
        state->width = rect.right - rect.left - state->baseWidth;
        state->backOffset = back ? state->backLeft - other.left : 0;
        state->pending = false;
    }
    const int previous = state->width;
    const int baseWidth = rect.right - rect.left - previous;
    int expansion = 0;
    if (includeShield && state->shield) {
        wchar_t title[1024] = {};
        GetWindowText(window, title, 1024);
        const HDC dc = GetDC(window);
        if (!dc) return;
        const auto font = reinterpret_cast<HFONT>(SendMessage(window, WM_GETFONT, 0, 0));
        const auto original = SelectObject(dc, font);
        RECT extent = {};
        const int measured = DrawText(dc, title, -1, &extent, DT_SINGLELINE | DT_CALCRECT);
        SelectObject(dc, original);
        ReleaseDC(window, dc);
        if (!measured) return;
        const int required = extent.right + Scale(window, 16) + Scale(window, 5) + 2 * Scale(window, 6);
        if (required > baseWidth) expansion = required - baseWidth;
    }
    const int change = expansion - previous;
    const int previousBack = state->backOffset;
    const int backChange = expansion - previousBack;
    if (!change && (!back || !backChange)) return;
    // Queue the whole row before moving either button. A failed defer
    // discards the batch. Never call EndDeferWindowPos on a failed batch.
    const auto moveRow = [&](int nextDelta, int backDelta) {
        auto batch = BeginDeferWindowPos(back ? 2 : 1);
        if (batch) batch = DeferWindowPos(batch, window, nullptr, rect.left - nextDelta, rect.top,
            rect.right - rect.left + nextDelta, rect.bottom - rect.top, SWP_NOZORDER | SWP_NOACTIVATE);
        if (batch && back) batch = DeferWindowPos(batch, back, nullptr, other.left - backDelta, other.top,
            0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
        return batch && EndDeferWindowPos(batch);
    };
    state->moving = true;
    const bool moved = moveRow(change, backChange);
    if (ButtonData(window) != state) return;
    state->moving = false;
    if (moved) {
        state->width = expansion;
        state->backOffset = back ? expansion : 0;
    } else {
        // Either EndDeferWindowPos can fail after moving just one button.
        // Measure both controls again even when the rollback reports failure.
        state->baseWidth = baseWidth;
        state->backLeft = other.left + previousBack;
        const auto measure = [&]() {
            RECT next = {}, prior = {};
            if (!GetWindowRect(window, &next) || (back && !GetWindowRect(back, &prior))) return false;
            if (back) MapWindowPoints(nullptr, parent, reinterpret_cast<POINT*>(&prior), 2);
            state->width = next.right - next.left - baseWidth;
            state->backOffset = back ? state->backLeft - prior.left : 0;
            return true;
        };
        if (!measure() || state->width != previous || (back && state->backOffset != previousBack)) {
            state->moving = true;
            moveRow(0, 0);
            if (ButtonData(window) != state) return;
            state->moving = false;
            if (!measure()) {
                state->pending = true;
                return;
            }
        }
    }
}

static void Rounded(Graphics& graphics, const RectF& rect, float radius, Color fill, Color border) {
    GraphicsPath path;
    const float arc = radius * 2;
    path.AddArc(rect.X, rect.Y, arc, arc, 180, 90);
    path.AddArc(rect.GetRight() - arc, rect.Y, arc, arc, 270, 90);
    path.AddArc(rect.GetRight() - arc, rect.GetBottom() - arc, arc, arc, 0, 90);
    path.AddArc(rect.X, rect.GetBottom() - arc, arc, arc, 90, 90);
    path.CloseFigure();
    SolidBrush brush(fill);
    graphics.FillPath(&brush, &path);
    if (border.GetAlpha()) {
        Pen pen(border, 1.0f);
        graphics.DrawPath(&pen, &path);
    }
}

static bool DrawButton(HWND window, NMCUSTOMDRAW* draw) {
    const auto style = GetWindowLongPtr(window, GWL_STYLE) & BS_TYPEMASK;
    const bool radio = style == BS_RADIOBUTTON || style == BS_AUTORADIOBUTTON;
    const bool choice = radio || style == BS_CHECKBOX || style == BS_AUTOCHECKBOX
        || style == BS_3STATE || style == BS_AUTO3STATE;
    const bool enabled = IsWindowEnabled(window) != FALSE;
    const auto buttonState = SendMessage(window, BM_GETSTATE, 0, 0);
    const bool hot = (draw->uItemState & CDIS_HOT) != 0 || (buttonState & BST_HOT) != 0;
    const bool pressed = (draw->uItemState & CDIS_SELECTED) != 0 || (buttonState & BST_PUSHED) != 0;
    const auto checkState = SendMessage(window, BM_GETCHECK, 0, 0);
    const bool checked = checkState != BST_UNCHECKED;
    Bitmap* checkbox = choice && !radio
        ? CheckboxImage(checkState == BST_INDETERMINATE ? 2 : checked ? 1 : 0, Scale(window, 16)) : nullptr;
    // Missing resources use the complete native button drawing, including text.
    if (choice && !radio && !checkbox) return false;
    const int saved = SaveDC(draw->hdc);
    const bool primary = !choice && (style == BS_DEFPUSHBUTTON || GetDlgCtrlID(window) == IDOK);
    RECT rect = draw->rc;
    const COLORREF canvas = dark ? RGB(32, 32, 32) : GetSysColor(COLOR_BTNFACE);
    SetDCBrushColor(draw->hdc, canvas);
    FillRect(draw->hdc, &rect, static_cast<HBRUSH>(GetStockObject(DC_BRUSH)));
    const Color accent = dark ? Color(255, 96, 205, 255) : Color(255, 0, 120, 212);
    COLORREF text = dark ? RGB(240, 240, 240) : RGB(32, 32, 32);
    {
        Graphics graphics(draw->hdc);
        graphics.SetSmoothingMode(SmoothingModeAntiAlias);
        if (choice) {
            const int size = Scale(window, 16);
            const int top = rect.top + (rect.bottom - rect.top - size) / 2;
            const RectF box(static_cast<float>(rect.left) + 1, static_cast<float>(top) + 1,
                static_cast<float>(size) - 2, static_cast<float>(size) - 2);
            const Color border = dark ? Color(255, 170, 170, 170) : Color(255, 119, 119, 119);
            const Color fill = checked ? accent : Color(dark ? 0xFF303030 : 0xFFFFFFFF);
            if (radio) {
                SolidBrush brush(fill);
                graphics.FillEllipse(&brush, box);
                Pen pen(checked ? accent : border, 1.0f);
                graphics.DrawEllipse(&pen, box);
                if (checked) {
                    SolidBrush dot(dark ? Color(255, 16, 32, 42) : Color(255, 255, 255, 255));
                    const float inset = static_cast<float>(Scale(window, 5));
                    graphics.FillEllipse(&dot, box.X + inset, box.Y + inset,
                        box.Width - inset * 2, box.Height - inset * 2);
                }
            } else {
                Color color = checked ? accent : border;
                if (!enabled) color = dark ? Color(255, 100, 100, 100) : Color(255, 160, 160, 160);
                else if (checked && pressed) color = dark ? Color(255, 72, 170, 215) : Color(255, 0, 86, 158);
                else if (checked && hot) color = dark ? Color(255, 120, 215, 255) : Color(255, 0, 105, 190);
                else if (pressed) color = dark ? Color(255, 200, 200, 200) : Color(255, 40, 40, 40);
                else if (hot) color = dark ? Color(255, 230, 230, 230) : Color(255, 70, 70, 70);
                // The saved PNGs contain the upstream alpha silhouette only.
                // Tint it without changing the native checkbox's input/state.
                ColorMatrix matrix = {{{0, 0, 0, 0, 0}, {0, 0, 0, 0, 0}, {0, 0, 0, 0, 0},
                    {0, 0, 0, 1, 0}, {color.GetR() / 255.0f, color.GetG() / 255.0f, color.GetB() / 255.0f, 0, 1}}};
                ImageAttributes attributes;
                attributes.SetColorMatrix(&matrix);
                graphics.SetInterpolationMode(InterpolationModeHighQualityBicubic);
                graphics.SetPixelOffsetMode(PixelOffsetModeHalf);
                graphics.DrawImage(checkbox, Rect(rect.left, top, size, size), 0, 0,
                    checkbox->GetWidth(), checkbox->GetHeight(), UnitPixel, &attributes);
            }
            rect.left += size + Scale(window, 6);
        } else {
            Color fill = dark ? Color(255, 51, 51, 51) : Color(255, 255, 255, 255);
            Color border = dark ? Color(255, 85, 85, 85) : Color(255, 190, 190, 190);
            if (primary && enabled) {
                fill = accent;
                text = dark ? RGB(16, 32, 42) : RGB(255, 255, 255);
            } else if (hot && enabled) {
                fill = dark ? Color(255, 63, 63, 63) : Color(255, 245, 245, 245);
            }
            if (pressed && enabled) fill = dark ? Color(255, 70, 115, 135) : Color(255, 220, 235, 245);
            if (!enabled) fill = dark ? Color(255, 42, 42, 42) : Color(255, 235, 235, 235);
            Rounded(graphics, RectF(0.5f, 0.5f, static_cast<float>(rect.right - rect.left) - 1,
                static_cast<float>(rect.bottom - rect.top) - 1), static_cast<float>(Scale(window, 4)), fill, border);
        }
    }
    if (!enabled) text = dark ? RGB(135, 135, 135) : GetSysColor(COLOR_GRAYTEXT);
    const auto font = reinterpret_cast<HFONT>(SendMessage(window, WM_GETFONT, 0, 0));
    SelectObject(draw->hdc, font);
    SetBkMode(draw->hdc, TRANSPARENT);
    SetTextColor(draw->hdc, text);
    wchar_t title[1024] = {};
    GetWindowText(window, title, 1024);
    RECT textRect = rect;
    UINT flags = DT_SINGLELINE | DT_VCENTER | (choice ? DT_LEFT : DT_CENTER);
    if (SendMessage(window, WM_QUERYUISTATE, 0, 0) & UISF_HIDEACCEL) flags |= DT_HIDEPREFIX;
    if (!choice && Shield(window)) {
        SHSTOCKICONINFO icon = {sizeof(icon)};
        if (SUCCEEDED(SHGetStockIconInfo(SIID_SHIELD, SHGSI_ICON | SHGSI_SMALLICON, &icon))) {
            const int size = Scale(window, 16);
            // Measure with the same accelerator-prefix handling as DrawText.
            // Center the complete icon/caption group, then draw the caption
            // immediately after the icon instead of re-centering it again.
            RECT extent = {};
            DrawText(draw->hdc, title, -1, &extent, flags | DT_CALCRECT);
            const int gap = Scale(window, 5);
            const int x = rect.left + (rect.right - rect.left - extent.right - size - gap) / 2;
            const int y = rect.top + (rect.bottom - rect.top - size) / 2;
            DrawIconEx(draw->hdc, x, y, icon.hIcon, size, size, 0, nullptr, DI_NORMAL);
            DestroyIcon(icon.hIcon);
            textRect.left = x + size + gap;
            textRect.right = textRect.left + extent.right;
            flags = (flags & ~DT_CENTER) | DT_LEFT;
        }
    }
    DrawText(draw->hdc, title, -1, &textRect, flags);
    if ((draw->uItemState & CDIS_FOCUS) && !(SendMessage(window, WM_QUERYUISTATE, 0, 0) & UISF_HIDEFOCUS)) {
        InflateRect(&rect, -Scale(window, 3), -Scale(window, 3));
        DrawFocusRect(draw->hdc, &rect);
    }
    RestoreDC(draw->hdc, saved);
    return true;
}

static thread_local HWND progressPage = nullptr, originalStatus = nullptr;
static thread_local UINT_PTR pageGeneration = 0;
static void UpdateProgress(bool sample = true, UINT_PTR generation = 0);

// A recycled HWND can have the same parent and control ID. Give each member
// of this page a generation, independent of the button and dialog subclasses.
static LRESULT CALLBACK ProgressMember(HWND window, UINT message, WPARAM wparam, LPARAM lparam,
    UINT_PTR, DWORD_PTR token) {
    if (message == WM_NCDESTROY) {
        RemoveWindowSubclass(window, ProgressMember, subclassId);
        if (token == pageGeneration) {
            ++pageGeneration;
            BindProgress(nullptr, {});
            progressPage = originalStatus = progressBar = statusLabel = totalProgressBar = nullptr;
        }
    }
    if (token == pageGeneration && window == progressBar && message == refreshProgressMessage) {
        UpdateProgress(false, wparam);
        return 0;
    }
    const LRESULT result = DefSubclassProc(window, message, wparam, lparam);
    // A new range may temporarily contain the previous writer's position.
    if (token == pageGeneration && window == progressBar
        && (message == PBM_SETPOS || message == PBM_DELTAPOS || message == PBM_STEPIT)) UpdateProgress();
    return result;
}

static bool CurrentProgress(UINT_PTR token) {
    if (!progressPage || token != pageGeneration) return false;
    for (auto window : {progressPage, originalStatus, progressBar, statusLabel, totalProgressBar}) {
        DWORD_PTR id = 0;
        if (!window || !GetWindowSubclass(window, ProgressMember, subclassId, &id) || id != token
            || (window != progressPage && GetParent(window) != progressPage)) return false;
    }
    return GetDlgItem(progressPage, 1006) == originalStatus && GetDlgItem(progressPage, 1004) == progressBar
        && GetDlgItem(progressPage, 0x7F10) == statusLabel && GetDlgItem(progressPage, 0x7F11) == totalProgressBar;
}

static bool TrackProgress(HWND page, HWND original) {
    ++pageGeneration;
    progressPage = page;
    originalStatus = original;
    for (auto window : {page, original, progressBar, statusLabel, totalProgressBar}) {
        if (!SetWindowSubclass(window, ProgressMember, subclassId, pageGeneration)) break;
    }
    if (CurrentProgress(pageGeneration)) return true;
    for (auto window : {page, original, progressBar, statusLabel, totalProgressBar}) {
        DWORD_PTR id = 0;
        if (GetWindowSubclass(window, ProgressMember, subclassId, &id) && id == pageGeneration)
            RemoveWindowSubclass(window, ProgressMember, subclassId);
    }
    progressPage = originalStatus = nullptr;
    return false;
}

static void UpdateProgress(bool sample, UINT_PTR generation) {
    int bounded = -1;
    const auto token = pageGeneration;
    if (!CurrentProgress(token)) return;
    if (sample) {
        PBRANGE range = {};
        SendMessage(progressBar, PBM_GETRANGE, FALSE, reinterpret_cast<LPARAM>(&range));
        if (!CurrentProgress(token)) return;
        const int position = static_cast<int>(SendMessage(progressBar, PBM_GETPOS, 0, 0));
        if (!CurrentProgress(token)) return;
        const int local = range.iHigh > range.iLow
            ? MulDiv(position - range.iLow, 100, range.iHigh - range.iLow) : 0;
        bounded = local < 0 ? 0 : local > 100 ? 100 : local;
    }
    ProgressState snapshot;
    if (!ProgressSnapshot(progressBar, generation, bounded, snapshot)) return;
    // Keep NSIS and Nsis7z's original range/position intact. They share a raw
    // progress control and may restore older values when extraction finishes.
    ShowWindow(progressBar, SW_HIDE);
    if (!CurrentProgress(token)) return;
    SendMessage(totalProgressBar, PBM_SETPOS, snapshot.percent, 0);
    if (!CurrentProgress(token)) return;
    const auto text = snapshot.text + L"  " + std::to_wstring(snapshot.percent) + L"%";
    SetWindowText(statusLabel, text.c_str());
    if (!CurrentProgress(token)) return;
    ShowWindow(statusLabel, SW_SHOWNA);
    if (!CurrentProgress(token)) return;
    InvalidateRect(statusLabel, nullptr, TRUE);
    UpdateWindow(statusLabel);
}

static LRESULT CALLBACK ControlProc(HWND window, UINT message, WPARAM wparam, LPARAM lparam, UINT_PTR, DWORD_PTR data) {
    // Restore the baseline before Windows scales the dialog. Otherwise the
    // old pixel expansion is scaled and then subtracted as an unscaled value.
    if (message == WM_DPICHANGED_BEFOREPARENT) LayoutShieldButton(window, false);
    if (auto state = ButtonData(window)) {
        if (message == WM_APP + 0x547) return state->shield;
        if (message == WM_APP + 0x548) return state->pending ? -1 : state->width;
        if (message == BCM_SETSHIELD) state->shield = lparam != 0;
    }
    const LRESULT result = DefSubclassProc(window, message, wparam, lparam);
    if (message == BCM_SETSHIELD || message == WM_DPICHANGED_AFTERPARENT
        || (message == WM_SETTEXT && Shield(window))) {
        LayoutShieldButton(window);
    }
    if (message == WM_NCDESTROY) {
        RemoveWindowSubclass(window, ControlProc, subclassId);
        delete reinterpret_cast<ButtonState*>(data);
    }
    return result;
}

static void RefreshProgressLayout() {
    const auto token = pageGeneration;
    if (!CurrentProgress(token)) return;
    const HWND page = progressPage, original = originalStatus;
    for (const auto& pair : {std::pair<HWND, HWND>{original, statusLabel}, {progressBar, totalProgressBar}}) {
        RECT rect = {};
        if (!CurrentProgress(token) || !GetWindowRect(pair.first, &rect)) return;
        MapWindowPoints(nullptr, page, reinterpret_cast<POINT*>(&rect), 2);
        SetWindowPos(pair.second, nullptr, rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top,
            SWP_NOZORDER | SWP_NOACTIVATE);
        if (!CurrentProgress(token)) return;
        const auto font = SendMessage(pair.first, WM_GETFONT, 0, 0);
        if (!CurrentProgress(token)) return;
        SendMessage(pair.second, WM_SETFONT, font, TRUE);
    }
}

static BOOL CALLBACK RefreshControlDpi(HWND window, LPARAM) {
    DWORD_PTR data = 0;
    if (GetWindowSubclass(window, SidebarProc, subclassId, &data)) {
        ResizeSidebar(window, reinterpret_cast<SidebarImage*>(data));
    }
    wchar_t type[32] = {};
    GetClassName(window, type, 32);
    if (lstrcmp(type, L"Button") == 0 && Shield(window)) LayoutShieldButton(window);
    return TRUE;
}

// The NSIS plugin API supplies the callback entry point and the shared
// script stack. Copy the function pointer, never the transient parameter block.
using ExecuteSegment = int (WINAPI *)(int, HWND);
struct PluginApi { void* flags; ExecuteSegment execute; };

// One live choice page per wizard thread. The two subclasses carry the same
// generation, so neither a reused HWND nor a delayed confirmation can match.
struct ScopeWatch {
    HWND page = nullptr, all = nullptr, personal = nullptr, sender = nullptr;
    UINT ticket = 0;
    bool dirty = false, missed = false, claimed = false, invalid = false;

    DWORD_PTR generation = 0;
    StackEntry** stack = nullptr;
    ExecuteSegment execute = nullptr;
    int callback = 0, stringSize = 0;

    bool Radio(HWND control) const { return control && (control == all || control == personal); }
    int Reject() {
        dirty = invalid = true;
        return 0;
    }
    UINT Claim(HWND control) {
        if (!ticket || claimed || invalid || sender != control) return Reject();
        claimed = true;
        return ticket;
    }
    int Check(HWND control, UINT sequence) {
        if (!control && !sequence) return !dirty && !ticket;
        if (!claimed || !ticket || ticket != sequence || sender != control || invalid || !dirty)
            return Reject();
        dirty = false;
        return missed ? 2 : 1;
    }
};
static thread_local ScopeWatch scopeWatch;
static thread_local UINT scopeSequence = 0;
static constexpr UINT checkScope = WM_APP + 0x544, claimScope = WM_APP + 0x545;
static thread_local DWORD_PTR choiceGeneration = 0;

static LRESULT CALLBACK ChoiceProc(HWND, UINT, WPARAM, LPARAM, UINT_PTR, DWORD_PTR);

static bool Bound(HWND window) {
    DWORD_PTR tag = 0;
    return window && GetWindowSubclass(window, ChoiceProc, subclassId, &tag)
        && tag && tag == scopeWatch.generation;
}

static bool CurrentChoices(HWND page) {
    const auto& watch = scopeWatch;
    return page == watch.page && Bound(page) && Bound(watch.all) && GetParent(watch.all) == page
        && (!watch.personal || (Bound(watch.personal) && GetParent(watch.personal) == page));
}

static LRESULT CALLBACK ChoiceProc(HWND window, UINT message, WPARAM wparam, LPARAM lparam, UINT_PTR, DWORD_PTR tag) {
    auto& watch = scopeWatch;
    if (message == WM_NCDESTROY) {
        if (tag == watch.generation) watch = {};
        RemoveWindowSubclass(window, ChoiceProc, subclassId);
    } else if (window == watch.page && tag == watch.generation && CurrentChoices(window)) {
        const auto sender = reinterpret_cast<HWND>(lparam);
        if (message == WM_COMMAND && HIWORD(wparam) == BN_CLICKED && watch.Radio(sender)) {
            if (watch.ticket || !IsWindowEnabled(sender) || LOWORD(wparam) != LOWORD(GetDlgCtrlID(sender)))
                return watch.Reject();
            if (++scopeSequence == 0) ++scopeSequence;
            const UINT ticket = scopeSequence;
            watch.ticket = ticket;
            watch.sender = sender;
            watch.missed = watch.dirty;
            watch.dirty = true;
            watch.claimed = watch.invalid = false;

            // Consume exactly this notification, even on failure. Forwarding
            // it as well would also run the builder's nsDialogs handler.
            auto* item = static_cast<StackEntry*>(GlobalAlloc(GPTR,
                sizeof(StackEntry) + static_cast<size_t>(watch.stringSize) * sizeof(wchar_t)));
            if (item) {
                swprintf_s(item->text, watch.stringSize, L"%u", static_cast<UINT>(reinterpret_cast<UINT_PTR>(sender)));
                item->next = *watch.stack;
                *watch.stack = item;
                const int error = watch.execute(watch.callback - 1, nullptr);
                if (error && watch.generation == tag) watch.Reject();
            }
            if (watch.generation == tag && watch.ticket == ticket) watch.ticket = 0;
            return 0;
        }
        if (message == claimScope) return watch.Claim(reinterpret_cast<HWND>(wparam));
        if (message == checkScope)
            return watch.Check(reinterpret_cast<HWND>(wparam), static_cast<UINT>(lparam));
        if (message == WM_APP + 0x549 && !watch.personal && watch.all == reinterpret_cast<HWND>(wparam)
            && IsWindowEnabled(watch.all) && !watch.dirty && !watch.invalid)
            return reinterpret_cast<LRESULT>(window);
    }
    return DefSubclassProc(window, message, wparam, lparam);
}

// The final stack argument is reused for the success flag even when allocation
// fails. NSIS addresses returned by GetFunctionAddress are one-based.
extern "C" __declspec(dllexport) void BindChoices(HWND parent, int size, wchar_t*, StackEntry** stack, PluginApi* api) {
    const auto page = reinterpret_cast<HWND>(wcstoul(Pop(stack).c_str(), nullptr, 10));
    const auto first = reinterpret_cast<HWND>(wcstoul(Pop(stack).c_str(), nullptr, 10));
    const auto second = reinterpret_cast<HWND>(wcstoul(Pop(stack).c_str(), nullptr, 10));
    if (!*stack) return;
    const int callback = _wtoi((*stack)->text);
    (*stack)->text[0] = L'0';
    (*stack)->text[1] = 0;
    if (!api || !api->execute || callback <= 0 || size < 16 || scopeWatch.page
        || !page || !parent || GetParent(page) != parent || first == second
        || GetWindowThreadProcessId(page, nullptr) != GetCurrentThreadId()) return;
    const auto valid = [page, second](HWND control) {
        wchar_t type[32] = {};
        const auto style = GetWindowLongPtr(control, GWL_STYLE) & BS_TYPEMASK;
        return control && GetParent(control) == page && GetWindowThreadProcessId(control, nullptr) == GetCurrentThreadId()
            && GetClassName(control, type, 32) && !lstrcmpi(type, L"Button")
            && (second ? style == BS_AUTORADIOBUTTON : style == BS_AUTOCHECKBOX);
    };
    if (!valid(first) || (second && !valid(second))) return;
    if (++choiceGeneration == 0) ++choiceGeneration;
    if (!SetWindowSubclass(first, ChoiceProc, subclassId, choiceGeneration)) return;
    if (second && !SetWindowSubclass(second, ChoiceProc, subclassId, choiceGeneration)) {
        RemoveWindowSubclass(first, ChoiceProc, subclassId);
        return;
    }
    if (!SetWindowSubclass(page, ChoiceProc, subclassId, choiceGeneration)) {
        if (second) RemoveWindowSubclass(second, ChoiceProc, subclassId);
        RemoveWindowSubclass(first, ChoiceProc, subclassId);
        return;
    }
    scopeWatch = {page, first, second};
    scopeWatch.generation = choiceGeneration;
    scopeWatch.execute = api->execute;
    scopeWatch.stack = stack;
    scopeWatch.stringSize = size;
    scopeWatch.callback = callback;
    (*stack)->text[0] = L'1';
}

static constexpr DWORD_PTR messageSurface = 1;
static LRESULT CALLBACK DialogProc(HWND window, UINT message, WPARAM wparam, LPARAM lparam, UINT_PTR, DWORD_PTR binding) {
    if (message == WM_APP + 0x546) return binding == messageSurface;
    if (message == WM_DPICHANGED || message == WM_DPICHANGED_AFTERPARENT) {
        // DefDlgProc handles the suggested rectangle and native child layout
        // in PMv2. FontProc restores runtime font overrides after that pass.
        const LRESULT result = DefSubclassProc(window, message, wparam, lparam);
        DWORD_PTR data = 0;
        if (GetWindowSubclass(window, DialogProc, subclassId, &data)
            && !PostMessage(window, refreshDpiMessage, 0, 0)) {
            // The default procedure has already applied the suggested rectangle.
            SendMessage(window, refreshDpiMessage, 0, 0);
        }
        return result;
    }
    if (message == refreshDpiMessage) {
        if (window == wizardWindow) ApplyWizardIcons(window);
        EnumChildWindows(window, RefreshControlDpi, 0);
        if (window == wizardWindow || window == progressPage) RefreshProgressLayout();
        RedrawWindow(window, nullptr, nullptr, RDW_INVALIDATE | RDW_ERASE | RDW_ALLCHILDREN);
        return 0;
    }
    // Keep the real MessageBox layout, text, buttons and return values. Only
    // paint its surface; system message boxes do not inherit the wizard theme.
    if (binding == messageSurface && dark && !highContrast) {
        if (message == WM_ERASEBKGND) {
            RECT rect;
            GetClientRect(window, &rect);
            FillRect(reinterpret_cast<HDC>(wparam), &rect, statusBrush);
            return TRUE;
        }
        if (message == WM_PAINT) {
            PAINTSTRUCT paint;
            const HDC dc = BeginPaint(window, &paint);
            FillRect(dc, &paint.rcPaint, statusBrush);
            EndPaint(window, &paint);
            return 0;
        }
        if (message == WM_CTLCOLORDLG || message == WM_CTLCOLORSTATIC || message == WM_CTLCOLORBTN) {
            const HDC dc = reinterpret_cast<HDC>(wparam);
            SetTextColor(dc, RGB(240, 240, 240));
            SetBkColor(dc, RGB(32, 32, 32));
            return reinterpret_cast<LRESULT>(statusBrush.load());
        }
    }
    if (message == WM_NOTIFY && !highContrast && graphicsToken) {
        auto* draw = reinterpret_cast<NMCUSTOMDRAW*>(lparam);
        wchar_t type[32] = {};
        GetClassName(draw->hdr.hwndFrom, type, 32);
        if (draw->hdr.code == NM_CUSTOMDRAW && draw->dwDrawStage == CDDS_PREPAINT && lstrcmp(type, L"Button") == 0) {
            const auto style = GetWindowLongPtr(draw->hdr.hwndFrom, GWL_STYLE) & BS_TYPEMASK;
            if (style != BS_GROUPBOX && style != BS_OWNERDRAW
                && CustomButton(draw->hdr.hwndFrom)) {
                if (DrawButton(draw->hdr.hwndFrom, draw)) return CDRF_SKIPDEFAULT;
            }
        }
    }
    if (message == WM_CTLCOLORSTATIC && reinterpret_cast<HWND>(lparam) == statusLabel && !highContrast) {
        SetTextColor(reinterpret_cast<HDC>(wparam), dark ? RGB(240, 240, 240) : RGB(32, 32, 32));
        SetBkColor(reinterpret_cast<HDC>(wparam), dark ? RGB(32, 32, 32) : GetSysColor(COLOR_BTNFACE));
        return reinterpret_cast<LRESULT>(statusBrush.load());
    }
    if (message == WM_CTLCOLORSTATIC && window == wizardWindow) {
        const int id = GetDlgCtrlID(reinterpret_cast<HWND>(lparam));
        if (id == 1037 || id == 1038 || id == 1039) {
            // MUI hard-codes white behind the title, subtitle and header icon.
            // Its background panel is hidden, so match the wizard canvas in
            // every palette, including the system's accessibility colors.
            const HDC dc = reinterpret_cast<HDC>(wparam);
            const bool customDark = dark && !highContrast;
            SetTextColor(dc, customDark ? RGB(240, 240, 240) : GetSysColor(COLOR_BTNTEXT));
            SetBkColor(dc, customDark ? RGB(32, 32, 32) : GetSysColor(COLOR_BTNFACE));
            return reinterpret_cast<LRESULT>(customDark ? statusBrush.load() : GetSysColorBrush(COLOR_BTNFACE));
        }
    }
    if (message == WM_NCDESTROY) {
        RemoveWindowSubclass(window, DialogProc, subclassId);
        if (window == wizardWindow) {
            if (messageBoxHook) UnhookWindowsHookEx(messageBoxHook);
            messageBoxHook = nullptr;
            wizardWindow = nullptr;
        }
    }
    return DefSubclassProc(window, message, wparam, lparam);
}

static BOOL CALLBACK AttachControl(HWND window, LPARAM) {
    wchar_t type[32] = {};
    GetClassName(window, type, 32);
    if (lstrcmp(type, L"#32770") == 0) SetWindowSubclass(window, DialogProc, subclassId, 0);
    if (lstrcmp(type, L"Button") == 0 && !highContrast && graphicsToken) {
        const auto style = GetWindowLongPtr(window, GWL_STYLE) & BS_TYPEMASK;
        if (style != BS_GROUPBOX && style != BS_OWNERDRAW) {
            if (!AttachButton(window)) return TRUE;
            // Keep group boxes' disabled theme and existing owner-draw controls.
            // Custom drawing retains native button input and accessibility.
            SetWindowTheme(window, L"Explorer", nullptr);
        }
    }
    if (lstrcmpi(type, L"RichEdit20W") == 0 || lstrcmpi(type, L"RichEdit20A") == 0
        || lstrcmpi(type, L"RICHEDIT50W") == 0) {
        FormatLicense(window);
        ColorLicense(window);
    }
    // RichEdit keeps its own formatted text in twips; preserve the fonts of
    // ordinary dialogs and text controls without flattening rich formatting.
    if (lstrcmp(type, L"#32770") == 0 || lstrcmp(type, L"Static") == 0 || lstrcmp(type, L"Button") == 0
        || lstrcmp(type, L"Edit") == 0 || lstrcmp(type, L"ComboBox") == 0) PreserveControlFont(window);
    return TRUE;
}

static LRESULT CALLBACK ThemeMessageBox(int code, WPARAM wparam, LPARAM lparam) {
    if (code == HCBT_ACTIVATE && dark && !highContrast) {
        const HWND window = reinterpret_cast<HWND>(wparam);
        wchar_t type[32] = {};
        GetClassName(window, type, 32);
        // Match only standard message boxes in this process and thread, also
        // before a wizard exists. Common file/folder dialogs have other child
        // classes and must retain their own layout and painting.
        // A one-button OK message box can expose its button as IDCANCEL even
        // though MessageBox returns IDOK, so do not infer type from IDOK alone.
        bool standardButtons = false, standardChildren = true;
        for (HWND child = GetWindow(window, GW_CHILD); child; child = GetWindow(child, GW_HWNDNEXT)) {
            wchar_t childType[32] = {};
            GetClassName(child, childType, 32);
            const int id = GetDlgCtrlID(child);
            if (lstrcmp(childType, L"Button") == 0 && id >= IDOK && id <= IDCONTINUE) standardButtons = true;
            else if (lstrcmp(childType, L"Static") != 0) standardChildren = false;
        }
        const HWND owner = GetWindow(window, GW_OWNER);
        const bool owned = !owner || !wizardWindow || owner == wizardWindow
            || GetAncestor(owner, GA_ROOTOWNER) == wizardWindow;
        DWORD process = 0;
        GetWindowThreadProcessId(window, &process);
        DWORD_PTR binding = 0;
        if (lstrcmp(type, L"#32770") == 0 && process == GetCurrentProcessId() && owned
            && !(GetWindowLongPtr(window, GWL_STYLE) & WS_CHILD) && GetDlgItem(window, 0xFFFF)
            && standardButtons && standardChildren && statusBrush
            && !GetWindowSubclass(window, DialogProc, subclassId, &binding)) {
            if (!SetWindowSubclass(window, DialogProc, subclassId, messageSurface))
                return CallNextHookEx(messageBoxHook, code, wparam, lparam);
            EnumChildWindows(window, AttachControl, 0);
            const BOOL enabled = TRUE;
            if (FAILED(DwmSetWindowAttribute(window, 20, &enabled, sizeof(enabled)))) {
                DwmSetWindowAttribute(window, 19, &enabled, sizeof(enabled));
            }
            RedrawWindow(window, nullptr, nullptr, RDW_INVALIDATE | RDW_ERASE | RDW_ALLCHILDREN);
        }
    }
    return CallNextHookEx(messageBoxHook, code, wparam, lparam);
}

static void ObserveMessageBoxes() {
    if (!messageBoxHook) messageBoxHook = SetWindowsHookEx(WH_CBT, ThemeMessageBox, nullptr, GetCurrentThreadId());
}

static void ApplyWizardIcons(HWND parent) {
    if (!parent || !IsWindow(parent)) return;
    // NSIS stores the configured application icon in group resource 103.
    // Explicit window icons avoid a class or system fallback in the caption.
    const HINSTANCE instance = GetModuleHandleW(nullptr);
    const UINT dpi = GetDpiForWindow(parent);
    const auto smallIcon = static_cast<HICON>(LoadImageW(instance, MAKEINTRESOURCEW(103), IMAGE_ICON,
        GetSystemMetricsForDpi(SM_CXSMICON, dpi), GetSystemMetricsForDpi(SM_CYSMICON, dpi), LR_SHARED));
    const auto largeIcon = static_cast<HICON>(LoadImageW(instance, MAKEINTRESOURCEW(103), IMAGE_ICON,
        GetSystemMetricsForDpi(SM_CXICON, dpi), GetSystemMetricsForDpi(SM_CYICON, dpi), LR_SHARED));
    if (smallIcon) SendMessageW(parent, WM_SETICON, ICON_SMALL, reinterpret_cast<LPARAM>(smallIcon));
    if (largeIcon) SendMessageW(parent, WM_SETICON, ICON_BIG, reinterpret_cast<LPARAM>(largeIcon));
}

static void InitializeTheme(HWND parent, StackEntry** stack) {
    dark = Pop(stack) == L"1";
    highContrast = Pop(stack) != L"0";
    // Common shell dialogs paint themselves. Give them the same process-local
    // policy as the wizard; do not subclass their complex control hierarchy.
    using VersionProc = LONG(WINAPI*)(OSVERSIONINFOW*);
    const auto versionProc = reinterpret_cast<VersionProc>(GetProcAddress(GetModuleHandle(L"ntdll.dll"), "RtlGetVersion"));
    OSVERSIONINFOW version = {};
    version.dwOSVersionInfoSize = sizeof(version);
    const auto preferred = GetProcAddress(GetModuleHandle(L"uxtheme.dll"), MAKEINTRESOURCEA(135));
    if (preferred && versionProc && versionProc(&version) == 0) {
        if (version.dwBuildNumber >= 18362) {
            reinterpret_cast<int(WINAPI*)(int)>(preferred)(dark && !highContrast ? 1 : 0);
        } else {
            reinterpret_cast<BOOL(WINAPI*)(BOOL)>(preferred)(dark && !highContrast);
        }
    }
    {
        std::lock_guard<std::mutex> lock(themeMutex);
        if (!graphicsToken && !highContrast) {
            GdiplusStartupInput input;
            ULONG_PTR token = 0;
            if (GdiplusStartup(&token, &input, nullptr) == Ok) graphicsToken = token;
        }
        if (!statusBrush) statusBrush = CreateSolidBrush(dark ? RGB(32, 32, 32) : GetSysColor(COLOR_BTNFACE));
    }
    if (parent && GetWindowThreadProcessId(parent, nullptr) == GetCurrentThreadId()) {
        wizardWindow = parent;
        ApplyWizardIcons(parent);
    }
    ObserveMessageBoxes();
}

extern "C" __declspec(dllexport) void Initialize(HWND parent, int, wchar_t*, StackEntry** stack, void*) {
    InitializeTheme(parent, stack);
}

extern "C" __declspec(dllexport) void Sidebar(HWND, int, wchar_t*, StackEntry** stack, void*) {
    const HWND window = reinterpret_cast<HWND>(static_cast<UINT_PTR>(std::wcstoull(Pop(stack).c_str(), nullptr, 0)));
    const std::wstring filename = Pop(stack);
    if (!IsWindow(window)) return;
    DWORD_PTR existing = 0;
    if (GetWindowSubclass(window, SidebarProc, subclassId, &existing)) return;
    auto* image = new (std::nothrow) SidebarImage;
    if (!image) return;
    image->source = static_cast<HBITMAP>(LoadImageW(nullptr, filename.c_str(), IMAGE_BITMAP, 0, 0,
        LR_LOADFROMFILE | LR_CREATEDIBSECTION));
    if (!image->source || !SetWindowSubclass(window, SidebarProc, subclassId, reinterpret_cast<DWORD_PTR>(image))) {
        if (image->source) DeleteObject(image->source);
        delete image;
        return;
    }
    RECT rect;
    GetClientRect(window, &rect);
    image->width = rect.right;
    image->height = rect.bottom;
}

extern "C" __declspec(dllexport) void BrowseFolder(HWND parent, int stringSize, wchar_t*, StackEntry** stack, void*) {
    const std::wstring title = Pop(stack), initial = Pop(stack);
    std::wstring selected = L"error";
    const HRESULT initialized = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
    if (SUCCEEDED(initialized)) {
        IFileOpenDialog* dialog = nullptr;
        if (SUCCEEDED(CoCreateInstance(CLSID_FileOpenDialog, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&dialog)))) {
            FILEOPENDIALOGOPTIONS options = 0;
            dialog->GetOptions(&options);
            dialog->SetOptions(options | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST);
            dialog->SetTitle(title.c_str());
            IShellItem* folder = nullptr;
            if (SUCCEEDED(SHCreateItemFromParsingName(initial.c_str(), nullptr, IID_PPV_ARGS(&folder)))) {
                dialog->SetFolder(folder);
                folder->Release();
            }
            const HRESULT result = dialog->Show(parent);
            if (result == HRESULT_FROM_WIN32(ERROR_CANCELLED)) selected.clear();
            else if (SUCCEEDED(result)) {
                IShellItem* item = nullptr;
                if (SUCCEEDED(dialog->GetResult(&item))) {
                    PWSTR filename = nullptr;
                    if (SUCCEEDED(item->GetDisplayName(SIGDN_FILESYSPATH, &filename))) {
                        selected = filename;
                        CoTaskMemFree(filename);
                    }
                    item->Release();
                }
            }
            dialog->Release();
        }
        CoUninitialize();
    }
    if (selected.size() >= static_cast<size_t>(stringSize)) selected = L"error";
    auto* entry = static_cast<StackEntry*>(GlobalAlloc(GPTR, sizeof(StackEntry) + static_cast<size_t>(stringSize) * sizeof(wchar_t)));
    if (entry) {
        lstrcpyn(entry->text, selected.c_str(), stringSize);
        entry->next = *stack;
        *stack = entry;
    }
}

extern "C" __declspec(dllexport) void Apply(HWND parent, int, wchar_t*, StackEntry** stack, void*) {
    InitializeTheme(parent, stack);
    SetWindowSubclass(parent, DialogProc, subclassId, 0);
    PreserveControlFont(parent);
    EnumChildWindows(parent, AttachControl, 0);
    // MUI draws a second, offset branding label as an embossed shadow. Giving
    // both layers the same foreground produces the blurry text in dark mode.
    ShowWindow(GetDlgItem(parent, 1028), SW_HIDE);
    ShowWindow(GetDlgItem(parent, 1034), SW_HIDE);
    const HWND brand = GetDlgItem(parent, 1256);
    SendMessage(brand, WM_SETFONT, SendMessage(parent, WM_GETFONT, 0, 0), TRUE);
    RedrawWindow(parent, nullptr, nullptr, RDW_INVALIDATE | RDW_ERASE | RDW_ALLCHILDREN);
}

extern "C" __declspec(dllexport) void Progress(HWND parent, int, wchar_t*, StackEntry** stack, void*) {
    ObserveMessageBoxes();
    auto text = Pop(stack);
    BindProgress(nullptr, {});
    ++pageGeneration;
    progressPage = originalStatus = statusLabel = totalProgressBar = nullptr;
    const HWND page = FindWindowEx(parent, nullptr, L"#32770", nullptr);
    progressBar = GetDlgItem(page, 1004);
    const HWND original = GetDlgItem(page, 1006);
    if (!progressBar || !original) return;
    if (dark && !highContrast) {
        const HWND details = FindWindowEx(page, nullptr, WC_LISTVIEW, nullptr);
        if (details) {
            SetWindowTheme(details, L"DarkMode_Explorer", nullptr);
            ListView_SetBkColor(details, RGB(32, 32, 32));
            ListView_SetTextBkColor(details, RGB(32, 32, 32));
            ListView_SetTextColor(details, RGB(240, 240, 240));
        }
    }
    RECT rect;
    if (!GetWindowRect(original, &rect)) return;
    MapWindowPoints(nullptr, page, reinterpret_cast<POINT*>(&rect), 2);
    // A separate label cannot be blanked by SetDetailsPrint none, which the
    // builder runs again after page callbacks and skips restoring after UAC.
    statusLabel = CreateWindowEx(0, L"STATIC", L"", WS_CHILD | WS_VISIBLE | SS_ENDELLIPSIS,
        rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top,
        page, reinterpret_cast<HMENU>(0x7F10), nullptr, nullptr);
    if (!statusLabel) return;
    SendMessage(statusLabel, WM_SETFONT, SendMessage(original, WM_GETFONT, 0, 0), TRUE);
    if (!GetWindowRect(progressBar, &rect)) {
        DestroyWindow(statusLabel);
        statusLabel = nullptr;
        return;
    }
    MapWindowPoints(nullptr, page, reinterpret_cast<POINT*>(&rect), 2);
    totalProgressBar = CreateWindowEx(0, PROGRESS_CLASS, L"", WS_CHILD | WS_VISIBLE | PBS_SMOOTH,
        rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top,
        page, reinterpret_cast<HMENU>(0x7F11), nullptr, nullptr);
    if (!totalProgressBar || !SetWindowSubclass(page, DialogProc, subclassId, 0) || !TrackProgress(page, original)) {
        // Only release the overlays just created here. The original NSIS
        // controls have not been hidden or modified yet.
        if (totalProgressBar) DestroyWindow(totalProgressBar);
        DestroyWindow(statusLabel);
        progressBar = totalProgressBar = statusLabel = nullptr;
        return;
    }
    const auto token = pageGeneration;
    ShowWindow(original, SW_HIDE);
    if (!CurrentProgress(token)) return;
    SendMessage(totalProgressBar, PBM_SETRANGE32, 0, 100);
    if (!CurrentProgress(token)) return;
    if (dark && !highContrast) {
        SetWindowTheme(totalProgressBar, L" ", L" ");
        if (!CurrentProgress(token)) return;
        SendMessage(totalProgressBar, PBM_SETBKCOLOR, 0, RGB(48, 48, 48));
        if (!CurrentProgress(token)) return;
        SendMessage(totalProgressBar, PBM_SETBARCOLOR, 0, RGB(80, 160, 224));
        if (!CurrentProgress(token)) return;
    }
    BindProgress(progressBar, std::move(text));
    UpdateProgress(false);
}

extern "C" __declspec(dllexport) void Stage(HWND, int, wchar_t*, StackEntry** stack, void*) {
    ObserveMessageBoxes();
    SetProgress(Pop(stack));
}

extern "C" __declspec(dllexport) void Phase(HWND, int, wchar_t*, StackEntry** stack, void*) {
    ObserveMessageBoxes();
    auto text = Pop(stack);
    const int start = _wtoi(Pop(stack).c_str());
    const int end = _wtoi(Pop(stack).c_str());
    SetProgress(std::move(text), start, end);
}

extern "C" __declspec(dllexport) void Complete(HWND, int, wchar_t*, StackEntry** stack, void*) {
    ObserveMessageBoxes();
    SetProgress(Pop(stack), -1, -1, true);
}
