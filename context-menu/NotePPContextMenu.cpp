// Minimal IExplorerCommand COM server for note++.
// Loaded by the packaged IExplorerCommand surrogate in dllhost.exe.
#ifndef UNICODE
#define UNICODE
#endif
#ifndef _UNICODE
#define _UNICODE
#endif
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <shellapi.h>
#include <shobjidl.h>
#include <shlobj.h>
#include <shlwapi.h>
#include <strsafe.h>
#include <new>

static HMODULE g_module = nullptr;
static volatile LONG g_objectCount = 0;

// Keep in sync with AppxManifest.template.xml.
static const GUID CLSID_NotePPContextCommand = {
    0xAF500E63, 0xAF74, 0x4243, {0xAD, 0xAB, 0xCD, 0x02, 0x53, 0x5C, 0x60, 0xDF}
};
static const GUID IID_IExplorerCommand_NotePP = {
    0xA08CE4D0, 0xFA25, 0x44AB, {0xB5, 0x7C, 0xC7, 0xB1, 0xC3, 0x23, 0xE0, 0xB9}
};

static bool ReadInstallDirFrom(HKEY root, const wchar_t* subkey, wchar_t* out, DWORD cch) {
    HKEY key = nullptr;
    if (RegOpenKeyExW(root, subkey, 0, KEY_READ, &key) != ERROR_SUCCESS) return false;
    DWORD type = 0;
    DWORD bytes = cch * sizeof(wchar_t);
    LONG result = RegQueryValueExW(key, L"InstallDir", nullptr, &type, reinterpret_cast<LPBYTE>(out), &bytes);
    RegCloseKey(key);
    if (result != ERROR_SUCCESS || (type != REG_SZ && type != REG_EXPAND_SZ)) return false;
    out[cch - 1] = L'\0';
    return out[0] != L'\0';
}

static bool ResolveExecutable(wchar_t* executable, DWORD executableCch, wchar_t* directory, DWORD directoryCch) {
    wchar_t installDir[MAX_PATH * 2] = {};
    if (!ReadInstallDirFrom(HKEY_CURRENT_USER, L"Software\\notepp", installDir, ARRAYSIZE(installDir)) &&
        !ReadInstallDirFrom(HKEY_LOCAL_MACHINE, L"Software\\notepp", installDir, ARRAYSIZE(installDir))) {
        // Development fallback: <app>\context-menu\NotePPContextMenu.dll -> <app>\notepp.exe.
        wchar_t modulePath[MAX_PATH * 2] = {};
        if (GetModuleFileNameW(g_module, modulePath, ARRAYSIZE(modulePath)) == 0) return false;
        wchar_t* slash = wcsrchr(modulePath, L'\\');
        if (!slash) return false;
        *slash = L'\0';
        slash = wcsrchr(modulePath, L'\\');
        if (slash) *slash = L'\0';
        StringCchCopyW(installDir, ARRAYSIZE(installDir), modulePath);
    }
    if (FAILED(StringCchCopyW(executable, executableCch, installDir)) ||
        FAILED(StringCchCatW(executable, executableCch, L"\\notepp.exe"))) {
        return false;
    }
    if (GetFileAttributesW(executable) == INVALID_FILE_ATTRIBUTES) return false;
    if (FAILED(StringCchCopyW(directory, directoryCch, installDir))) return false;
    return true;
}

class NotePPCommand final : public IExplorerCommand {
public:
    NotePPCommand() : m_ref(1) { InterlockedIncrement(&g_objectCount); }
    ~NotePPCommand() { InterlockedDecrement(&g_objectCount); }

    HRESULT STDMETHODCALLTYPE QueryInterface(REFIID riid, void** ppv) override {
        if (!ppv) return E_POINTER;
        if (IsEqualIID(riid, IID_IUnknown) || IsEqualIID(riid, IID_IExplorerCommand_NotePP)) {
            *ppv = static_cast<IExplorerCommand*>(this);
            AddRef();
            return S_OK;
        }
        *ppv = nullptr;
        return E_NOINTERFACE;
    }

    ULONG STDMETHODCALLTYPE AddRef() override { return static_cast<ULONG>(InterlockedIncrement(&m_ref)); }

    ULONG STDMETHODCALLTYPE Release() override {
        LONG remaining = InterlockedDecrement(&m_ref);
        if (remaining == 0) delete this;
        return static_cast<ULONG>(remaining);
    }

    HRESULT STDMETHODCALLTYPE GetTitle(IShellItemArray*, LPWSTR* name) override {
        if (!name) return E_POINTER;
        return SHStrDupW(L"打开 note++", name);
    }

    HRESULT STDMETHODCALLTYPE GetIcon(IShellItemArray*, LPWSTR* icon) override {
        if (!icon) return E_POINTER;
        *icon = nullptr;
        wchar_t modulePath[MAX_PATH * 2] = {};
        if (GetModuleFileNameW(g_module, modulePath, ARRAYSIZE(modulePath)) == 0) return E_FAIL;
        wchar_t* slash = wcsrchr(modulePath, L'\\');
        if (!slash) return E_FAIL;
        slash[1] = L'\0';
        wchar_t iconPath[MAX_PATH * 2] = {};
        if (FAILED(StringCchCopyW(iconPath, ARRAYSIZE(iconPath), modulePath)) ||
            FAILED(StringCchCatW(iconPath, ARRAYSIZE(iconPath), L"notepp-menu.ico"))) {
            return E_FAIL;
        }
        if (GetFileAttributesW(iconPath) == INVALID_FILE_ATTRIBUTES) return E_NOTIMPL;
        return SHStrDupW(iconPath, icon);
    }

