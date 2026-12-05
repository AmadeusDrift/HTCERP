@echo off
setlocal DisableDelayedExpansion
choice /C EC /N /M "Which browser uses the TK extension? [E] Edge  [C] Chrome: "
if errorlevel 255 exit /b 1
if not errorlevel 1 exit /b 1
if errorlevel 2 (
  set "TK_BROWSER=Chrome"
) else (
  set "TK_BROWSER=Edge"
)
set "TK_HOME=%LOCALAPPDATA%\HTCERP-TKOrders"
set "TK_CSC=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if not exist "%TK_CSC%" set "TK_CSC=%WINDIR%\Microsoft.NET\Framework\v4.0.30319\csc.exe"
if not exist "%TK_CSC%" (
  echo Windows .NET Framework compiler was not found.
  pause
  exit /b 1
)
if not exist "%TK_HOME%" mkdir "%TK_HOME%"
"%TK_CSC%" /nologo /target:winexe /codepage:65001 /out:"%TK_HOME%\TkCredentialHost.exe" /r:System.Security.dll /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Web.Extensions.dll "%~dp0windows\CredentialHost.cs"
if errorlevel 1 (
  pause
  exit /b 1
)
start "" "%TK_HOME%\TkCredentialHost.exe" --install "%TK_BROWSER%"