    HRESULT STDMETHODCALLTYPE GetToolTip(IShellItemArray*, LPWSTR* tooltip) override {
        if (tooltip) *tooltip = nullptr;
        return E_NOTIMPL;
    }

    HRESULT STDMETHODCALLTYPE GetCanonicalName(GUID* canonicalName) override {
        if (!canonicalName) return E_POINTER;
        *canonicalName = GUID_NULL;
        return S_OK;
    }

    HRESULT STDMETHODCALLTYPE GetState(IShellItemArray*, BOOL, EXPCMDSTATE* state) override {
        if (!state) return E_POINTER;
        *state = ECS_ENABLED;
        return S_OK;
    }

    HRESULT STDMETHODCALLTYPE GetFlags(EXPCMDFLAGS* flags) override {
        if (!flags) return E_POINTER;
        *flags = ECF_DEFAULT;
        return S_OK;
    }

    HRESULT STDMETHODCALLTYPE EnumSubCommands(IEnumExplorerCommand** commands) override {
        if (commands) *commands = nullptr;
        return E_NOTIMPL;
    }

    HRESULT STDMETHODCALLTYPE Invoke(IShellItemArray*, IBindCtx*) override {
        wchar_t executable[MAX_PATH * 2] = {};
        wchar_t directory[MAX_PATH * 2] = {};
        if (!ResolveExecutable(executable, ARRAYSIZE(executable), directory, ARRAYSIZE(directory))) {
            MessageBoxW(nullptr, L"找不到 note++，请重新运行 note++ 安装程序。", L"note++", MB_OK | MB_ICONWARNING);
            return HRESULT_FROM_WIN32(ERROR_FILE_NOT_FOUND);
        }
        HINSTANCE result = ShellExecuteW(nullptr, L"open", executable, nullptr, directory, SW_SHOWNORMAL);
        if (reinterpret_cast<INT_PTR>(result) <= 32) {
            DWORD error = GetLastError();
            return HRESULT_FROM_WIN32(error ? error : ERROR_FILE_NOT_FOUND);
        }
        return S_OK;
    }

private:
    LONG m_ref;
};

class NotePPFactory final : public IClassFactory {
public:
    NotePPFactory() : m_ref(1) { InterlockedIncrement(&g_objectCount); }
    ~NotePPFactory() { InterlockedDecrement(&g_objectCount); }

    HRESULT STDMETHODCALLTYPE QueryInterface(REFIID riid, void** ppv) override {
        if (!ppv) return E_POINTER;
        if (IsEqualIID(riid, IID_IUnknown) || IsEqualIID(riid, IID_IClassFactory)) {
            *ppv = static_cast<IClassFactory*>(this);
            AddRef();
            return S_OK;
        }
        *ppv = nullptr;
        return E_NOINTERFACE;
    }

    ULONG STDMETHODCALLTYPE AddRef() override { return static_cast<ULONG>(InterlockedIncrement(&m_ref)); }

    ULONG STDMETHODCALLTYPE Release() override {
        LONG remaining = InterlockedDecrement(&m_ref);
        if (remaining == 0) delete this;
        return static_cast<ULONG>(remaining);
    }

    HRESULT STDMETHODCALLTYPE CreateInstance(IUnknown* outer, REFIID riid, void** ppv) override {
        if (outer) return CLASS_E_NOAGGREGATION;
        if (!ppv) return E_POINTER;
        NotePPCommand* command = new (std::nothrow) NotePPCommand();
        if (!command) return E_OUTOFMEMORY;
        HRESULT hr = command->QueryInterface(riid, ppv);
        command->Release();
        return hr;
    }

    HRESULT STDMETHODCALLTYPE LockServer(BOOL lock) override {
        if (lock) InterlockedIncrement(&g_objectCount);
        else InterlockedDecrement(&g_objectCount);
        return S_OK;
    }

private:
    LONG m_ref;
};

BOOL WINAPI DllMain(HINSTANCE module, DWORD reason, LPVOID) {
    if (reason == DLL_PROCESS_ATTACH) {
        g_module = module;
        DisableThreadLibraryCalls(module);
    }
    return TRUE;
}

extern "C" __declspec(dllexport) HRESULT STDAPICALLTYPE DllGetClassObject(
    REFCLSID clsid, REFIID riid, LPVOID* ppv) {
    if (!ppv) return E_POINTER;
    *ppv = nullptr;
    if (!IsEqualCLSID(clsid, CLSID_NotePPContextCommand)) return CLASS_E_CLASSNOTAVAILABLE;
    NotePPFactory* factory = new (std::nothrow) NotePPFactory();
    if (!factory) return E_OUTOFMEMORY;
    HRESULT hr = factory->QueryInterface(riid, ppv);
    factory->Release();
    return hr;
}

extern "C" __declspec(dllexport) HRESULT STDAPICALLTYPE DllCanUnloadNow() {
    return g_objectCount == 0 ? S_OK : S_FALSE;
}
